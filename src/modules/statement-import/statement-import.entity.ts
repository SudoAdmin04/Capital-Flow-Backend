import { Column, Entity, Index } from 'typeorm';
import { OwnedEntity } from '../../common/owned.entity';
import { StatementExtraction } from './dto/statement-extraction.dto';
import {
  MappingChecks,
  StatementImportStatus,
  StatementTransactionDraft,
} from './dto/statement-mapping.dto';

/**
 * Sesión de importación: guarda la extracción del modelo y los borradores
 * mapeados entre `parse` y `commit`. El commit se ejecuta en una transacción
 * TypeORM y marca este registro como `committed`.
 */
@Entity('statement_imports')
@Index(['userId', 'createdAt'])
@Index(['userId', 'status'])
export class StatementImport extends OwnedEntity {
  /** Cuenta propia a la que pertenece el estado de cuenta. */
  @Column({ type: 'uuid' })
  accountId: string;

  @Column({ type: 'varchar', length: 20, default: 'parsed' })
  status: StatementImportStatus;

  @Column({ type: 'jsonb' })
  header: StatementExtraction['header'];

  @Column({ type: 'jsonb' })
  extraction: StatementExtraction;

  @Column({ type: 'jsonb' })
  drafts: StatementTransactionDraft[];

  @Column({ type: 'jsonb' })
  checks: MappingChecks;

  @Column({ type: 'jsonb', nullable: true })
  committedTransactionIds: string[] | null;

  @Column({ type: 'timestamptz', nullable: true })
  committedAt: Date | null;

  @Column({ type: 'text', nullable: true })
  failureReason: string | null;
}
