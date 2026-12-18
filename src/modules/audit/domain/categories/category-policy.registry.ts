import { ValidationError } from '../../../../shared/errors/domain-errors';
import { CategoryPolicy, PolicyParams } from './category-policy';

export interface CategoryPolicyConfig {
  categoryCode: string;
  policyKey: string;
  params: PolicyParams;
}

export interface ResolvedCategoryPolicy {
  policy: CategoryPolicy;
  params: PolicyParams;
  configured: boolean;
}

export const DEFAULT_POLICY_KEY = 'PADRAO';

/** Resolve categoria -> (política, parâmetros validados). Categoria sem configuração usa PADRAO. */
export class CategoryPolicyRegistry {
  private readonly byKey: Map<string, CategoryPolicy>;

  constructor(policies: CategoryPolicy[]) {
    this.byKey = new Map();
    for (const p of policies) {
      if (this.byKey.has(p.key)) throw new Error(`Política duplicada: ${p.key}`);
      this.byKey.set(p.key, p);
    }
    if (!this.byKey.has(DEFAULT_POLICY_KEY)) throw new Error(`Política ${DEFAULT_POLICY_KEY} é obrigatória`);
  }

  keys(): string[] {
    return [...this.byKey.keys()];
  }

  resolve(config: CategoryPolicyConfig | null | undefined): ResolvedCategoryPolicy {
    if (!config) {
      const policy = this.byKey.get(DEFAULT_POLICY_KEY)!;
      return { policy, params: policy.paramsSchema.parse({}), configured: false };
    }
    const policy = this.byKey.get(config.policyKey);
    if (!policy) {
      throw new ValidationError(
        `Categoria ${config.categoryCode} aponta para política inexistente: ${config.policyKey}`,
      );
    }
    const parsed = policy.paramsSchema.safeParse(config.params ?? {});
    if (!parsed.success) {
      throw new ValidationError(`Parâmetros inválidos para a categoria ${config.categoryCode}`, parsed.error.issues);
    }
    return { policy, params: parsed.data, configured: true };
  }
}
