import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

const toOptionalBoolean = ({ value }: { value: unknown }) => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  return value === 'true' || value === '1' || value === 1;
};

/**
 * En multipart todos los campos llegan como texto. Un campo vacío debe
 * comportarse como "no enviado" para que la validación opcional no falle.
 */
const emptyToUndefined = ({ value }: { value: unknown }) => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : undefined;
};

/**
 * Body de `POST /statement-imports/parse`.
 *
 * Se acepta multipart (`file` PDF) o JSON (`pdfBase64` / `text`).
 * En multipart, `merchantRules` viaja como string JSON.
 */
export class ParseStatementDto {
  @ApiPropertyOptional({
    description:
      'Cuenta propia a la que pertenece el estado de cuenta. Si se omite (o no pertenece al usuario) se infiere por CLABE/últimos 4/institución del encabezado. Obtén tus cuentas en `GET /api/accounts`.',
    format: 'uuid',
    example: '',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsUUID()
  accountId?: string;

  @ApiPropertyOptional({
    description: 'Texto plano del estado de cuenta (alternativa al PDF).',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  text?: string;

  @ApiPropertyOptional({
    description: 'PDF en base64 (alternativa al multipart `file`). Sin el prefijo data: si se incluye, se limpia.',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  pdfBase64?: string;

  @ApiPropertyOptional({ description: 'Nombre del PDF (solo informativo).', maxLength: 200 })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  @MaxLength(200)
  fileName?: string;

  @ApiPropertyOptional({
    description: 'Nombre del titular declarado, útil para distinguir transferencias internas.',
    maxLength: 160,
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  @MaxLength(160)
  holderName?: string;

  @ApiPropertyOptional({
    description:
      'Reglas previas de comercio/concepto. En multipart envíalo como string JSON, ej. ' +
      '[{"pattern":"netflix","concept":"Netflix","categoryId":"<uuid>"}]. En JSON puede ser un arreglo. ' +
      'Tienen prioridad sobre la sugerencia del modelo.',
    type: 'array',
    items: { type: 'object' },
    example: [],
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  merchantRules?: unknown;

  @ApiPropertyOptional({
    description: 'Incluir movimientos de subcuentas/cajitas (se marcan para revisión). Por defecto `true`.',
    default: true,
  })
  @IsOptional()
  @Transform(toOptionalBoolean)
  @IsBoolean()
  includeSubAccounts?: boolean;
}
