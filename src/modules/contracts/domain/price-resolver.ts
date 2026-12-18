import { IsoDate, IsoDates } from '../../../shared/domain/iso-date';
import { LpuVersion } from './contract.types';

export interface ResolvedPrice {
  version: LpuVersion;
  /** Outras versões cujo intervalo declarado também cobria a data, mas foram sobrepostas. */
  overridden: LpuVersion[];
}

export interface EffectiveLpuRange {
  version: LpuVersion;
  effectiveFrom: IsoDate;
  effectiveTo: IsoDate | null;
}

function compareIds(a: string, b: string): number {
  const x = BigInt(a);
  const y = BigInt(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Ordem de precedência (crescente): início de vigência, depois nº do aditivo, depois id. */
function precedence(a: LpuVersion, b: LpuVersion): number {
  return (
    IsoDates.compare(a.validFrom, b.validFrom) ||
    a.aditivoNumber - b.aditivoNumber ||
    compareIds(a.lpuPriceId, b.lpuPriceId)
  );
}

/**
 * Resolução temporal determinística do preço unitário (LPU).
 *
 * Problema da origem: ao incluir um reajuste, a versão anterior pode manter
 * `dt_fim_vigencia = NULL`, gerando intervalos sobrepostos. Regra adotada:
 * dentre as versões cujo intervalo declarado cobre a data de COMPETÊNCIA, prevalece
 * a de início de vigência mais recente (desempate: nº do aditivo, depois id).
 * Isso também cobre reajustes retroativos: um aditivo registrado depois, com
 * início no passado, passa a prevalecer para competências já faturadas.
 *
 * `asOf` permite responder "qual preço o sistema conhecia naquele instante".
 */
export class PriceResolver {
  static resolve(versions: LpuVersion[], itemCode: string, competence: IsoDate, asOf?: Date): ResolvedPrice | null {
    const candidates = versions
      .filter((v) => v.itemCode === itemCode)
      .filter((v) => !asOf || v.recordedAt.getTime() <= asOf.getTime())
      .filter((v) => IsoDates.within(competence, v.validFrom, v.validToDeclared))
      .sort(precedence);

    if (candidates.length === 0) return null;
    const version = candidates[candidates.length - 1];
    return { version, overridden: candidates.slice(0, -1).reverse() };
  }

  /** Linha do tempo efetiva (sem sobreposições) de um item — útil para relatórios e para a timeline. */
  static effectiveTimeline(versions: LpuVersion[], itemCode: string): EffectiveLpuRange[] {
    const sorted = versions.filter((v) => v.itemCode === itemCode).sort(precedence);
    return sorted.map((version, i) => {
      const next = sorted.slice(i + 1).find((n) => n.validFrom > version.validFrom);
      const cutByNext = next ? IsoDates.addDays(next.validFrom, -1) : null;
      let effectiveTo: IsoDate | null = version.validToDeclared;
      if (cutByNext) effectiveTo = effectiveTo ? IsoDates.min(effectiveTo, cutByNext) : cutByNext;
      // Mesma data de início: a versão de menor precedência fica totalmente sobreposta.
      const fullyOverridden = sorted.slice(i + 1).some((n) => n.validFrom === version.validFrom);
      return {
        version,
        effectiveFrom: version.validFrom,
        effectiveTo: fullyOverridden ? IsoDates.addDays(version.validFrom, -1) : effectiveTo,
      };
    });
  }
}
