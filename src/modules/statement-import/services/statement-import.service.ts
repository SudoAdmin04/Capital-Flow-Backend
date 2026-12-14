import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { round2 } from '../../../common/decimal.transformer';
import { TransactionStatus } from '../../../common/enums';
import { Account } from '../../accounts/account.entity';
import { Category } from '../../categories/category.entity';
import { Debt } from '../../debts/debt.entity';
import { Transaction } from '../../transactions/transaction.entity';
import { CreateTransactionDto } from '../../transactions/dto/transaction.dto';
import { CommitStatementImportDto } from '../dto/commit-statement-import.dto';
import { ParseStatementDto } from '../dto/parse-statement.dto';
import { QueryStatementImportsDto } from '../dto/query-statement-import.dto';
import {
  AccountCatalogItem,
  CategoryCatalogItem,
  DebtCatalogItem,
  DraftOverride,
  ExistingTransactionItem,
  MappingChecks,
  MappingContext,
  MerchantRuleCatalogItem,
  RejectedMovement,
  StatementImportStatus,
  StatementTransactionDraft,
} from '../dto/statement-mapping.dto';
import { StatementHeader } from '../dto/statement-extraction.dto';
import { StatementImport } from '../statement-import.entity';
import { MerchantRule } from '../merchant-rule.entity';
import { StatementExtractionPdf } from './statement-extractor.client';
import { StatementExtractorService } from './statement-extractor.service';
import { StatementMapperService } from './statement-mapper.service';
import { MerchantRulesService } from './merchant-rules.service';

const MAX_PDF_BYTES = 15 * 1024 * 1024;
const PDF_MAGIC = '%PDF-';

export interface UploadedPdfFile {
  buffer: Buffer;
  originalname?: string;
  mimetype?: string;
  size?: number;
}

export interface StatementParseResult {
  importId: string;
  status: StatementImportStatus;
  accountId: string;
  header: StatementHeader;
  drafts: StatementTransactionDraft[];
  rejected: RejectedMovement[];
  checks: MappingChecks;
}

export interface StatementCommitResult {
  importId: string;
  status: 'committed';
  created: number;
  transactionIds: string[];
  skippedDuplicates: number[];
  skippedInvalid: Array<{ index: number; issues: string[] }>;
}

@Injectable()
export class StatementImportService {
  constructor(
    @InjectRepository(StatementImport) private readonly imports: Repository<StatementImport>,
    @InjectRepository(Account) private readonly accounts: Repository<Account>,
    @InjectRepository(Category) private readonly categories: Repository<Category>,
    @InjectRepository(Debt) private readonly debts: Repository<Debt>,
    @InjectRepository(Transaction) private readonly transactions: Repository<Transaction>,
    private readonly dataSource: DataSource,
    private readonly extractor: StatementExtractorService,
    private readonly mapper: StatementMapperService,
    private readonly rules: MerchantRulesService,
  ) {}

  /**
   * 1) Carga catálogos reales, 2) invoca al modelo, 3) mapea/valida,
   * 4) detecta duplicados y 5) persiste la sesión para el commit.
   */
  async parse(
    userId: string,
    dto: ParseStatementDto,
    file?: UploadedPdfFile,
  ): Promise<StatementParseResult> {
    const pdf = this.resolvePdf(dto, file);
    const text = dto.text?.trim();
    if (!pdf && !text) {
      throw new BadRequestException('Envía un PDF (`file` o `pdfBase64`) o el texto del estado de cuenta.');
    }

    const [accounts, categories, debts, dbRules] = await Promise.all([
      this.accounts.find({ where: { userId } }),
      this.categories.find({ where: { userId, isActive: true }, order: { sortOrder: 'ASC', name: 'ASC' } }),
      this.debts.find({ where: { userId } }),
      this.rules.findActive(userId),
    ]);

    const accountCatalog = accounts.map(toAccountCatalog);
    const categoryCatalog = categories.map(toCategoryCatalog);
    const debtCatalog = debts.map(toDebtCatalog);
    const adHocRules = this.normalizeRules(dto.merchantRules);
    const merchantRules = [...adHocRules, ...dbRules];

    const requested = dto.accountId
      ? accountCatalog.find((account) => account.id === dto.accountId)
      : undefined;
    // Un `accountId` que no pertenece al usuario no rompe el parse: se ignora
    // y se intenta inferir la cuenta desde el encabezado del documento.
    const ignoredAccountId = dto.accountId && !requested ? dto.accountId : undefined;
    const active = accountCatalog.filter((account) => account.isActive);
    const provisional = requested ?? (active.length === 1 ? active[0] : null);

    const extraction = await this.extractor.extract({
      account: provisional,
      accounts: accountCatalog,
      categories: categoryCatalog,
      merchantRules,
      holderName: dto.holderName ?? null,
      fileName: dto.fileName ?? pdf?.fileName ?? null,
      pdf,
      text,
    });

    const statementAccount = this.mapper.resolveStatementAccount(
      accountCatalog,
      extraction.header,
      requested?.id ?? provisional?.id,
    );

    const context: MappingContext = {
      statementAccountId: statementAccount.id,
      accounts: accountCatalog,
      categories: categoryCatalog,
      merchantRules,
      debts: debtCatalog,
      holderName: dto.holderName ?? extraction.header.holderName,
      includeSubAccounts: dto.includeSubAccounts ?? true,
    };

    const mapping = this.mapper.map(extraction, context);

    if (ignoredAccountId) {
      mapping.checks.issues.push('account_id_ignored');
      mapping.checks.notes.push(
        `El accountId enviado (${ignoredAccountId}) no pertenece al usuario; se infirió la cuenta desde el encabezado.`,
      );
    }

    if (mapping.drafts.length) {
      const existing = await this.loadExistingTransactions(userId, mapping.drafts);
      const duplicates = this.mapper.markDuplicates(mapping.drafts, existing);
      mapping.checks.counts.possibleDuplicates = duplicates;
      if (duplicates > 0 && !mapping.checks.issues.includes('possible_duplicate')) {
        mapping.checks.issues.push('possible_duplicate');
      }
    }

    const saved = await this.imports.save(
      this.imports.create({
        userId,
        accountId: statementAccount.id,
        status: 'parsed',
        header: extraction.header,
        extraction,
        drafts: mapping.drafts,
        checks: mapping.checks,
        committedTransactionIds: null,
        committedAt: null,
        failureReason: null,
      }),
    );

    return {
      importId: saved.id,
      status: saved.status,
      accountId: statementAccount.id,
      header: extraction.header,
      drafts: mapping.drafts,
      rejected: mapping.rejected,
      checks: mapping.checks,
    };
  }

  /**
   * Confirma la importación en una única transacción TypeORM.
   * Revalida contra los catálogos actuales y aplica los overrides del usuario.
   */
  async commit(
    userId: string,
    importId: string,
    dto: CommitStatementImportDto,
  ): Promise<StatementCommitResult> {
    const overrides = new Map<number, DraftOverride>();
    for (const override of dto.overrides ?? []) {
      overrides.set(override.index, override);
    }

    return this.dataSource.transaction(async (manager) => {
      const importRepo = manager.getRepository(StatementImport);
      const record = await importRepo.findOne({
        where: { id: importId, userId },
        lock: { mode: 'pessimistic_write' },
      });

      if (!record) throw new NotFoundException('Importación no encontrada.');
      if (record.status === 'committed') {
        throw new ConflictException('La importación ya fue confirmada.');
      }
      if (record.status !== 'parsed') {
        throw new ConflictException('La importación no está disponible para confirmar.');
      }

      for (const index of overrides.keys()) {
        if (!record.drafts.some((draft) => draft.index === index)) {
          throw new BadRequestException(`El borrador #${index} no existe en esta importación.`);
        }
      }

      const context = await this.loadContextFromManager(manager, userId, record.accountId);
      const ready: Array<{ index: number; transaction: CreateTransactionDto }> = [];
      const invalid: Array<{ index: number; issues: string[] }> = [];
      const skippedDuplicates: number[] = [];

      for (const draft of record.drafts) {
        const finalized = this.mapper.finalizeDraft(draft, overrides.get(draft.index), context);
        if (finalized.issues.length) {
          invalid.push({ index: draft.index, issues: finalized.issues });
          continue;
        }
        if (draft.possibleDuplicate && !dto.allowPossibleDuplicates) {
          skippedDuplicates.push(draft.index);
          continue;
        }
        ready.push({ index: draft.index, transaction: finalized.transaction });
      }

      if (invalid.length && !dto.skipInvalid) {
        throw new BadRequestException(this.invalidDraftMessages(invalid));
      }
      if (!ready.length) {
        throw new BadRequestException(
          invalid.length
            ? this.invalidDraftMessages(invalid)
            : 'No hay movimientos válidos para guardar (todos son posibles duplicados).',
        );
      }

      const transactionRepo = manager.getRepository(Transaction);
      const created: Transaction[] = [];
      for (const item of ready) {
        const status = item.transaction.status ?? TransactionStatus.PENDING;
        const entity = transactionRepo.create({
          ...item.transaction,
          userId,
          status,
          reconciledAt: status === TransactionStatus.RECONCILED ? new Date() : null,
        });
        created.push(await transactionRepo.save(entity));
      }

      record.status = 'committed';
      record.committedAt = new Date();
      record.committedTransactionIds = created.map((transaction) => transaction.id);
      record.failureReason = null;
      await importRepo.save(record);

      return {
        importId: record.id,
        status: 'committed' as const,
        created: created.length,
        transactionIds: created.map((transaction) => transaction.id),
        skippedDuplicates,
        skippedInvalid: invalid,
      };
    });
  }

  /** Historial paginado de importaciones del usuario. */
  async findAll(userId: string, query: QueryStatementImportsDto) {
    const pagina = Math.max(1, Number(query.pagina) || 1);
    const registros = Math.min(100, Math.max(1, Number(query.registros) || 10));

    const qb = this.imports
      .createQueryBuilder('si')
      .where('si.userId = :userId', { userId })
      .orderBy('si.createdAt', 'DESC')
      .skip((pagina - 1) * registros)
      .take(registros);

    if (query.status) qb.andWhere('si.status = :status', { status: query.status });
    if (query.accountId) qb.andWhere('si."accountId" = :accountId', { accountId: query.accountId });

    const buscar = query.buscar?.trim();
    if (buscar) {
      qb.andWhere(
        `(si.header->>'bank' ILIKE :buscar
          OR si.header->>'accountNumberMasked' ILIKE :buscar
          OR si.header->>'last4' ILIKE :buscar
          OR si.header->>'holderName' ILIKE :buscar
          OR si.header->>'periodFrom' ILIKE :buscar
          OR si.header->>'periodTo' ILIKE :buscar
          OR si."accountId" IN (
            SELECT a.id FROM accounts a
            WHERE a."userId" = :userId AND a.name ILIKE :buscar
          ))`,
        { buscar: `%${buscar}%` },
      );
    }

    const [rows, total] = await qb.getManyAndCount();
    const accounts = await this.accounts.find({ where: { userId }, select: ['id', 'name'] });
    const nameById = new Map(accounts.map((account) => [account.id, account.name]));
    const data = rows.map((row) => this.toSummary(row, nameById.get(row.accountId) ?? null));
    return { data, total };
  }

  /** Detalle de una importación (preview guardado + estado del commit). */
  async findOne(userId: string, id: string) {
    const record = await this.imports.findOne({ where: { id, userId } });
    if (!record) throw new NotFoundException('Importación no encontrada.');
    const account = await this.accounts.findOne({ where: { id: record.accountId, userId } });
    return this.toDetail(record, account?.name ?? null);
  }

  private toSummary(record: StatementImport, accountName: string | null) {
    const counts = record.checks?.counts;
    const header = record.header;
    return {
      id: record.id,
      accountId: record.accountId,
      accountName,
      status: record.status,
      bank: header?.bank ?? null,
      currency: header?.currency ?? null,
      accountNumberMasked: header?.accountNumberMasked ?? null,
      last4: header?.last4 ?? null,
      periodFrom: header?.periodFrom ?? null,
      periodTo: header?.periodTo ?? null,
      openingBalance: header?.openingBalance ?? null,
      closingBalance: header?.closingBalance ?? null,
      counts: {
        movements: counts?.movements ?? 0,
        drafts: counts?.drafts ?? 0,
        rejected: counts?.rejected ?? 0,
        needsReview: counts?.needsReview ?? 0,
        possibleDuplicates: counts?.possibleDuplicates ?? 0,
      },
      balance: record.checks?.balance ?? null,
      issues: record.checks?.issues ?? [],
      committedAt: record.committedAt,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  private toDetail(record: StatementImport, accountName: string | null) {
    return {
      ...this.toSummary(record, accountName),
      header: record.header,
      drafts: record.drafts,
      checks: record.checks,
      notes: record.extraction?.notes ?? [],
      committedTransactionIds: record.committedTransactionIds,
    };
  }

  // ------------------------------------------------------------------

  private async loadContextFromManager(
    manager: EntityManager,
    userId: string,
    statementAccountId: string,
  ): Promise<MappingContext> {
    const [accounts, categories, debts, rules] = await Promise.all([
      manager.getRepository(Account).find({ where: { userId } }),
      manager.getRepository(Category).find({ where: { userId, isActive: true } }),
      manager.getRepository(Debt).find({ where: { userId } }),
      manager.getRepository(MerchantRule).find({ where: { userId, isActive: true } }),
    ]);

    return {
      statementAccountId,
      accounts: accounts.map(toAccountCatalog),
      categories: categories.map(toCategoryCatalog),
      debts: debts.map(toDebtCatalog),
      merchantRules: rules.map((rule) => ({
        pattern: rule.pattern,
        matchType: rule.matchType,
        concept: rule.concept,
        categoryId: rule.categoryId,
        debtId: rule.debtId,
        direction: rule.direction,
        priority: rule.priority,
        isActive: rule.isActive,
      })),
    };
  }

  private async loadExistingTransactions(
    userId: string,
    drafts: StatementTransactionDraft[],
  ): Promise<ExistingTransactionItem[]> {
    const dates = drafts.map((draft) => draft.transaction.date).sort();
    const from = dates[0];
    const to = dates[dates.length - 1];
    const accountIds = [
      ...new Set(
        drafts.flatMap((draft) =>
          [draft.transaction.accountId, draft.transaction.destinationAccountId].filter(
            (id): id is string => Boolean(id),
          ),
        ),
      ),
    ];
    if (!accountIds.length) return [];

    const rows = await this.transactions
      .createQueryBuilder('t')
      .where('t.userId = :userId', { userId })
      .andWhere('t.date BETWEEN :from AND :to', { from, to })
      .andWhere('(t.accountId IN (:...accountIds) OR t.destinationAccountId IN (:...accountIds))', {
        accountIds,
      })
      .getMany();

    return rows.map((row) => ({
      id: row.id,
      accountId: row.accountId,
      destinationAccountId: row.destinationAccountId,
      date: row.date,
      amount: round2(Number(row.amount)),
      concept: row.concept,
      reference: row.reference,
      type: row.type,
    }));
  }

  private invalidDraftMessages(invalid: Array<{ index: number; issues: string[] }>): string[] {
    return [
      'No se puede confirmar la importación: corrige los borradores marcados o usa `skipInvalid`.',
      ...invalid.map((item) => `Borrador #${item.index}: ${item.issues.join(', ')}`),
    ];
  }

  private resolvePdf(
    dto: ParseStatementDto,
    file?: UploadedPdfFile,
  ): StatementExtractionPdf | undefined {
    if (file) {
      if (!file.buffer?.length) throw new BadRequestException('El archivo PDF está vacío.');
      if ((file.size ?? file.buffer.length) > MAX_PDF_BYTES) {
        throw new BadRequestException('El PDF supera el máximo de 15 MB.');
      }
      if (file.buffer.subarray(0, PDF_MAGIC.length).toString('latin1') !== PDF_MAGIC) {
        throw new BadRequestException('El archivo no parece un PDF válido.');
      }
      return {
        base64: file.buffer.toString('base64'),
        fileName: file.originalname || dto.fileName || 'estado-de-cuenta.pdf',
        mimeType: 'application/pdf',
      };
    }

    if (dto.pdfBase64) {
      const base64 = dto.pdfBase64.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
      const buffer = Buffer.from(base64, 'base64');
      if (!buffer.length || buffer.subarray(0, PDF_MAGIC.length).toString('latin1') !== PDF_MAGIC) {
        throw new BadRequestException('`pdfBase64` no contiene un PDF válido.');
      }
      if (buffer.length > MAX_PDF_BYTES) {
        throw new BadRequestException('El PDF supera el máximo de 15 MB.');
      }
      return {
        base64: buffer.toString('base64'),
        fileName: dto.fileName || 'estado-de-cuenta.pdf',
        mimeType: 'application/pdf',
      };
    }

    return undefined;
  }

  /** Reglas ad-hoc enviadas en el parse (arreglo o string JSON en multipart). */
  private normalizeRules(value: unknown): MerchantRuleCatalogItem[] {
    if (value === undefined || value === null || value === '') return [];

    let parsed: unknown = value;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed || trimmed === 'null') return [];
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        throw new BadRequestException(
          '`merchantRules` debe ser un arreglo JSON válido. Ejemplo: [{"pattern":"netflix","concept":"Netflix","categoryId":"<uuid>"}]. ' +
            'Si no usas reglas, omite el campo.',
        );
      }
    }
    if (parsed === null) return [];
    if (!Array.isArray(parsed)) {
      throw new BadRequestException(
        '`merchantRules` debe ser un arreglo JSON. Ejemplo: [{"pattern":"netflix","categoryId":"<uuid>"}].',
      );
    }

    const rules: MerchantRuleCatalogItem[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const raw = item as Record<string, unknown>;
      const pattern = typeof raw.pattern === 'string' ? raw.pattern.trim() : '';
      if (!pattern) continue;

      const direction = raw.direction === 'IN' || raw.direction === 'OUT' ? raw.direction : null;
      rules.push({
        pattern,
        matchType: raw.matchType === 'regex' ? 'regex' : 'contains',
        concept:
          typeof raw.concept === 'string' && raw.concept.trim()
            ? raw.concept.trim().slice(0, 160)
            : null,
        categoryId: typeof raw.categoryId === 'string' ? raw.categoryId : null,
        debtId: typeof raw.debtId === 'string' ? raw.debtId : null,
        direction,
        priority: Number.isFinite(Number(raw.priority)) ? Number(raw.priority) : 1000,
        isActive: true,
      });
    }
    return rules;
  }
}

// ------------------------------------------------------------------
// Mapeos entidad -> catálogo del mapper
// ------------------------------------------------------------------

function toAccountCatalog(account: Account): AccountCatalogItem {
  return {
    id: account.id,
    name: account.name,
    type: account.type,
    institution: account.institution,
    last4: account.last4,
    currency: account.currency,
    isPrimary: account.isPrimary,
    isActive: account.isActive,
  };
}

function toCategoryCatalog(category: Category): CategoryCatalogItem {
  return {
    id: category.id,
    name: category.name,
    kind: category.kind,
    parentId: category.parentId,
    isActive: category.isActive,
  };
}

function toDebtCatalog(debt: Debt): DebtCatalogItem {
  return {
    id: debt.id,
    name: debt.name,
    counterparty: debt.counterparty,
    reference: debt.reference,
    direction: debt.direction,
    status: debt.status,
  };
}
