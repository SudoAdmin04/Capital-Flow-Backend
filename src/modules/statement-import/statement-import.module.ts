import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Account } from '../accounts/account.entity';
import { Category } from '../categories/category.entity';
import { Debt } from '../debts/debt.entity';
import { Transaction } from '../transactions/transaction.entity';
import { MerchantRule } from './merchant-rule.entity';
import { StatementImport } from './statement-import.entity';
import { StatementImportController } from './statement-import.controller';
import { MerchantRulesService } from './services/merchant-rules.service';
import {
  OpenAiStatementExtractionClient,
  STATEMENT_EXTRACTION_CLIENT,
} from './services/statement-extractor.client';
import { StatementExtractorService } from './services/statement-extractor.service';
import { StatementImportService } from './services/statement-import.service';
import { StatementMapperService } from './services/statement-mapper.service';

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
    // Sustituye este provider por otro adaptador para usar un proveedor distinto.
    { provide: STATEMENT_EXTRACTION_CLIENT, useClass: OpenAiStatementExtractionClient },
  ],
  exports: [StatementImportService, StatementMapperService],
})
export class StatementImportModule {}
