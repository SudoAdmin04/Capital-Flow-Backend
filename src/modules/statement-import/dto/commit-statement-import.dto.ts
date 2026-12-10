import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PaymentMethod, TransactionStatus, TransactionType } from '../../../common/enums';

const toOptionalBoolean = ({ value }: { value: unknown }) => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  return value === 'true' || value === '1' || value === 1;
};

/** Corrección puntual de un borrador durante la revisión previa al guardado. */
export class StatementDraftOverrideDto {
  @ApiProperty({ description: 'Índice del borrador en `drafts` (0-based).', example: 0 })
  @IsInt()
  @Min(0)
  index: number;

  @ApiPropertyOptional({ description: 'Cambiar el tipo (limpia categoría/destino según las reglas).', enum: TransactionType })
  @IsOptional()
  @IsEnum(TransactionType)
  type?: TransactionType;

  @ApiPropertyOptional({ description: 'Cuenta origen (UUID propia).', format: 'uuid' })
  @IsOptional()
  @IsUUID()
  accountId?: string;

  @ApiPropertyOptional({ description: 'Cuenta destino propia (solo transferencias).', format: 'uuid' })
  @IsOptional()
  @IsUUID()
  destinationAccountId?: string;

  @ApiPropertyOptional({ description: 'Categoría propia compatible con el tipo.', format: 'uuid' })
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({ description: 'Deuda propia vinculada.', format: 'uuid' })
  @IsOptional()
  @IsUUID()
  debtId?: string;

  @ApiPropertyOptional({ description: 'Monto positivo con hasta 2 decimales.', example: 850.75 })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  amount?: number;

  @ApiPropertyOptional({ description: 'Fecha contable YYYY-MM-DD.', example: '2025-10-05' })
  @IsOptional()
  @IsDateString()
  date?: string;

  @ApiPropertyOptional({ description: 'Concepto corto.', maxLength: 160 })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  concept?: string;

  @ApiPropertyOptional({ description: 'Detalle largo.', maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({ description: 'Referencia/folio.', maxLength: 60 })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  reference?: string;

  @ApiPropertyOptional({ description: 'Medio de pago.', enum: PaymentMethod })
  @IsOptional()
  @IsEnum(PaymentMethod)
  paymentMethod?: PaymentMethod;

  @ApiPropertyOptional({ description: 'Estado inicial del movimiento.', enum: TransactionStatus })
  @IsOptional()
  @IsEnum(TransactionStatus)
  status?: TransactionStatus;
}

/** Body de `POST /statement-imports/:id/commit`. */
export class CommitStatementImportDto {
  @ApiPropertyOptional({
    description: 'Correcciones por índice de borrador. Se revalidan antes de guardar.',
    type: [StatementDraftOverrideDto],
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => StatementDraftOverrideDto)
  overrides?: StatementDraftOverrideDto[];

  @ApiPropertyOptional({
    description: 'Guardar también los movimientos marcados como posible duplicado. Por defecto `false`.',
    default: false,
  })
  @IsOptional()
  @Transform(toOptionalBoolean)
  @IsBoolean()
  allowPossibleDuplicates?: boolean;

  @ApiPropertyOptional({
    description: 'Omitir borradores inválidos en lugar de fallar todo el lote. Por defecto `false`.',
    default: false,
  })
  @IsOptional()
  @Transform(toOptionalBoolean)
  @IsBoolean()
  skipInvalid?: boolean;
}
