import {
  Body,
  Controller,
  Param,
  ParseUUIDPipe,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { ApiGlobalResponse } from '../../common/decorators/api-response.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import { AuthUser, UsuarioActual } from '../../common/decorators/usuario-actual.decorator';
import { CommitStatementImportDto } from './dto/commit-statement-import.dto';
import { ParseStatementDto } from './dto/parse-statement.dto';
import {
  StatementCommitResponseDto,
  StatementParseResponseDto,
} from './dto/statement-import-response.dto';
import { StatementImportService, UploadedPdfFile } from './services/statement-import.service';

const MAX_PDF_BYTES = 15 * 1024 * 1024;

@ApiTags('statement-imports')
@ApiBearerAuth()
@Controller('statement-imports')
export class StatementImportController {
  constructor(private readonly service: StatementImportService) {}

  @Post('parse')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_PDF_BYTES } }))
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiOperation({
    summary: 'Analizar un estado de cuenta (PDF o texto) y devolver borradores',
    description:
      'Extrae encabezado + movimientos con un modelo de lenguaje (agnóstico al banco), los mapea a `CreateTransactionDto` aplicando reglas de comercio, valida categorías/cuentas, concilia saldos y detecta posibles duplicados. Devuelve `importId` para el commit.',
  })
  @ApiBody({
    description:
      'Multipart con `file` (PDF) o JSON con `pdfBase64`/`text`. `merchantRules` puede ser un arreglo o un string JSON.',
    schema: {
      type: 'object',
      properties: {
        file: { type: 'string', format: 'binary' },
        accountId: { type: 'string', format: 'uuid' },
        text: { type: 'string' },
        pdfBase64: { type: 'string' },
        fileName: { type: 'string' },
        holderName: { type: 'string' },
        merchantRules: { type: 'string', description: 'Arreglo JSON de reglas' },
        includeSubAccounts: { type: 'boolean', default: true },
      },
    },
  })
  @ResponseMessage('Estado de cuenta analizado exitosamente')
  @ApiGlobalResponse({
    status: 201,
    description: 'Borradores de transacción generados para revisión.',
    type: StatementParseResponseDto,
    message: 'Estado de cuenta analizado exitosamente',
  })
  parse(
    @UsuarioActual() user: AuthUser,
    @Body() dto: ParseStatementDto,
    @UploadedFile() file?: UploadedPdfFile,
  ) {
    return this.service.parse(user.userId, dto, file);
  }

  @Post(':id/commit')
  @ApiOperation({
    summary: 'Guardar los movimientos revisados de una importación',
    description:
      'Revalida cada borrador contra los catálogos actuales, aplica correcciones por índice y guarda todo en una transacción TypeORM. Omite posibles duplicados salvo `allowPossibleDuplicates=true`.',
  })
  @ApiParam({ name: 'id', description: 'UUID de la importación devuelto por `parse`.', format: 'uuid' })
  @ResponseMessage('Importación confirmada exitosamente')
  @ApiGlobalResponse({
    status: 201,
    description: 'Transacciones creadas en una única transacción.',
    type: StatementCommitResponseDto,
    message: 'Importación confirmada exitosamente',
  })
  commit(
    @UsuarioActual() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CommitStatementImportDto,
  ) {
    return this.service.commit(user.userId, id, dto);
  }
}
