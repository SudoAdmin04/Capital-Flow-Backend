import { BadRequestException, Injectable } from '@nestjs/common';
import { AccountType, CategoryKind, PaymentMethod, TransactionType } from '../../../common/enums';
import { round2 } from '../../../common/decimal.transformer';
import { CreateTransactionDto } from '../../transactions/dto/transaction.dto';
import {
  AccountCatalogItem,
  BalanceCheck,
  CategoryCatalogItem,
  DraftOverride,
  ExistingTransactionItem,
  FinalizedDraft,
  MappingChecks,
  MappingContext,
  MappingResult,
  MerchantRuleCatalogItem,
  RejectedMovement,
  StatementTransactionDraft,
} from '../dto/statement-mapping.dto';
import {
  StatementDirection,
  StatementExtraction,
  StatementHeader,
  StatementMovement,
  StatementMovementKind,
} from '../dto/statement-extraction.dto';

const MAX_AMOUNT = 999_999_999;
const CONCEPT_MAX = 160;
const DESCRIPTION_MAX = 2000;
const REFERENCE_MAX = 60;
const BALANCE_TOLERANCE = 0.01;
const DUPLICATE_CONCEPT_THRESHOLD = 0.8;

interface ResolvedContext {
  ctx: MappingContext;
  statementAccount: AccountCatalogItem;
  accountById: Map<string, AccountCatalogItem>;
  categoryById: Map<string, CategoryCatalogItem>;
  rules: MerchantRuleCatalogItem[];
}

type BuildOutcome =
  | { draft: StatementTransactionDraft; rejected?: undefined }
  | { draft?: undefined; rejected: RejectedMovement };

@Injectable()
export class StatementMapperService {
  // ------------------------------------------------------------------
  // Entrada principal
  // ------------------------------------------------------------------

  /** Convierte la extracción del modelo en borradores validados y chequeos. */
  map(extraction: StatementExtraction, context: MappingContext): MappingResult {
    const resolved = this.resolveContext(context);
    const drafts: StatementTransactionDraft[] = [];
    const rejected: RejectedMovement[] = [];

    extraction.movements.forEach((movement, index) => {
      const outcome = this.buildDraft(movement, index, extraction.header, resolved);
      if (outcome.draft) drafts.push(outcome.draft);
      else rejected.push(outcome.rejected);
    });

    // Duplicados dentro del mismo documento (filas repetidas por saltos de página).
    const seen = new Set<string>();
    const deduped: StatementTransactionDraft[] = [];
    for (const draft of drafts) {
      const key = [
        draft.transaction.date,
        draft.transaction.accountId,
        draft.transaction.destinationAccountId ?? '',
        draft.transaction.type,
        draft.transaction.amount.toFixed(2),
        normalizeForMatch(draft.transaction.concept),
      ].join('|');
      if (seen.has(key)) {
        rejected.push({
          index: draft.index,
          date: draft.transaction.date,
          amount: draft.transaction.amount,
          rawConcept: draft.source.rawConcept,
          reason: 'duplicate_in_statement',
        });
        continue;
      }
      seen.add(key);
      deduped.push(draft);
    }

    return {
      drafts: deduped,
      rejected,
      checks: this.buildChecks(extraction, deduped, rejected),
    };
  }

  /**
   * Marca duplicados contra transacciones ya guardadas.
   * Devuelve cuántos borradores quedaron marcados.
   */
  markDuplicates(drafts: StatementTransactionDraft[], existing: ExistingTransactionItem[]): number {
    let count = 0;
    for (const draft of drafts) {
      const match = this.findDuplicate(draft.transaction, existing);
      draft.possibleDuplicate = Boolean(match);
      draft.duplicateOf = match
        ? {
            id: match.id,
            date: match.date,
            amount: round2(Number(match.amount)),
            concept: match.concept,
            reference: match.reference,
          }
        : null;
      if (match) {
        count += 1;
        if (!draft.warnings.includes('possible_duplicate')) draft.warnings.push('possible_duplicate');
      }
    }
    return count;
  }

  /** Busca una transacción existente que parezca el mismo movimiento. */
  findDuplicate(
    transaction: CreateTransactionDto,
    existing: ExistingTransactionItem[],
  ): ExistingTransactionItem | null {
    const involved = new Set(
      [transaction.accountId, transaction.destinationAccountId].filter((id): id is string => Boolean(id)),
    );
    const reference = normalizeForMatch(transaction.reference ?? '');

    for (const candidate of existing) {
      const touchesAccount =
        involved.has(candidate.accountId) ||
        (candidate.destinationAccountId ? involved.has(candidate.destinationAccountId) : false);
      if (!touchesAccount) continue;
      if (candidate.date !== transaction.date) continue;
      if (Math.abs(round2(Number(candidate.amount)) - transaction.amount) > BALANCE_TOLERANCE) continue;

      const candidateReference = normalizeForMatch(candidate.reference ?? '');
      const referenceMatch = reference.length >= 4 && reference === candidateReference;
      const conceptMatch = similarity(transaction.concept, candidate.concept) >= DUPLICATE_CONCEPT_THRESHOLD;
      if (referenceMatch || conceptMatch) return candidate;
    }
    return null;
  }

  /**
   * Aplica correcciones del usuario y revalida el borrador con los catálogos
   * actuales. Se usa en el commit (y no vuelve a llamar al modelo).
   */
  finalizeDraft(
    draft: StatementTransactionDraft,
    override: DraftOverride | undefined,
    context: MappingContext,
  ): FinalizedDraft {
    const transaction: CreateTransactionDto = { ...draft.transaction };

    if (override) {
      if (override.type !== undefined) transaction.type = override.type;
      if (override.accountId) transaction.accountId = override.accountId;
      if (override.destinationAccountId) transaction.destinationAccountId = override.destinationAccountId;
      if (override.categoryId) transaction.categoryId = override.categoryId;
      if (override.debtId) transaction.debtId = override.debtId;
      if (override.amount !== undefined) transaction.amount = override.amount;
      if (override.date) transaction.date = override.date;
      if (override.concept) transaction.concept = override.concept;
      if (override.description !== undefined) transaction.description = override.description;
      if (override.reference !== undefined) transaction.reference = override.reference;
      if (override.paymentMethod) transaction.paymentMethod = override.paymentMethod;
      if (override.status) transaction.status = override.status;
    }

    const finalized = this.validateTransaction(transaction, context);
    return { ...finalized, index: draft.index };
  }

  /** Valida y normaliza un `CreateTransactionDto` contra los catálogos. */
  validateTransaction(
    input: CreateTransactionDto,
    context: MappingContext,
  ): FinalizedDraft {
    const resolved = this.resolveContext(context);
    const transaction: CreateTransactionDto = { ...input };
    const issues: string[] = [];

    // --- fecha ---
    const date = normalizeDate(String(transaction.date ?? ''));
    if (!date) issues.push('invalid_date');
    else transaction.date = date;

    // --- monto ---
    const amount = round2(Math.abs(Number(transaction.amount)));
    if (!Number.isFinite(amount) || amount <= 0) issues.push('non_positive_amount');
    else if (amount > MAX_AMOUNT) issues.push('amount_out_of_range');
    transaction.amount = amount;

    // --- textos ---
    transaction.concept = truncate(collapse(transaction.concept ?? ''), CONCEPT_MAX);
    if (!transaction.concept) issues.push('missing_concept');
    transaction.description = truncate(collapse(transaction.description ?? ''), DESCRIPTION_MAX) || undefined;
    transaction.reference = truncate(collapse(transaction.reference ?? ''), REFERENCE_MAX) || undefined;

    // --- cuenta origen ---
    if (!resolved.accountById.has(transaction.accountId)) issues.push('invalid_account');

    // --- reglas por tipo ---
    if (transaction.type === TransactionType.TRANSFER) {
      // Una transferencia nunca lleva categoría: se limpia aunque venga en el override.
      transaction.categoryId = undefined;
      if (!transaction.destinationAccountId) {
        issues.push('missing_destination_account');
      } else if (transaction.destinationAccountId === transaction.accountId) {
        issues.push('same_account_transfer');
      } else if (!resolved.accountById.has(transaction.destinationAccountId)) {
        issues.push('invalid_destination_account');
      }
    } else {
      // Solo las transferencias llevan cuenta destino.
      if (transaction.destinationAccountId) transaction.destinationAccountId = undefined;
      if (!transaction.categoryId) {
        issues.push('missing_category');
      } else {
        const expectedIncome = transaction.type === TransactionType.INCOME;
        const category = this.resolveCategory(transaction.categoryId, expectedIncome, resolved);
        if (!category.category) {
          issues.push(category.issue ?? 'invalid_category');
          transaction.categoryId = undefined;
        }
      }
    }

    // --- deuda ---
    if (transaction.debtId && !(resolved.ctx.debts ?? []).some((debt) => debt.id === transaction.debtId)) {
      issues.push('invalid_debt');
      transaction.debtId = undefined;
    }

    return { index: -1, transaction, issues };
  }

  /**
   * Identifica la cuenta propia del estado de cuenta usando `accountId` o,
   * si no viene, CLABE/últimos 4/institución del encabezado.
   */
  resolveStatementAccount(
    accounts: AccountCatalogItem[],
    header: StatementHeader,
    requestedAccountId?: string,
  ): AccountCatalogItem {
    if (requestedAccountId) {
      const found = accounts.find((account) => account.id === requestedAccountId);
      if (!found) throw new BadRequestException('La cuenta indicada no existe o no pertenece al usuario.');
      return found;
    }

    const last4 = digitsOnly(header.last4 ?? '');
    const clabe = digitsOnly(header.clabe ?? '');
    const masked = digitsOnly(header.accountNumberMasked ?? '');
    const bank = normalizeForMatch(header.bank ?? '');

    const scored = accounts
      .filter((account) => account.isActive !== false)
      .map((account) => {
        const accountLast4 = digitsOnly(account.last4 ?? '');
        let score = 0;
        if (last4 && accountLast4 && last4.endsWith(accountLast4)) score += 6;
        if (clabe && accountLast4 && clabe.endsWith(accountLast4)) score += 5;
        if (masked && accountLast4 && masked.endsWith(accountLast4)) score += 5;
        if (bank && account.institution) {
          const institution = normalizeForMatch(account.institution);
          if (institution.includes(bank) || bank.includes(institution)) score += 2;
        }
        if (header.currency && account.currency && header.currency.toUpperCase() === account.currency.toUpperCase()) {
          score += 1;
        }
        return { account, score };
      })
      .sort((a, b) => b.score - a.score);

    if (scored.length && scored[0].score >= 4 && (scored.length === 1 || scored[0].score > scored[1].score)) {
      return scored[0].account;
    }

    throw new BadRequestException(
      'No se pudo identificar la cuenta del estado de cuenta. Envía `accountId` para continuar.',
    );
  }

  // ------------------------------------------------------------------
  // Construcción de borradores
  // ------------------------------------------------------------------

  private buildDraft(
    movement: StatementMovement,
    index: number,
    header: StatementHeader,
    resolved: ResolvedContext,
  ): BuildOutcome {
    const reject = (reason: string): BuildOutcome => ({
      rejected: {
        index,
        date: movement.date,
        amount: Number.isFinite(Number(movement.amount)) ? round2(Math.abs(Number(movement.amount))) : 0,
        rawConcept: movement.rawConcept,
        reason,
      },
    });

    // --- monto siempre positivo y redondeado ---
    const rawAmount = Number(movement.amount);
    const amount = round2(Math.abs(rawAmount));
    if (!Number.isFinite(rawAmount) || amount <= 0) return reject('non_positive_amount');
    if (amount > MAX_AMOUNT) return reject('amount_out_of_range');

    const date = normalizeDate(movement.date);
    if (!date) return reject('invalid_date');

    if (movement.isSubAccount && resolved.ctx.includeSubAccounts === false) {
      return reject('sub_account_skipped');
    }

    const warnings: string[] = [];
    const issues: string[] = [];
    const haystack = [
      movement.rawConcept,
      movement.cleanConcept,
      movement.richDetails,
      movement.counterparty,
      movement.counterpartyAccount,
      movement.subAccountName,
    ]
      .filter(Boolean)
      .join(' ');

    // --- regla previa por comercio/patrón ---
    const rule = this.matchRule(haystack, movement.direction, resolved.rules);
    const direction: StatementDirection = rule?.direction ?? movement.direction;

    // --- transferencia interna / pago de tarjeta ---
    const internalKind = movement.kind === 'TRANSFER_INTERNAL' || movement.kind === 'CARD_PAYMENT';
    const counterpart = internalKind
      ? this.resolveCounterpart(movement, movement.kind, direction, resolved)
      : null;

    let type: TransactionType = direction === 'IN' ? TransactionType.INCOME : TransactionType.EXPENSE;
    let accountId = resolved.statementAccount.id;
    let destinationAccountId: string | undefined;
    let forceReview = false;

    if (internalKind && counterpart) {
      type = TransactionType.TRANSFER;
      if (direction === 'OUT') {
        accountId = resolved.statementAccount.id;
        destinationAccountId = counterpart.id;
      } else {
        // Entrada interna: la cuenta del estado es el destino.
        accountId = counterpart.id;
        destinationAccountId = resolved.statementAccount.id;
      }
    } else if (internalKind) {
      // Sin contraparte propia identificable se degrada a ingreso/egreso para
      // no inventar una cuenta destino; queda marcado para revisión.
      warnings.push('unresolved_internal_transfer');
      forceReview = true;
    }

    // --- categoría determinista ---
    let categoryId: string | undefined;
    if (type !== TransactionType.TRANSFER) {
      const expectedIncome = type === TransactionType.INCOME;

      if (rule?.categoryId) {
        const fromRule = this.resolveCategory(rule.categoryId, expectedIncome, resolved);
        if (fromRule.category) categoryId = fromRule.category.id;
        else warnings.push(fromRule.issue ?? 'invalid_rule_category');
      }

      if (!categoryId && movement.suggestedCategoryId) {
        const suggested = this.resolveCategory(movement.suggestedCategoryId, expectedIncome, resolved);
        if (suggested.category) categoryId = suggested.category.id;
        else warnings.push(suggested.issue ?? 'invalid_suggested_category');
      }

      if (!categoryId) {
        issues.push('missing_category');
        warnings.push('missing_category');
      }
    }

    // --- textos ---
    const concept =
      truncate(collapse(rule?.concept ?? movement.cleanConcept ?? movement.rawConcept ?? ''), CONCEPT_MAX) ||
      'Movimiento';
    const reference = truncate(collapse(movement.reference ?? ''), REFERENCE_MAX) || undefined;
    const description = this.composeDescription(movement, header, resolved.statementAccount, counterpart, rule);

    // --- deuda ---
    const debtId = this.resolveDebt(haystack, rule, resolved, warnings);

    // --- medio de pago inferido ---
    const paymentMethod = inferPaymentMethod(haystack);

    if (movement.isSubAccount) warnings.push('sub_account_movement');
    if (movement.confidence < 0.5) warnings.push('low_confidence');

    const transaction: CreateTransactionDto = {
      type,
      accountId,
      amount,
      date,
      concept,
    };
    if (destinationAccountId) transaction.destinationAccountId = destinationAccountId;
    if (categoryId) transaction.categoryId = categoryId;
    if (debtId) transaction.debtId = debtId;
    if (description) transaction.description = description;
    if (reference) transaction.reference = reference;
    if (paymentMethod) transaction.paymentMethod = paymentMethod;

    const needsReview =
      issues.length > 0 || forceReview || movement.needsReview || movement.isSubAccount || movement.confidence < 0.5;

    return {
      draft: {
        index,
        transaction,
        source: {
          date: movement.date,
          direction: movement.direction,
          kind: movement.kind,
          amount,
          rawConcept: movement.rawConcept,
          cleanConcept: movement.cleanConcept,
          richDetails: movement.richDetails,
          reference: movement.reference,
          suggestedCategoryId: movement.suggestedCategoryId,
          suggestedCategoryName: movement.suggestedCategoryName,
          confidence: movement.confidence,
          isSubAccount: movement.isSubAccount,
          subAccountName: movement.subAccountName,
        },
        needsReview,
        warnings: unique(warnings),
        possibleDuplicate: false,
        duplicateOf: null,
        appliedRule: rule
          ? {
              pattern: rule.pattern,
              concept: rule.concept ?? null,
              categoryId: rule.categoryId ?? null,
              debtId: rule.debtId ?? null,
              direction: rule.direction ?? null,
            }
          : null,
      },
    };
  }

  private resolveContext(context: MappingContext): ResolvedContext {
    const statementAccount = context.accounts.find((account) => account.id === context.statementAccountId);
    if (!statementAccount) {
      throw new BadRequestException('La cuenta del estado de cuenta no pertenece al usuario.');
    }
    const rules = [...(context.merchantRules ?? [])]
      .filter((rule) => rule.isActive !== false)
      .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
    return {
      ctx: context,
      statementAccount,
      accountById: new Map(context.accounts.map((account) => [account.id, account])),
      categoryById: new Map(context.categories.map((category) => [category.id, category])),
      rules,
    };
  }

  private matchRule(
    text: string,
    direction: StatementDirection,
    rules: MerchantRuleCatalogItem[],
  ): MerchantRuleCatalogItem | null {
    const haystack = normalizeForMatch(text);
    for (const rule of rules) {
      if (!rule.pattern) continue;
      if (rule.direction && rule.direction !== direction) continue;
      if (rule.matchType === 'regex') {
        try {
          if (new RegExp(rule.pattern, 'i').test(text)) return rule;
        } catch {
          // Patrón inválido: se ignora la regla.
        }
      } else if (haystack.includes(normalizeForMatch(rule.pattern))) {
        return rule;
      }
    }
    return null;
  }

  private resolveCategory(
    categoryId: string,
    expectedIncome: boolean,
    resolved: ResolvedContext,
  ): { category: CategoryCatalogItem | null; issue: string | null } {
    const category = resolved.categoryById.get(categoryId);
    if (!category || category.isActive === false) {
      return { category: null, issue: 'invalid_category' };
    }
    const isIncome = category.kind === CategoryKind.INCOME;
    if (isIncome !== expectedIncome) {
      return { category: null, issue: 'category_kind_mismatch' };
    }
    return { category, issue: null };
  }

  private resolveCounterpart(
    movement: StatementMovement,
    kind: StatementMovementKind,
    direction: StatementDirection,
    resolved: ResolvedContext,
  ): AccountCatalogItem | null {
    const others = resolved.ctx.accounts.filter(
      (account) => account.id !== resolved.statementAccount.id && account.isActive !== false,
    );
    const haystack = normalizeForMatch(
      [movement.rawConcept, movement.cleanConcept, movement.richDetails, movement.counterparty, movement.subAccountName]
        .filter(Boolean)
        .join(' '),
    );
    const rawText = [
      movement.rawConcept,
      movement.richDetails,
      movement.counterparty,
      movement.counterpartyAccount,
    ]
      .filter(Boolean)
      .join(' ');
    const accountDigits = digitsOnly(movement.counterpartyAccount ?? '');

    const scored = others
      .map((account) => {
        const last4 = digitsOnly(account.last4 ?? '');
        let score = 0;

        if (last4 && accountDigits && accountDigits.endsWith(last4)) score += 6;
        if (last4 && last4.length === 4 && maskedAccountPattern(last4).test(rawText)) score += 3;
        if (account.name && normalizeForMatch(account.name).length >= 4 && haystack.includes(normalizeForMatch(account.name))) {
          score += 5;
        }
        if (
          account.institution &&
          normalizeForMatch(account.institution).length >= 4 &&
          haystack.includes(normalizeForMatch(account.institution))
        ) {
          score += 1;
        }
        if (kind === 'CARD_PAYMENT') {
          if (direction === 'OUT' && account.type === AccountType.CREDIT_CARD) score += 3;
          if (direction === 'IN' && account.type !== AccountType.CREDIT_CARD) score += 3;
        }

        return { account, score };
      })
      .filter((candidate) => candidate.score >= 4)
      .sort((a, b) => b.score - a.score);

    if (!scored.length) return null;
    if (scored.length > 1 && scored[0].score === scored[1].score) return null;
    return scored[0].account;
  }

  private resolveDebt(
    haystack: string,
    rule: MerchantRuleCatalogItem | null,
    resolved: ResolvedContext,
    warnings: string[],
  ): string | undefined {
    const debts = resolved.ctx.debts ?? [];

    if (rule?.debtId) {
      const fromRule = debts.find((debt) => debt.id === rule.debtId);
      if (fromRule) return fromRule.id;
      warnings.push('invalid_rule_debt');
    }

    const normalized = normalizeForMatch(haystack);
    const matches = debts.filter((debt) => {
      const reference = normalizeForMatch(debt.reference ?? '');
      const counterparty = normalizeForMatch(debt.counterparty ?? '');
      return (
        (reference.length >= 4 && normalized.includes(reference)) ||
        (counterparty.length >= 4 && normalized.includes(counterparty))
      );
    });

    if (matches.length === 1) {
      warnings.push('debt_auto_matched');
      return matches[0].id;
    }
    return undefined;
  }

  private composeDescription(
    movement: StatementMovement,
    header: StatementHeader,
    statementAccount: AccountCatalogItem,
    counterpart: AccountCatalogItem | null,
    rule: MerchantRuleCatalogItem | null,
  ): string | undefined {
    const parts: string[] = [];
    if (movement.richDetails) parts.push(movement.richDetails);

    const meta: string[] = [];
    if (header.bank) meta.push(`Banco: ${header.bank}`);
    const accountLabel =
      header.accountNumberMasked ??
      (header.last4 ? `****${header.last4}` : statementAccount.last4 ? `****${statementAccount.last4}` : statementAccount.name);
    meta.push(`Cuenta: ${accountLabel}`);

    const counterpartyName = [movement.counterparty, counterpart?.name].filter(Boolean).join(' / ');
    if (counterpartyName || movement.counterpartyAccount) {
      meta.push(
        `Contraparte: ${counterpartyName || 'no identificada'}${
          movement.counterpartyAccount ? ` (${movement.counterpartyAccount})` : ''
        }`,
      );
    }
    if (movement.time) meta.push(`Hora/SPEI: ${movement.time}`);
    if (movement.reference) meta.push(`Referencia: ${movement.reference}`);
    if (movement.rawConcept && normalizeForMatch(movement.rawConcept) !== normalizeForMatch(movement.richDetails ?? '')) {
      meta.push(`Concepto original: ${movement.rawConcept}`);
    }
    meta.push(`Clasificación: ${movement.kind} · ${movement.direction}`);
    if (movement.isSubAccount) {
      meta.push(`Subcuenta: ${movement.subAccountName ?? 'sin nombre'}`);
    }
    if (rule) meta.push(`Regla aplicada: ${rule.pattern}`);
    if (meta.length) parts.push(meta.join(' | '));

    return truncate(collapse(parts.join(' — ')), DESCRIPTION_MAX) || undefined;
  }

  private buildChecks(
    extraction: StatementExtraction,
    drafts: StatementTransactionDraft[],
    rejected: RejectedMovement[],
  ): MappingChecks {
    const inflows = round2(
      extraction.movements.reduce(
        (sum, movement) =>
          movement.direction === 'IN' && Number.isFinite(Number(movement.amount)) ? sum + Math.abs(Number(movement.amount)) : sum,
        0,
      ),
    );
    const outflows = round2(
      extraction.movements.reduce(
        (sum, movement) =>
          movement.direction === 'OUT' && Number.isFinite(Number(movement.amount)) ? sum + Math.abs(Number(movement.amount)) : sum,
        0,
      ),
    );
    const opening = extraction.header.openingBalance;
    const closing = extraction.header.closingBalance;
    const computed = opening === null ? null : round2(opening + inflows - outflows);
    const delta = computed !== null && closing !== null ? round2(computed - closing) : null;
    const isBalanced = delta === null ? null : Math.abs(delta) <= BALANCE_TOLERANCE;

    const balance: BalanceCheck = {
      openingBalance: opening,
      closingBalance: closing,
      computedClosingBalance: computed,
      delta,
      isBalanced,
      tolerance: BALANCE_TOLERANCE,
      note:
        opening === null || closing === null
          ? 'El documento no muestra saldo inicial y final; no se pudo conciliar el periodo.'
          : isBalanced
            ? 'Saldo inicial + entradas - salidas coincide con el saldo final.'
            : `Diferencia de ${delta?.toFixed(2)}. Puede deberse a cajitas/apartados, ajustes o movimientos fuera del periodo; es una alerta informativa.`,
    };

    const issueCodes = new Set<string>();
    for (const draft of drafts) for (const warning of draft.warnings) issueCodes.add(warning);
    for (const item of rejected) issueCodes.add(item.reason);
    if (isBalanced === false) issueCodes.add('balance_mismatch');
    if (!extraction.movements.length) issueCodes.add('no_movements');

    return {
      balance,
      counts: {
        movements: extraction.movements.length,
        drafts: drafts.length,
        rejected: rejected.length,
        needsReview: drafts.filter((draft) => draft.needsReview).length,
        possibleDuplicates: drafts.filter((draft) => draft.possibleDuplicate).length,
      },
      issues: [...issueCodes],
      notes: extraction.notes,
    };
  }
}

// --------------------------------------------------------------------
// Utilidades puras (exportadas para pruebas)
// --------------------------------------------------------------------

export function collapse(value: string): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function truncate(value: string, max: number): string {
  return value.length > max ? value.slice(0, max).trimEnd() : value;
}

/** Normaliza para comparar: minúsculas, sin acentos y sin puntuación. Conserva dígitos. */
export function normalizeForMatch(value: string): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function digitsOnly(value: string): string {
  return String(value ?? '').replace(/\D+/g, '');
}

function maskedAccountPattern(last4: string): RegExp {
  return new RegExp(`(?:\\*{2,}|x{2,}|cuenta|tarjeta|clabe|no\\.?)[^0-9]{0,8}${last4}\\b`, 'i');
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

const MONTHS: Record<string, number> = {
  ene: 1,
  jan: 1,
  feb: 2,
  mar: 3,
  abr: 4,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  ago: 8,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dic: 12,
  dec: 12,
};

/**
 * Acepta `YYYY-MM-DD`, `DD/MM/YYYY`, `DD-MM-YY` y fechas con mes en texto
 * (`05 OCT 2025`, `5 de octubre de 2025`). Devuelve `null` si no es válida.
 */
export function normalizeDate(raw: string): string | null {
  const value = String(raw ?? '').trim();
  if (!value) return null;

  let year: number | undefined;
  let month: number | undefined;
  let day: number | undefined;

  const iso = value.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  const dayFirst = value.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  const textMonth = value
    .toLowerCase()
    .match(/^(\d{1,2})\s*(?:de\s*)?([a-záéíóúñ]{3,})\.?\s*(?:de\s*)?(\d{4})$/);

  if (iso) {
    year = Number(iso[1]);
    month = Number(iso[2]);
    day = Number(iso[3]);
  } else if (dayFirst) {
    day = Number(dayFirst[1]);
    month = Number(dayFirst[2]);
    year = Number(dayFirst[3]);
    if (year < 100) year += 2000;
  } else if (textMonth) {
    day = Number(textMonth[1]);
    month = MONTHS[textMonth[2].slice(0, 3)];
    year = Number(textMonth[3]);
  } else {
    return null;
  }

  if (!year || !month || !day) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() + 1 !== month ||
    date.getUTCDate() !== day
  ) {
    return null;
  }

  const pad = (n: number) => String(n).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** Similitud de conceptos por tokens (Jaccard) con bonus por contención. */
export function similarity(a: string, b: string): number {
  const left = normalizeForMatch(a);
  const right = normalizeForMatch(b);
  if (!left || !right) return 0;
  if (left === right) return 1;

  const leftTokens = new Set(left.split(' ').filter((token) => token.length > 2));
  const rightTokens = new Set(right.split(' ').filter((token) => token.length > 2));
  if (!leftTokens.size || !rightTokens.size) {
    return left.includes(right) || right.includes(left) ? 0.8 : 0;
  }

  let intersection = 0;
  for (const token of leftTokens) if (rightTokens.has(token)) intersection += 1;
  const jaccard = intersection / (leftTokens.size + rightTokens.size - intersection);
  if (left.includes(right) || right.includes(left)) return Math.max(jaccard, 0.8);
  return jaccard;
}

export function inferPaymentMethod(text: string): PaymentMethod | undefined {
  const normalized = normalizeForMatch(text);
  if (/\b(spei|transferencia|transf)\b/.test(normalized)) return PaymentMethod.BANK_TRANSFER;
  if (/\b(tdc|tarjeta de credito|credito)\b/.test(normalized)) return PaymentMethod.CREDIT_CARD;
  if (/\b(tdd|tarjeta de debito|debito|pos|terminal)\b/.test(normalized)) return PaymentMethod.DEBIT_CARD;
  if (/\b(efectivo|cajero|atm|retiro)\b/.test(normalized)) return PaymentMethod.CASH;
  return undefined;
}
