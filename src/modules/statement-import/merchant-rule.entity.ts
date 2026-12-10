import { Column, Entity, Index } from 'typeorm';
import { OwnedEntity } from '../../common/owned.entity';
import { StatementDirection } from './dto/statement-extraction.dto';

/**
 * Regla determinista de comercio/concepto. Se aplica antes que la sugerencia
 * del modelo: puede fijar `concept`, `categoryId`, `debtId` y `direction`.
 *
 * Se administra por SQL/seed por ahora; el endpoint de parse también acepta
 * reglas ad-hoc para una importación puntual.
 */
@Entity('merchant_rules')
@Index(['userId', 'isActive'])
export class MerchantRule extends OwnedEntity {
  /** Patrón a buscar (substring o regex según `matchType`). */
  @Column({ type: 'varchar', length: 120 })
  pattern: string;

  @Column({ type: 'varchar', length: 10, default: 'contains' })
  matchType: 'contains' | 'regex';

  @Column({ type: 'varchar', length: 160, nullable: true })
  concept: string | null;

  @Column({ type: 'uuid', nullable: true })
  categoryId: string | null;

  @Column({ type: 'uuid', nullable: true })
  debtId: string | null;

  /** Limita la regla a entradas o salidas. */
  @Column({ type: 'varchar', length: 3, nullable: true })
  direction: StatementDirection | null;

  /** Mayor prioridad se evalúa primero. */
  @Column({ type: 'int', default: 0 })
  priority: number;

  @Column({ type: 'boolean', default: true })
  isActive: boolean;
}
