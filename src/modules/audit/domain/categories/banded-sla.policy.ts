import Decimal from 'decimal.js';
import { z } from 'zod';
import { Dec } from '../../../../shared/domain/money';
import { AuditRule } from '../audit.types';
import { CategoryPolicy, PolicyParams } from './category-policy';

const bandedParams = z.object({
  slaTarget: z.number().min(0).max(100).default(98),
  bands: z
    .array(z.object({ minPct: z.number().min(0).max(100), deflator: z.number().min(0).max(1) }))
    .min(1),
  priceTolerance: z.number().min(0).default(0.01),
});

/**
 * Família SLA_FAIXAS: deflator em degraus (ex.: limpeza/facilities).
 * A primeira faixa (em ordem decrescente de minPct) satisfeita define o deflator.
 */
export class BandedSlaPolicy implements CategoryPolicy {
  readonly key = 'SLA_FAIXAS';
  readonly paramsSchema = bandedParams as unknown as z.ZodType<PolicyParams>;

  slaDeflator(slaPct: Decimal, raw: PolicyParams): Decimal {
    const p = bandedParams.parse(raw);
    const band = [...p.bands].sort((a, b) => b.minPct - a.minPct).find((b) => slaPct.gte(b.minPct));
    return Dec.of(band?.deflator ?? p.bands[p.bands.length - 1].deflator);
  }

  priceTolerance(raw: PolicyParams): Decimal {
    return Dec.of(bandedParams.parse(raw).priceTolerance);
  }

  extraRules(): AuditRule[] {
    return [];
  }
}
