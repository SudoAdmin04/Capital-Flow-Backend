/**
 * Contratos de salida del extractor (agnóstico al banco).
 *
 * El modelo devuelve exactamente esta forma (ver `statement-extraction.schema.ts`).
 * `amount` siempre es positivo: la dirección va en `direction`.
 */

export type StatementDirection = 'IN' | 'OUT';

export type StatementMovementKind =
  | 'PAYMENT_OR_PURCHASE'
  | 'TRANSFER_INTERNAL'
  | 'TRANSFER_EXTERNAL'
  | 'INTEREST_OR_YIELD'
  | 'FEE_OR_TAX'
  | 'CARD_PAYMENT'
  | 'OTHER';

export const STATEMENT_DIRECTIONS: StatementDirection[] = ['IN', 'OUT'];

export const STATEMENT_MOVEMENT_KINDS: StatementMovementKind[] = [
  'PAYMENT_OR_PURCHASE',
  'TRANSFER_INTERNAL',
  'TRANSFER_EXTERNAL',
  'INTEREST_OR_YIELD',
  'FEE_OR_TAX',
  'CARD_PAYMENT',
  'OTHER',
];

/** Encabezado de cuenta/periodo detectado en el estado de cuenta. */
export interface StatementHeader {
  bank: string | null;
  /** ISO 4217 (ej. MXN). */
  currency: string | null;
  accountNumberMasked: string | null;
  clabe: string | null;
  last4: string | null;
  holderName: string | null;
  periodFrom: string | null;
  periodTo: string | null;
  openingBalance: number | null;
  closingBalance: number | null;
}

/** Un movimiento tal como lo extrae el modelo, antes de mapearlo a `CreateTransactionDto`. */
export interface StatementMovement {
  /** `YYYY-MM-DD`. */
  date: string;
  direction: StatementDirection;
  kind: StatementMovementKind;
  /** Positivo, hasta 2 decimales. */
  amount: number;
  rawConcept: string;
  cleanConcept: string;
  richDetails: string | null;
  reference: string | null;
  counterparty: string | null;
  /** CLABE / cuenta / últimos 4 de la contraparte, si el documento los muestra. */
  counterpartyAccount: string | null;
  /** Hora, clave SPEI o dato temporal relevante. */
  time: string | null;
  /** Solo un ID del catálogo enviado en el prompt, o null. */
  suggestedCategoryId: string | null;
  suggestedCategoryName: string | null;
  /** 0 a 1. */
  confidence: number;
  needsReview: boolean;
  /** Movimiento de subcuenta/apartado/cajita (no confundir con la cuenta principal). */
  isSubAccount: boolean;
  subAccountName: string | null;
}

export interface StatementExtraction {
  header: StatementHeader;
  movements: StatementMovement[];
  /** Observaciones del modelo sobre secciones ignoradas o datos dudosos. */
  notes: string[];
}

export function emptyStatementHeader(): StatementHeader {
  return {
    bank: null,
    currency: null,
    accountNumberMasked: null,
    clabe: null,
    last4: null,
    holderName: null,
    periodFrom: null,
    periodTo: null,
    openingBalance: null,
    closingBalance: null,
  };
}
