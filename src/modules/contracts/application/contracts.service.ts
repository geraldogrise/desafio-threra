import { Injectable } from '@nestjs/common';
import { IsoDate } from '../../../shared/domain/iso-date';
import { NotFoundError } from '../../../shared/errors/domain-errors';
import { ContractStateResolver } from '../domain/contract-state.resolver';
import { buildTimeline } from '../domain/contract-timeline';
import { ContractAggregate } from '../domain/contract.types';
import { PriceResolver } from '../domain/price-resolver';
import { ContractsRepository } from '../infra/contracts.repository';

@Injectable()
export class ContractsService {
  constructor(private readonly repo: ContractsRepository) {}

  async get(contractId: string): Promise<ContractAggregate> {
    const c = await this.repo.loadAggregate(contractId);
    if (!c) throw new NotFoundError(`Contrato ${contractId} não encontrado`);
    return c;
  }

  list(filter: { category?: string; regional?: string; limit: number; offset: number }) {
    return this.repo.list(filter);
  }

  /** Estado vigente na data de competência + preços vigentes de cada item. */
  async stateAt(contractId: string, date: IsoDate, asOf?: Date) {
    const c = await this.get(contractId);
    const state = ContractStateResolver.resolve(c, date, asOf);
    const items = [...new Set(c.lpu.map((l) => l.itemCode))].sort();
    const prices = Object.fromEntries(
      items.map((item) => {
        const r = PriceResolver.resolve(c.lpu, item, date, asOf);
        return [
          item,
          r
            ? {
                unitPrice: r.version.unitPrice,
                sourceRef: r.version.sourceRef,
                aditivo: r.version.aditivoNumber,
                overridden: r.overridden.map((o) => o.sourceRef),
              }
            : null,
        ];
      }),
    );
    return { ...state, category: c.base.categoryCode, regional: c.base.regionalCode, prices };
  }

  async timeline(contractId: string, asOf?: Date) {
    const c = await this.get(contractId);
    const tl = buildTimeline(c, asOf);
    return {
      ...tl,
      base: c.base,
      events: c.events.map((e) => ({
        ...e,
        status: e.supersededAt ? 'SUBSTITUIDO' : 'VIGENTE',
      })),
    };
  }
}
