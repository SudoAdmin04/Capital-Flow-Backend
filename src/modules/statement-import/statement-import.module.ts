import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Account } from '../accounts/account.entity';
import { Category } from '../categories/category.entity';
import { Debt } from '../debts/debt.entity';
import { Transaction } from '../transactions/transaction.entity';
import { MerchantRule } from './merchant-rule.entity';
import { StatementImport } from './statement-import.entity';
import { StatementImportController } from './statement-import.controller';
import { GeminiStatementExtractionClient } from './services/gemini-statement-extraction.client';
import { MerchantRulesService } from './services/merchant-rules.service';
import {
  OpenAiStatementExtractionClient,
  STATEMENT_EXTRACTION_CLIENT,
} from './services/statement-extractor.client';
import { StatementExtractorService } from './services/statement-extractor.service';
import { StatementImportService } from './services/statement-import.service';
import { StatementMapperService } from './services/statement-mapper.service';

export type StatementLlmProvider = 'gemini' | 'openai';

/**
 * Resuelve qué adaptador usar para la extracción:
 *
 * 1. `STATEMENT_LLM_PROVIDER` explícito (`gemini` | `openai`).
 * 2. Si `STATEMENT_LLM_BASE_URL` apunta a `generativelanguage.googleapis.com`.
 * 3. Si la key es de Google (`AIza...` o el formato nuevo `AQ....`).
 * 4. Por defecto, OpenAI (API de Responses).
 */
export function resolveStatementLlmProvider(config: ConfigService): StatementLlmProvider {
  const explicit = (config.get<string>('STATEMENT_LLM_PROVIDER') ?? '').trim().toLowerCase();
  if (explicit === 'gemini' || explicit === 'google' || explicit === 'google-gemini') {
    return 'gemini';
  }
  if (explicit === 'openai' || explicit === 'responses' || explicit === 'gpt') {
    return 'openai';
  }

  const baseUrl = (config.get<string>('STATEMENT_LLM_BASE_URL') ?? '').toLowerCase();
  if (baseUrl.includes('generativelanguage.googleapis.com')) return 'gemini';

  const apiKey = (config.get<string>('STATEMENT_LLM_API_KEY') ?? '').trim();
  if (apiKey.startsWith('AIza') || apiKey.startsWith('AQ.')) return 'gemini';

  return 'openai';
}

const logger = new Logger('StatementExtraction');

@Module({
  imports: [
    TypeOrmModule.forFeature([StatementImport, MerchantRule, Account, Category, Debt, Transaction]),
  ],
  controllers: [StatementImportController],
  providers: [
    StatementImportService,
    StatementMapperService,
    StatementExtractorService,
    MerchantRulesService,
    OpenAiStatementExtractionClient,
    GeminiStatementExtractionClient,
    // El adaptador se elige con STATEMENT_LLM_PROVIDER (o se infiere de la key/base URL).
    {
      provide: STATEMENT_EXTRACTION_CLIENT,
      useFactory: (
        config: ConfigService,
        openai: OpenAiStatementExtractionClient,
        gemini: GeminiStatementExtractionClient,
      ) => {
        const provider = resolveStatementLlmProvider(config);
        const apiKey = (config.get<string>('STATEMENT_LLM_API_KEY') ?? '').trim();
        const model =
          config.get<string>('STATEMENT_LLM_MODEL') ??
          (provider === 'gemini' ? 'gemini-3.5-flash' : 'gpt-4.1-mini');

        if (!apiKey) {
          logger.warn(
            'STATEMENT_LLM_API_KEY no está definida: POST /statement-imports/parse responderá 503.',
          );
        } else {
          logger.log(`Extractor de estados de cuenta: ${provider} (${model}).`);
        }

        return provider === 'gemini' ? gemini : openai;
      },
      inject: [ConfigService, OpenAiStatementExtractionClient, GeminiStatementExtractionClient],
    },
  ],
  exports: [StatementImportService, StatementMapperService],
})
export class StatementImportModule {}
