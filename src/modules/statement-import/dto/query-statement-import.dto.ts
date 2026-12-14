import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';
import { STATEMENT_IMPORT_STATUSES, StatementImportStatus } from './statement-mapping.dto';

/**
 * Query de `GET /statement-imports` (historial de importaciones).
 *
 * Hereda `pagina`, `registros` y `buscar` de `PaginationQueryDto`.
 * `buscar` filtra por banco, cuenta/CLABE/últimos 4, titular o periodo.
 */
export class QueryStatementImportsDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Filtrar por estado de la importación.',
    enum: STATEMENT_IMPORT_STATUSES,
    example: 'committed',
  })
  @IsOptional()
  @IsIn(STATEMENT_IMPORT_STATUSES)
  status?: StatementImportStatus;

  @ApiPropertyOptional({
    description: 'Filtrar por cuenta propia asociada al estado de cuenta.',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID()
  accountId?: string;
}
