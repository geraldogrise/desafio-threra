import Decimal from 'decimal.js';
import { z } from 'zod';
import { Dec } from '../../../../shared/domain/money';
import { AuditRule } from '../audit.types';
import { CategoryPolicy, PolicyParams } from './category-policy';

export const linearSlaParams = z.object({
  slaTarget: z.number().min(0).max(100).default(98),
  deflatorPerPoint: z.number().min(0).max(1).default(0.01),
  maxDeflator: z.number().min(0).max(1).default(0.1),
  priceTolerance: z.number().min(0).default(0.01),
});

/**
 * Política PADRÃO: meta de SLA 98%; cada ponto percentual abaixo da meta deflaciona
 * `deflatorPerPoint` do valor, limitado a `maxDeflator`.
 */
export class LinearSlaPolicy implements CategoryPolicy {
  readonly key: string = 'PADRAO';
  readonly paramsSchema = linearSlaParams as unknown as z.ZodType<PolicyParams>;

  slaDeflator(slaPct: Decimal, raw: PolicyParams): Decimal {
    const p = linearSlaParams.parse(raw);
    const shortfall = Dec.max(0, Dec.of(p.slaTarget).minus(slaPct));
    return Dec.min(shortfall.times(p.deflatorPerPoint), p.maxDeflator);
  }

  priceTolerance(raw: PolicyParams): Decimal {
    return Dec.of(linearSlaParams.parse(raw).priceTolerance);
  }

  extraRules(): AuditRule[] {
    return [];
  }
}
