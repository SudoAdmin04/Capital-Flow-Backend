import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Importación de estados de cuenta:
 * - `statement_imports`: sesión parse -> preview -> commit (`drafts`/`checks` en jsonb).
 * - `merchant_rules`: reglas deterministas por comercio/concepto aplicadas antes de la IA.
 *
 * Idempotente (`IF NOT EXISTS`) para convivir con bases creadas con DB_SYNCHRONIZE=true.
 */
export class AddStatementImports1793700000000 implements MigrationInterface {
  name = 'AddStatementImports1793700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "statement_imports" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "userId" uuid NOT NULL,
        "accountId" uuid NOT NULL,
        "status" character varying(20) NOT NULL DEFAULT 'parsed',
        "header" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "extraction" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "drafts" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "checks" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "committedTransactionIds" jsonb,
        "committedAt" TIMESTAMP WITH TIME ZONE,
        "failureReason" text,
        CONSTRAINT "PK_statement_imports" PRIMARY KEY ("id"),
        CONSTRAINT "FK_statement_imports_user" FOREIGN KEY ("userId")
          REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_statement_imports_user_created" ON "statement_imports" ("userId", "createdAt")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_statement_imports_user_status" ON "statement_imports" ("userId", "status")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "merchant_rules" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "userId" uuid NOT NULL,
        "pattern" character varying(120) NOT NULL,
        "matchType" character varying(10) NOT NULL DEFAULT 'contains',
        "concept" character varying(160),
        "categoryId" uuid,
        "debtId" uuid,
        "direction" character varying(3),
        "priority" integer NOT NULL DEFAULT 0,
        "isActive" boolean NOT NULL DEFAULT true,
        CONSTRAINT "PK_merchant_rules" PRIMARY KEY ("id"),
        CONSTRAINT "FK_merchant_rules_user" FOREIGN KEY ("userId")
          REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
        CONSTRAINT "FK_merchant_rules_category" FOREIGN KEY ("categoryId")
          REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE NO ACTION,
        CONSTRAINT "FK_merchant_rules_debt" FOREIGN KEY ("debtId")
          REFERENCES "debts"("id") ON DELETE SET NULL ON UPDATE NO ACTION
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_merchant_rules_user_active" ON "merchant_rules" ("userId", "isActive")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "merchant_rules"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "statement_imports"`);
  }
}
