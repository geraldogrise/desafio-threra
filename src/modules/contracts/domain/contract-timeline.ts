import { IsoDate, IsoDates } from '../../../shared/domain/iso-date';
import { ContractStateResolver } from './contract-state.resolver';
import { ContractAggregate, ContractStatus } from './contract.types';
import { EffectiveLpuRange, PriceResolver } from './price-resolver';

export interface TimelinePeriod {
  from: IsoDate;
  to: IsoDate | null;
  status: ContractStatus;
}

export interface ContractTimeline {
  contractId: string;
  asOf: string;
  periods: TimelinePeriod[];
  lpu: Record<
    string,
    Array<{ unitPrice: string; from: IsoDate; to: IsoDate | null; aditivo: number; sourceRef: string }>
  >;
}

/**
 * Linha do tempo jurídica consolidada: períodos contíguos com o mesmo status,
 * derivados exclusivamente do ContractStateResolver (fonte única da regra).
 */
export function buildTimeline(contract: ContractAggregate, asOf: Date = new Date()): ContractTimeline {
  const events = ContractStateResolver.knownEvents(contract.events, asOf);
  const boundaries = new Set<IsoDate>([contract.base.originalStart, IsoDates.addDays(contract.base.originalEnd, 1)]);
  for (const e of events) {
    boundaries.add(e.effectiveFrom);
    if (e.effectiveTo) boundaries.add(IsoDates.addDays(e.effectiveTo, 1));
    if (e.type === 'ENCERRAMENTO_ANTECIPADO') boundaries.add(IsoDates.addDays(e.effectiveFrom, 1));
    if (e.newEndDate) boundaries.add(IsoDates.addDays(e.newEndDate, 1));
  }
  const points = [...boundaries].filter((d) => d >= contract.base.originalStart).sort();

  const periods: TimelinePeriod[] = [];
  for (let i = 0; i < points.length; i++) {
    const status = ContractStateResolver.resolve(contract, points[i], asOf).status;
    const last = periods[periods.length - 1];
    if (last && last.status === status) continue;
    if (last) last.to = IsoDates.addDays(points[i], -1);
    periods.push({ from: points[i], to: null, status });
  }

  const items = [...new Set(contract.lpu.map((l) => l.itemCode))].sort();
  const lpu: ContractTimeline['lpu'] = {};
  for (const item of items) {
    const known = contract.lpu.filter((l) => l.recordedAt.getTime() <= asOf.getTime());
    lpu[item] = PriceResolver.effectiveTimeline(known, item)
      .filter((r: EffectiveLpuRange) => r.effectiveTo === null || r.effectiveTo >= r.effectiveFrom)
      .map((r) => ({
        unitPrice: r.version.unitPrice,
        from: r.effectiveFrom,
        to: r.effectiveTo,
        aditivo: r.version.aditivoNumber,
        sourceRef: r.version.sourceRef,
      }));
  }
  return { contractId: contract.base.contractId, asOf: asOf.toISOString(), periods, lpu };
}
