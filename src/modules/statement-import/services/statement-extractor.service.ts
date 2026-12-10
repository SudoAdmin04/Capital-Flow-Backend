import { BadGatewayException, Inject, Injectable } from '@nestjs/common';
import {
  AccountCatalogItem,
  CategoryCatalogItem,
  MerchantRuleCatalogItem,
} from '../dto/statement-mapping.dto';
import {
  StatementDirection,
  StatementExtraction,
  StatementHeader,
  StatementMovement,
  StatementMovementKind,
  STATEMENT_DIRECTIONS,
  STATEMENT_MOVEMENT_KINDS,
} from '../dto/statement-extraction.dto';
import { STATEMENT_EXTRACTION_SCHEMA } from '../dto/statement-extraction.schema';
import { buildStatementSystemPrompt, buildStatementUserPrompt } from '../prompts/statement.prompt';
import {
  STATEMENT_EXTRACTION_CLIENT,
  StatementExtractionClient,
  StatementExtractionPdf,
} from './statement-extractor.client';

export interface ExtractStatementInput {
  /** `null` cuando aún no se conoce (se resuelve después con el encabezado). */
  account: AccountCatalogItem | null;
  accounts: AccountCatalogItem[];
  categories: CategoryCatalogItem[];
  merchantRules: MerchantRuleCatalogItem[];
  holderName?: string | null;
  fileName?: string | null;
  pdf?: StatementExtractionPdf;
  text?: string;
}

@Injectable()
export class StatementExtractorService {
  constructor(
    @Inject(STATEMENT_EXTRACTION_CLIENT)
    private readonly client: StatementExtractionClient,
  ) {}

  /**
   * Invoca el modelo con prompt + esquema estricto y normaliza la respuesta.
   * La normalización evita que datos raros del modelo rompan el mapper.
   */
  async extract(input: ExtractStatementInput): Promise<StatementExtraction> {
    const raw = await this.client.extract({
      systemPrompt: buildStatementSystemPrompt(),
      userPrompt: buildStatementUserPrompt({
        statementAccount: input.account,
        accounts: input.accounts,
        categories: input.categories,
        merchantRules: input.merchantRules,
        holderName: input.holderName,
        fileName: input.fileName,
      }),
      schema: STATEMENT_EXTRACTION_SCHEMA,
      pdf: input.pdf,
      text: input.text,
    });

    return normalizeStatementExtraction(raw);
  }
}

// ---------- normalización defensiva ----------

function asString(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.replace(/[^0-9.,-]/g, '').replace(/,/g, ''));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asBoolean(value: unknown): boolean {
  return value === true || value === 'true' || value === 1 || value === '1';
}

function asDirection(value: unknown): StatementDirection | null {
  const normalized = String(value ?? '').trim().toUpperCase();
  return (STATEMENT_DIRECTIONS as string[]).includes(normalized)
    ? (normalized as StatementDirection)
    : null;
}

function asKind(value: unknown): StatementMovementKind {
  const normalized = String(value ?? '').trim().toUpperCase();
  return (STATEMENT_MOVEMENT_KINDS as string[]).includes(normalized)
    ? (normalized as StatementMovementKind)
    : 'OTHER';
}

function normalizeHeader(value: unknown): StatementHeader {
  const header = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return {
    bank: asString(header.bank) ?? asString(header.institution),
    currency: asString(header.currency)?.toUpperCase().slice(0, 3) ?? null,
    accountNumberMasked: asString(header.accountNumberMasked) ?? asString(header.accountNumber),
    clabe: asString(header.clabe),
    last4: asString(header.last4),
    holderName: asString(header.holderName) ?? asString(header.holder),
    periodFrom: asString(header.periodFrom),
    periodTo: asString(header.periodTo),
    openingBalance: asNumber(header.openingBalance),
    closingBalance: asNumber(header.closingBalance),
  };
}

function normalizeMovement(value: unknown): StatementMovement | null {
  if (!value || typeof value !== 'object') return null;
  const movement = value as Record<string, unknown>;

  const direction = asDirection(movement.direction);
  const date = asString(movement.date) ?? '';
  if (!date && asNumber(movement.amount) === null) return null;

  const confidenceRaw = asNumber(movement.confidence);
  const confidence = confidenceRaw === null ? 0.5 : Math.min(1, Math.max(0, confidenceRaw));

  const rawConcept = asString(movement.rawConcept) ?? asString(movement.cleanConcept) ?? '';
  const cleanConcept = asString(movement.cleanConcept) ?? rawConcept;

  return {
    date,
    // Una dirección inválida se marca para revisión; el mapper la trata como salida.
    direction: direction ?? 'OUT',
    kind: asKind(movement.kind),
    amount: asNumber(movement.amount) ?? 0,
    rawConcept,
    cleanConcept,
    richDetails: asString(movement.richDetails),
    reference: asString(movement.reference),
    counterparty: asString(movement.counterparty),
    counterpartyAccount: asString(movement.counterpartyAccount),
    time: asString(movement.time),
    suggestedCategoryId: asString(movement.suggestedCategoryId),
    suggestedCategoryName: asString(movement.suggestedCategoryName),
    confidence,
    needsReview: asBoolean(movement.needsReview) || direction === null,
    isSubAccount: asBoolean(movement.isSubAccount),
    subAccountName: asString(movement.subAccountName),
  };
}

/** Convierte la respuesta cruda del modelo en el contrato interno. */
export function normalizeStatementExtraction(raw: unknown): StatementExtraction {
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      throw new BadGatewayException('El modelo devolvió texto que no es JSON.');
    }
  }
  if (!raw || typeof raw !== 'object') {
    throw new BadGatewayException('El modelo no devolvió un objeto de extracción.');
  }

  const payload = raw as Record<string, unknown>;
  const movementsRaw = payload.movements;
  if (!Array.isArray(movementsRaw)) {
    throw new BadGatewayException('La extracción no incluye una lista de movimientos.');
  }

  const movements = movementsRaw
    .map((movement) => normalizeMovement(movement))
    .filter((movement): movement is StatementMovement => movement !== null);

  const notes = Array.isArray(payload.notes)
    ? payload.notes.map(asString).filter((note): note is string => Boolean(note))
    : [];

  return {
    header: normalizeHeader(payload.header),
    movements,
    notes,
  };
}
