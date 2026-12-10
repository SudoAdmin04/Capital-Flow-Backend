/**
 * Pruebas del mapper (sin base de datos ni Nest DI).
 * Ejecutar con: pnpm run test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AccountType, CategoryKind, TransactionType } from '../../../common/enums';
import {
  AccountCatalogItem,
  CategoryCatalogItem,
  MappingContext,
} from '../dto/statement-mapping.dto';
import {
  StatementExtraction,
  StatementMovement,
  emptyStatementHeader,
} from '../dto/statement-extraction.dto';
import {
  StatementMapperService,
  normalizeDate,
  similarity,
} from './statement-mapper.service';

const mapper = new StatementMapperService();

const accounts: AccountCatalogItem[] = [
  {
    id: 'acc-checking',
    name: 'Cuenta Principal',
    type: AccountType.CHECKING,
    institution: 'BBVA',
    last4: '1234',
    currency: 'MXN',
    isPrimary: true,
    isActive: true,
  },
  {
    id: 'acc-savings',
    name: 'Fondo Emergencia',
    type: AccountType.SAVINGS,
    institution: 'BBVA',
    last4: '5678',
    currency: 'MXN',
    isPrimary: false,
    isActive: true,
  },
  {
    id: 'acc-card',
    name: 'Tarjeta Oro',
    type: AccountType.CREDIT_CARD,
    institution: 'BBVA',
    last4: '9999',
    currency: 'MXN',
    isPrimary: false,
    isActive: true,
  },
];

const categories: CategoryCatalogItem[] = [
  { id: 'cat-food', name: 'Supermercado', kind: CategoryKind.EXPENSE, parentId: null, isActive: true },
  { id: 'cat-salary', name: 'Sueldo', kind: CategoryKind.INCOME, parentId: null, isActive: true },
  { id: 'cat-savings', name: 'Ahorro', kind: CategoryKind.SAVINGS, parentId: null, isActive: true },
];

function movement(overrides: Partial<StatementMovement> = {}): StatementMovement {
  return {
    date: '2025-10-05',
    direction: 'OUT',
    kind: 'PAYMENT_OR_PURCHASE',
    amount: 100,
    rawConcept: 'COMPRA',
    cleanConcept: 'Compra',
    richDetails: null,
    reference: null,
    counterparty: null,
    counterpartyAccount: null,
    time: null,
    suggestedCategoryId: null,
    suggestedCategoryName: null,
    confidence: 0.95,
    needsReview: false,
    isSubAccount: false,
    subAccountName: null,
    ...overrides,
  };
}

function extraction(
  movements: StatementMovement[],
  header: Partial<StatementExtraction['header']> = {},
): StatementExtraction {
  return {
    header: { ...emptyStatementHeader(), ...header },
    movements,
    notes: [],
  };
}

function context(overrides: Partial<MappingContext> = {}): MappingContext {
  return {
    statementAccountId: 'acc-checking',
    accounts,
    categories,
    merchantRules: [],
    debts: [],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------

test('expense con categoría válida: type=expense, sin destination, sin revisión', () => {
  const result = mapper.map(
    extraction([
      movement({
        amount: 250.5,
        rawConcept: 'SUPERMERCADO SEMANAL',
        cleanConcept: 'Súper semanal',
        suggestedCategoryId: 'cat-food',
        suggestedCategoryName: 'Supermercado',
      }),
    ]),
    context(),
  );

  assert.equal(result.rejected.length, 0);
  assert.equal(result.drafts.length, 1);
  const draft = result.drafts[0];
  assert.equal(draft.transaction.type, TransactionType.EXPENSE);
  assert.equal(draft.transaction.accountId, 'acc-checking');
  assert.equal(draft.transaction.categoryId, 'cat-food');
  assert.equal(draft.transaction.destinationAccountId, undefined);
  assert.equal(draft.transaction.amount, 250.5);
  assert.equal(draft.needsReview, false);
  assert.deepEqual(draft.warnings, []);
});

test('income con categoría income: type=income y categoría asignada', () => {
  const result = mapper.map(
    extraction([
      movement({
        direction: 'IN',
        kind: 'INTEREST_OR_YIELD',
        amount: 0.01,
        rawConcept: 'RENDIMIENTO CUENTA +$0.01',
        cleanConcept: 'Rendimiento',
        suggestedCategoryId: 'cat-salary',
        suggestedCategoryName: 'Sueldo',
      }),
    ]),
    context(),
  );

  const draft = result.drafts[0];
  assert.equal(draft.transaction.type, TransactionType.INCOME);
  assert.equal(draft.transaction.categoryId, 'cat-salary');
  assert.equal(draft.transaction.amount, 0.01);
  assert.equal(draft.transaction.destinationAccountId, undefined);
  assert.equal(draft.needsReview, false);
});

test('transfer: sin categoryId, con destinationAccountId y cuenta origen correcta', () => {
  const result = mapper.map(
    extraction([
      movement({
        kind: 'TRANSFER_INTERNAL',
        amount: 1500,
        rawConcept: 'TRANSFERENCIA A FONDO EMERGENCIA',
        cleanConcept: 'Traspaso a Fondo Emergencia',
        counterpartyAccount: '****5678',
        // Aunque el modelo sugiera categoría, una transferencia debe ignorarla.
        suggestedCategoryId: 'cat-food',
      }),
    ]),
    context(),
  );

  const draft = result.drafts[0];
  assert.equal(draft.transaction.type, TransactionType.TRANSFER);
  assert.equal(draft.transaction.accountId, 'acc-checking');
  assert.equal(draft.transaction.destinationAccountId, 'acc-savings');
  assert.equal(draft.transaction.categoryId, undefined);
  assert.equal('categoryId' in draft.transaction, false);
  assert.equal(draft.needsReview, false);
});

test('transfer entrante: la cuenta del estado es el destino y la contraparte el origen', () => {
  const result = mapper.map(
    extraction([
      movement({
        direction: 'IN',
        kind: 'TRANSFER_INTERNAL',
        amount: 800,
        rawConcept: 'TRANSFERENCIA RECIBIDA DE FONDO EMERGENCIA',
        counterpartyAccount: '5678',
      }),
    ]),
    context(),
  );

  const draft = result.drafts[0];
  assert.equal(draft.transaction.type, TransactionType.TRANSFER);
  assert.equal(draft.transaction.accountId, 'acc-savings');
  assert.equal(draft.transaction.destinationAccountId, 'acc-checking');
  assert.equal(draft.transaction.categoryId, undefined);
});

test('rendimiento +$0.01 se normaliza como monto positivo (sin signo)', () => {
  const result = mapper.map(
    extraction([
      movement({
        direction: 'IN',
        kind: 'INTEREST_OR_YIELD',
        amount: 0.01,
        rawConcept: '+$0.01 RENDIMIENTO',
        cleanConcept: 'Rendimiento +$0.01',
        suggestedCategoryId: 'cat-salary',
      }),
    ]),
    context(),
  );

  assert.equal(result.drafts[0].transaction.amount, 0.01);
  assert.ok(result.drafts[0].transaction.amount > 0);
});

test('monto negativo se guarda como positivo y la dirección manda', () => {
  const result = mapper.map(
    extraction([
      movement({
        direction: 'OUT',
        amount: -349.999,
        rawConcept: 'CARGO',
        cleanConcept: 'Cargo',
        suggestedCategoryId: 'cat-food',
      }),
    ]),
    context(),
  );

  assert.equal(result.drafts[0].transaction.amount, 350);
  assert.equal(result.drafts[0].transaction.type, TransactionType.EXPENSE);
});

test('pago de tarjeta desde cuenta: transfer a la tarjeta propia', () => {
  const result = mapper.map(
    extraction([
      movement({
        kind: 'CARD_PAYMENT',
        amount: 3200,
        rawConcept: 'PAGO TARJETA DE CREDITO 9999',
        counterpartyAccount: '9999',
      }),
    ]),
    context(),
  );

  const draft = result.drafts[0];
  assert.equal(draft.transaction.type, TransactionType.TRANSFER);
  assert.equal(draft.transaction.accountId, 'acc-checking');
  assert.equal(draft.transaction.destinationAccountId, 'acc-card');
  assert.equal(draft.transaction.categoryId, undefined);
});

test('pago recibido en la tarjeta: origen = cuenta propia, destino = tarjeta', () => {
  const result = mapper.map(
    extraction([
      movement({
        direction: 'IN',
        kind: 'CARD_PAYMENT',
        amount: 3200,
        rawConcept: 'PAGO RECIBIDO',
        counterpartyAccount: '1234',
      }),
    ]),
    context({ statementAccountId: 'acc-card' }),
  );

  const draft = result.drafts[0];
  assert.equal(draft.transaction.type, TransactionType.TRANSFER);
  assert.equal(draft.transaction.accountId, 'acc-checking');
  assert.equal(draft.transaction.destinationAccountId, 'acc-card');
});

test('truncamiento: concept 160, description 2000, reference 60', () => {
  const result = mapper.map(
    extraction([
      movement({
        rawConcept: 'X'.repeat(300),
        cleanConcept: 'X'.repeat(300),
        richDetails: 'Y'.repeat(3000),
        reference: 'R'.repeat(100),
        suggestedCategoryId: 'cat-food',
      }),
    ]),
    context(),
  );

  const draft = result.drafts[0];
  assert.equal(draft.transaction.concept.length, 160);
  assert.equal(draft.transaction.description?.length, 2000);
  assert.equal(draft.transaction.reference?.length, 60);
});

test('categoría incompatible con el tipo: se descarta y marca revisión', () => {
  const result = mapper.map(
    extraction([
      movement({
        direction: 'OUT',
        amount: 50,
        rawConcept: 'CARGO RARO',
        suggestedCategoryId: 'cat-salary', // categoría income para un egreso
      }),
    ]),
    context(),
  );

  const draft = result.drafts[0];
  assert.equal(draft.transaction.categoryId, undefined);
  assert.equal(draft.needsReview, true);
  assert.ok(draft.warnings.includes('category_kind_mismatch'));
});

test('regla de comercio: prioridad para concept y categoryId sobre la IA', () => {
  const result = mapper.map(
    extraction([
      movement({
        amount: 219,
        rawConcept: 'NETFLIX.COM 1234',
        cleanConcept: 'Netflix.com',
        suggestedCategoryId: 'cat-savings',
      }),
    ]),
    context({
      merchantRules: [
        {
          pattern: 'netflix',
          concept: 'Netflix',
          categoryId: 'cat-food',
          priority: 10,
        },
      ],
    }),
  );

  const draft = result.drafts[0];
  assert.equal(draft.transaction.concept, 'Netflix');
  assert.equal(draft.transaction.categoryId, 'cat-food');
  assert.equal(draft.appliedRule?.pattern, 'netflix');
});

test('conciliación de saldos: coincide cuando opening + IN - OUT = closing', () => {
  const result = mapper.map(
    extraction(
      [
        movement({ direction: 'IN', amount: 50, suggestedCategoryId: 'cat-salary' }),
        movement({ direction: 'OUT', amount: 20, suggestedCategoryId: 'cat-food' }),
      ],
      { openingBalance: 100, closingBalance: 130 },
    ),
    context(),
  );

  assert.equal(result.checks.balance.computedClosingBalance, 130);
  assert.equal(result.checks.balance.delta, 0);
  assert.equal(result.checks.balance.isBalanced, true);
  assert.ok(!result.checks.issues.includes('balance_mismatch'));
});

test('conciliación de saldos: diferencia solo informativa', () => {
  const result = mapper.map(
    extraction([movement({ direction: 'OUT', amount: 20, suggestedCategoryId: 'cat-food' })], {
      openingBalance: 100,
      closingBalance: 999,
    }),
    context(),
  );

  assert.equal(result.checks.balance.isBalanced, false);
  assert.equal(result.checks.balance.delta, -919);
  assert.ok(result.checks.issues.includes('balance_mismatch'));
  // No bloquea: el borrador sigue existiendo.
  assert.equal(result.drafts.length, 1);
});

test('duplicados: marca coincidencia por cuenta, fecha, monto y concepto', () => {
  const result = mapper.map(
    extraction([
      movement({
        amount: 250.5,
        rawConcept: 'SUPERMERCADO SEMANAL',
        cleanConcept: 'Súper semanal',
        suggestedCategoryId: 'cat-food',
      }),
    ]),
    context(),
  );

  const count = mapper.markDuplicates(result.drafts, [
    {
      id: 'tx-existing',
      accountId: 'acc-checking',
      destinationAccountId: null,
      date: '2025-10-05',
      amount: 250.5,
      concept: 'Súper semanal',
      reference: null,
      type: 'expense',
    },
  ]);

  assert.equal(count, 1);
  assert.equal(result.drafts[0].possibleDuplicate, true);
  assert.equal(result.drafts[0].duplicateOf?.id, 'tx-existing');
  assert.ok(result.drafts[0].warnings.includes('possible_duplicate'));
});

test('duplicados: no marca si cambia el monto', () => {
  const result = mapper.map(
    extraction([movement({ amount: 250.5, suggestedCategoryId: 'cat-food' })]),
    context(),
  );

  const count = mapper.markDuplicates(result.drafts, [
    {
      id: 'tx-existing',
      accountId: 'acc-checking',
      destinationAccountId: null,
      date: '2025-10-05',
      amount: 999,
      concept: 'Compra',
      reference: null,
      type: 'expense',
    },
  ]);

  assert.equal(count, 0);
  assert.equal(result.drafts[0].possibleDuplicate, false);
});

test('subcuentas: se excluyen con includeSubAccounts=false', () => {
  const result = mapper.map(
    extraction([
      movement({
        isSubAccount: true,
        subAccountName: 'Cajita viajes',
        suggestedCategoryId: 'cat-food',
      }),
    ]),
    context({ includeSubAccounts: false }),
  );

  assert.equal(result.drafts.length, 0);
  assert.equal(result.rejected[0].reason, 'sub_account_skipped');
});

test('subcuentas: se incluyen con aviso cuando includeSubAccounts=true', () => {
  const result = mapper.map(
    extraction([
      movement({
        isSubAccount: true,
        subAccountName: 'Cajita viajes',
        suggestedCategoryId: 'cat-food',
      }),
    ]),
    context({ includeSubAccounts: true }),
  );

  const draft = result.drafts[0];
  assert.equal(draft.needsReview, true);
  assert.ok(draft.warnings.includes('sub_account_movement'));
});

test('transferencia sin contraparte propia: se degrada y pide revisión', () => {
  const result = mapper.map(
    extraction([
      movement({
        kind: 'TRANSFER_INTERNAL',
        amount: 900,
        rawConcept: 'TRANSFERENCIA A CUENTA DESCONOCIDA',
      }),
    ]),
    context(),
  );

  const draft = result.drafts[0];
  assert.equal(draft.transaction.type, TransactionType.EXPENSE);
  assert.equal(draft.transaction.destinationAccountId, undefined);
  assert.equal(draft.needsReview, true);
  assert.ok(draft.warnings.includes('unresolved_internal_transfer'));
});

test('duplicados dentro del documento: se descarta la fila repetida', () => {
  const repeated = movement({
    amount: 100,
    rawConcept: 'COMPRA DUPLICADA',
    cleanConcept: 'Compra duplicada',
    suggestedCategoryId: 'cat-food',
  });
  const result = mapper.map(extraction([repeated, { ...repeated }]), context());

  assert.equal(result.drafts.length, 1);
  assert.equal(result.rejected[0].reason, 'duplicate_in_statement');
});

test('finalizeDraft: un override a transfer limpia la categoría y valida destino', () => {
  const result = mapper.map(
    extraction([movement({ amount: 100, suggestedCategoryId: 'cat-food' })]),
    context(),
  );

  const finalized = mapper.finalizeDraft(
    result.drafts[0],
    {
      index: 0,
      type: TransactionType.TRANSFER,
      destinationAccountId: 'acc-savings',
      categoryId: 'cat-food',
    },
    context(),
  );

  assert.deepEqual(finalized.issues, []);
  assert.equal(finalized.transaction.type, TransactionType.TRANSFER);
  assert.equal(finalized.transaction.categoryId, undefined);
  assert.equal(finalized.transaction.destinationAccountId, 'acc-savings');
});

test('normalizeDate acepta ISO, día/mes/año y mes en texto', () => {
  assert.equal(normalizeDate('2025-10-05'), '2025-10-05');
  assert.equal(normalizeDate('05/10/2025'), '2025-10-05');
  assert.equal(normalizeDate('5 de octubre de 2025'), '2025-10-05');
  assert.equal(normalizeDate('05 OCT 2025'), '2025-10-05');
  assert.equal(normalizeDate('31/02/2025'), null);
  assert.equal(normalizeDate('sin fecha'), null);
});

test('similarity: conceptos equivalentes superan el umbral de duplicado', () => {
  assert.equal(similarity('Súper semanal', 'super semanal'), 1);
  assert.ok(similarity('PAGO TARJETA DE CREDITO', 'Pago tarjeta credito') >= 0.8);
  assert.ok(similarity('Netflix', 'Gasolina') < 0.8);
});
