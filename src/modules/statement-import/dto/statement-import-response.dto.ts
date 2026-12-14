import { ApiProperty } from '@nestjs/swagger';
import { STATEMENT_IMPORT_STATUSES, StatementImportStatus } from './statement-mapping.dto';

export class StatementDraftResponseDto {
  @ApiProperty({ description: 'Índice del movimiento extraído.', example: 0 })
  index: number;

  @ApiProperty({
    description: 'Borrador compatible con `CreateTransactionDto` (transferencias sin `categoryId`).',
    type: Object,
  })
  transaction: Record<string, unknown>;

  @ApiProperty({ description: 'Datos originales de la fila + sugerencia del modelo.', type: Object })
  source: Record<string, unknown>;

  @ApiProperty({ description: '`true` si requiere corrección o confirmación manual.', example: false })
  needsReview: boolean;

  @ApiProperty({
    description: 'Códigos de alerta (`missing_category`, `category_kind_mismatch`, `possible_duplicate`, ...).',
    type: [String],
  })
  warnings: string[];

  @ApiProperty({ description: 'Posible duplicado contra una transacción ya guardada.', example: false })
  possibleDuplicate: boolean;

  @ApiProperty({ description: 'Transacción existente que coincide, si aplica.', type: Object, nullable: true })
  duplicateOf: Record<string, unknown> | null;

  @ApiProperty({ description: 'Regla de comercio aplicada, si aplica.', type: Object, nullable: true })
  appliedRule: Record<string, unknown> | null;
}

export class StatementRejectedResponseDto {
  @ApiProperty({ example: 3 })
  index: number;

  @ApiProperty({ example: '2025-10-05' })
  date: string;

  @ApiProperty({ example: 120.5 })
  amount: number;

  @ApiProperty({ example: 'COMPRA POS' })
  rawConcept: string;

  @ApiProperty({
    description: 'Motivo (`invalid_date`, `non_positive_amount`, `sub_account_skipped`, `duplicate_in_statement`).',
    example: 'invalid_date',
  })
  reason: string;
}

export class StatementParseResponseDto {
  @ApiProperty({ description: 'ID de la sesión de importación para el commit.', example: 'e5f6a7b8-c9d0-1234-efab-345678901234' })
  importId: string;

  @ApiProperty({ description: 'Estado de la importación.', example: 'parsed' })
  status: string;

  @ApiProperty({ description: 'Cuenta propia asociada al estado de cuenta.', format: 'uuid' })
  accountId: string;

  @ApiProperty({ description: 'Encabezado detectado (banco, moneda, periodo, saldos).', type: Object })
  header: Record<string, unknown>;

  @ApiProperty({ description: 'Borradores listos para revisión.', type: [StatementDraftResponseDto] })
  drafts: StatementDraftResponseDto[];

  @ApiProperty({ description: 'Filas descartadas con su motivo.', type: [StatementRejectedResponseDto] })
  rejected: StatementRejectedResponseDto[];

  @ApiProperty({ description: 'Conciliación de saldos, conteos y códigos de alerta.', type: Object })
  checks: Record<string, unknown>;
}

export class StatementCommitResponseDto {
  @ApiProperty({ example: 'e5f6a7b8-c9d0-1234-efab-345678901234' })
  importId: string;

  @ApiProperty({ example: 'committed' })
  status: string;

  @ApiProperty({ description: 'Transacciones creadas.', example: 12 })
  created: number;

  @ApiProperty({ description: 'IDs de las transacciones creadas.', type: [String] })
  transactionIds: string[];

  @ApiProperty({ description: 'Índices omitidos por ser posibles duplicados.', type: [Number] })
  skippedDuplicates: number[];

  @ApiProperty({ description: 'Borradores inválidos omitidos con `skipInvalid`.', type: [Object] })
  skippedInvalid: Array<{ index: number; issues: string[] }>;
}

export class StatementImportCountsResponseDto {
  @ApiProperty({ description: 'Movimientos extraídos por el modelo.', example: 42 })
  movements: number;

  @ApiProperty({ description: 'Borradores válidos generados.', example: 40 })
  drafts: number;

  @ApiProperty({ description: 'Filas descartadas.', example: 2 })
  rejected: number;

  @ApiProperty({ description: 'Borradores marcados para revisión.', example: 7 })
  needsReview: number;

  @ApiProperty({ description: 'Borradores marcados como posible duplicado.', example: 1 })
  possibleDuplicates: number;
}

export class StatementImportBalanceResponseDto {
  @ApiProperty({ example: 1000, nullable: true })
  openingBalance: number | null;

  @ApiProperty({ example: 1250.5, nullable: true })
  closingBalance: number | null;

  @ApiProperty({ description: 'Saldo final calculado (inicial + entradas - salidas).', example: 1250.5, nullable: true })
  computedClosingBalance: number | null;

  @ApiProperty({ description: 'Diferencia contra el saldo final reportado.', example: 0, nullable: true })
  delta: number | null;

  @ApiProperty({ description: '`true` si la diferencia está dentro de la tolerancia.', example: true, nullable: true })
  isBalanced: boolean | null;

  @ApiProperty({ example: 0.01 })
  tolerance: number;

  @ApiProperty({
    description: 'Explicación legible de la conciliación (informativa, no bloquea el guardado).',
    nullable: true,
  })
  note: string | null;
}

export class StatementImportSummaryResponseDto {
  @ApiProperty({ description: 'ID de la importación.', example: 'e5f6a7b8-c9d0-1234-efab-345678901234' })
  id: string;

  @ApiProperty({ description: 'Cuenta propia asociada.', format: 'uuid' })
  accountId: string;

  @ApiProperty({ description: 'Nombre de la cuenta propia.', example: 'Nómina BBVA', nullable: true })
  accountName: string | null;

  @ApiProperty({ description: 'Estado de la importación.', enum: STATEMENT_IMPORT_STATUSES, example: 'committed' })
  status: StatementImportStatus;

  @ApiProperty({ description: 'Banco/institución detectada.', example: 'BBVA', nullable: true })
  bank: string | null;

  @ApiProperty({ description: 'Moneda ISO 4217.', example: 'MXN', nullable: true })
  currency: string | null;

  @ApiProperty({ description: 'Cuenta enmascarada (si el documento la muestra).', nullable: true })
  accountNumberMasked: string | null;

  @ApiProperty({ description: 'Últimos 4 dígitos.', example: '1234', nullable: true })
  last4: string | null;

  @ApiProperty({ description: 'Inicio del periodo (YYYY-MM-DD).', example: '2026-11-01', nullable: true })
  periodFrom: string | null;

  @ApiProperty({ description: 'Fin del periodo (YYYY-MM-DD).', example: '2026-11-30', nullable: true })
  periodTo: string | null;

  @ApiProperty({ example: 1000, nullable: true })
  openingBalance: number | null;

  @ApiProperty({ example: 1250.5, nullable: true })
  closingBalance: number | null;

  @ApiProperty({ description: 'Conteos de movimientos/borradores.', type: StatementImportCountsResponseDto })
  counts: StatementImportCountsResponseDto;

  @ApiProperty({
    description: 'Conciliación de saldos del periodo.',
    type: StatementImportBalanceResponseDto,
    nullable: true,
  })
  balance: StatementImportBalanceResponseDto | null;

  @ApiProperty({
    description: 'Códigos de alerta agregados (ej. `balance_mismatch`, `possible_duplicate`).',
    type: [String],
  })
  issues: string[];

  @ApiProperty({ description: 'Fecha de confirmación (ISO 8601).', format: 'date-time', nullable: true })
  committedAt: string | null;

  @ApiProperty({ description: 'Fecha de creación (ISO 8601).', format: 'date-time' })
  createdAt: string;

  @ApiProperty({ description: 'Última actualización (ISO 8601).', format: 'date-time' })
  updatedAt: string;
}

export class StatementImportDetailResponseDto extends StatementImportSummaryResponseDto {
  @ApiProperty({ description: 'Encabezado completo detectado en el documento.', type: Object })
  header: Record<string, unknown>;

  @ApiProperty({ description: 'Borradores mapeados (listos para revisar o re-confirmar).', type: [StatementDraftResponseDto] })
  drafts: StatementDraftResponseDto[];

  @ApiProperty({ description: 'Chequeos completos (balance, conteos, issues, notes).', type: Object })
  checks: Record<string, unknown>;

  @ApiProperty({ description: 'Observaciones del modelo sobre el documento.', type: [String] })
  notes: string[];

  @ApiProperty({
    description: 'IDs de las transacciones creadas al confirmar (null si aún no se confirma).',
    type: [String],
    nullable: true,
  })
  committedTransactionIds: string[] | null;
}
