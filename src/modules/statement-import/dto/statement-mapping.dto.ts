import { AccountType, CategoryKind, DebtDirection, DebtStatus } from '../../../common/enums';
import { CreateTransactionDto } from '../../transactions/dto/transaction.dto';
import { StatementDirection, StatementMovementKind } from './statement-extraction.dto';

export const STATEMENT_IMPORT_STATUSES = ['parsed', 'committed', 'failed'] as const;
export type StatementImportStatus = (typeof STATEMENT_IMPORT_STATUSES)[number];

/** Cuenta propia tal como la ve el mapper (sin relaciones ni timestamps). */
export interface AccountCatalogItem {
  id: string;
  name: string;
  type: AccountType;
  institution: string | null;
  last4: string | null;
  currency: string;
  isPrimary: boolean;
  isActive: boolean;
}

/** Categoría activa del usuario. */
export interface CategoryCatalogItem {
  id: string;
  name: string;
  kind: CategoryKind;
  parentId: string | null;
  isActive: boolean;
}

/**
 * Regla previa de comercio/concepto. Se aplica ANTES de la sugerencia del modelo
 * y tiene prioridad para `concept`, `categoryId`, `debtId` y `direction`.
 */
export interface MerchantRuleCatalogItem {
  id?: string;
  pattern: string;
  /** `contains` (substring, insensible a mayúsculas/acentos) o `regex`. */
  matchType?: 'contains' | 'regex';
  concept?: string | null;
  categoryId?: string | null;
  debtId?: string | null;
  direction?: StatementDirection | null;
  priority?: number;
  isActive?: boolean;
}

export interface DebtCatalogItem {
  id: string;
  name: string;
  counterparty: string | null;
  reference: string | null;
  direction: DebtDirection;
  status: DebtStatus;
}

/** Transacción ya guardada, usada solo para detectar posibles duplicados. */
export interface ExistingTransactionItem {
  id: string;
  accountId: string;
  destinationAccountId: string | null;
  date: string;
  amount: number;
  concept: string;
  reference: string | null;
  type: string;
}

export interface MappingContext {
  /** Cuenta del estado de cuenta (origen o destino según la dirección). */
  statementAccountId: string;
  accounts: AccountCatalogItem[];
  categories: CategoryCatalogItem[];
  merchantRules?: MerchantRuleCatalogItem[];
  debts?: DebtCatalogItem[];
  holderName?: string | null;
  /**
   * Si es `false`, los movimientos marcados como subcuenta/cajita se descartan
   * y se reportan en `rejected` (evita duplicar el movimiento principal).
   * Por defecto `true`: se incluyen pero quedan marcados para revisión.
   */
  includeSubAccounts?: boolean;
}

export interface DuplicateMatch {
  id: string;
  date: string;
  amount: number;
  concept: string;
  reference: string | null;
}

export interface AppliedRule {
  pattern: string;
  concept: string | null;
  categoryId: string | null;
  debtId: string | null;
  direction: StatementDirection | null;
}

/** Borrador listo para revisión; `transaction` respeta `CreateTransactionDto`. */
export interface StatementTransactionDraft {
  index: number;
  transaction: CreateTransactionDto;
  source: {
    date: string;
    direction: StatementDirection;
    kind: StatementMovementKind;
    amount: number;
    rawConcept: string;
    cleanConcept: string;
    richDetails: string | null;
    reference: string | null;
    suggestedCategoryId: string | null;
    suggestedCategoryName: string | null;
    confidence: number;
    isSubAccount: boolean;
    subAccountName: string | null;
  };
  needsReview: boolean;
  warnings: string[];
  possibleDuplicate: boolean;
  duplicateOf: DuplicateMatch | null;
  appliedRule: AppliedRule | null;
}

export interface RejectedMovement {
  index: number;
  date: string;
  amount: number;
  rawConcept: string;
  reason: string;
}

export interface BalanceCheck {
  openingBalance: number | null;
  closingBalance: number | null;
  computedClosingBalance: number | null;
  delta: number | null;
  isBalanced: boolean | null;
  tolerance: number;
  note: string | null;
}

export interface MappingChecks {
  balance: BalanceCheck;
  counts: {
    movements: number;
    drafts: number;
    rejected: number;
    needsReview: number;
    possibleDuplicates: number;
  };
  /** Códigos de alerta agregados (no bloquean el guardado por sí solos). */
  issues: string[];
  notes: string[];
}

export interface MappingResult {
  drafts: StatementTransactionDraft[];
  rejected: RejectedMovement[];
  checks: MappingChecks;
}

/** Override aplicado por el usuario durante la revisión (endpoint de commit). */
export interface DraftOverride {
  index: number;
  type?: CreateTransactionDto['type'];
  accountId?: string;
  destinationAccountId?: string;
  categoryId?: string;
  debtId?: string;
  amount?: number;
  date?: string;
  concept?: string;
  description?: string;
  reference?: string;
  paymentMethod?: CreateTransactionDto['paymentMethod'];
  status?: CreateTransactionDto['status'];
}

export interface FinalizedDraft {
  index: number;
  transaction: CreateTransactionDto;
  issues: string[];
}
