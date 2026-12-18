import Decimal from 'decimal.js';
import { z } from 'zod';
import { AuditRule } from '../audit.types';

export type PolicyParams = Record<string, unknown>;

/**
 * Ponto de extensão por categoria de contrato (Strategy).
 *
 * O núcleo (regras gerais) nunca conhece categorias. Cada categoria é mapeada, por
 * configuração (tabela category_policies), para uma "família" de política + parâmetros.
 * Centenas de categorias => poucas famílias parametrizadas; uma nova família é uma nova
 * classe registrada no módulo, sem tocar no motor.
 */
export interface CategoryPolicy {
  readonly key: string;
  readonly paramsSchema: z.ZodType<PolicyParams>;
  /** Fração (0..1) a deflacionar do valor devido em função do SLA atingido. */
  slaDeflator(slaPct: Decimal, params: PolicyParams): Decimal;
  /** Tolerância absoluta, por unidade, na comparação de preço cobrado x LPU. */
  priceTolerance(params: PolicyParams): Decimal;
  /** Regras adicionais exclusivas da categoria. */
  extraRules(): AuditRule[];
}

export const CATEGORY_POLICIES = Symbol('CATEGORY_POLICIES');
