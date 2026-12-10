import { ApiProperty } from '@nestjs/swagger';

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
