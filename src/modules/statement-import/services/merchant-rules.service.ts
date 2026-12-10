import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { MerchantRuleCatalogItem } from '../dto/statement-mapping.dto';
import { MerchantRule } from '../merchant-rule.entity';

/** Reglas deterministas por comercio/concepto que se aplican antes que la IA. */
@Injectable()
export class MerchantRulesService {
  constructor(
    @InjectRepository(MerchantRule) private readonly repo: Repository<MerchantRule>,
  ) {}

  async findActive(userId: string): Promise<MerchantRuleCatalogItem[]> {
    const rules = await this.repo.find({
      where: { userId, isActive: true },
      order: { priority: 'DESC', createdAt: 'ASC' },
    });
    return rules.map((rule) => ({
      id: rule.id,
      pattern: rule.pattern,
      matchType: rule.matchType,
      concept: rule.concept,
      categoryId: rule.categoryId,
      debtId: rule.debtId,
      direction: rule.direction,
      priority: rule.priority,
      isActive: rule.isActive,
    }));
  }
}
