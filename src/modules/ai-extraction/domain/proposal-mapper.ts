import { IsoDate, IsoDates } from '../../../shared/domain/iso-date';
import { ContractEventType } from '../../contracts/domain/contract.types';
import { NaturalKeys } from '../../contracts/domain/natural-keys';
import { ExtractedEvent } from './extraction.schema';

export interface NewContractEvent {
  contractId: string;
  type: ContractEventType;
  effectiveFrom: IsoDate;
  effectiveTo: IsoDate | null;
  amount: string | null;
  newEndDate: IsoDate | null;
  aditivoNumber: number | null;
  naturalKey: string;
  literalClause: string | null;
}

export interface NewLpuPrice {
  contractId: string;
  itemCode: string;
  unitPrice: string;
  validFrom: IsoDate;
  validToDeclared: IsoDate | null;
  aditivoNumber: number;
  naturalKey: string;
}

export type ApprovedFact = { kind: 'EVENT'; event: NewContractEvent } | { kind: 'LPU'; lpu: NewLpuPrice };

/** Converte um evento revisado em fato do domínio. Função pura. */
export function toFact(contractId: string, e: ExtractedEvent, documentDate: IsoDate): ApprovedFact {
  const ev = (o: Omit<NewContractEvent, 'contractId' | 'literalClause'>): ApprovedFact => ({
    kind: 'EVENT',
    event: { contractId, literalClause: e.trecho_literal, ...o },
  });
  switch (e.tipo) {
    case 'SUSPENSAO':
      return ev({
        type: 'SUSPENSAO',
        effectiveFrom: IsoDates.fromIso(e.data_inicio),
        effectiveTo: e.data_fim ? IsoDates.fromIso(e.data_fim) : null,
        amount: null,
        newEndDate: null,
        aditivoNumber: null,
        naturalKey: NaturalKeys.suspensao(contractId, e.data_inicio, e.data_fim),
      });
    case 'ENCERRAMENTO_ANTECIPADO':
      return ev({
        type: 'ENCERRAMENTO_ANTECIPADO',
        effectiveFrom: IsoDates.fromIso(e.data_corte),
        effectiveTo: null,
        amount: null,
        newEndDate: null,
        aditivoNumber: null,
        naturalKey: NaturalKeys.encerramento(contractId, e.data_corte),
      });
    case 'PRORROGACAO':
      return ev({
        type: 'PRORROGACAO',
        effectiveFrom: documentDate,
        effectiveTo: null,
        amount: null,
        newEndDate: IsoDates.fromIso(e.nova_data_fim),
        aditivoNumber: null,
        naturalKey: NaturalKeys.prorrogacao(contractId, e.nova_data_fim),
      });
    case 'ADITIVO_VALOR':
      return ev({
        type: 'ADITIVO_VALOR',
        effectiveFrom: e.data_vigencia ? IsoDates.fromIso(e.data_vigencia) : documentDate,
        effectiveTo: null,
        amount: e.valor,
        newEndDate: null,
        aditivoNumber: e.numero_aditivo,
        naturalKey: NaturalKeys.aditivo(contractId, e.numero_aditivo),
      });
    case 'REAJUSTE_LPU':
      return {
        kind: 'LPU',
        lpu: {
          contractId,
          itemCode: e.cd_item_servico,
          unitPrice: e.vl_unitario,
          validFrom: IsoDates.fromIso(e.data_inicio_vigencia),
          validToDeclared: null,
          aditivoNumber: e.numero_aditivo ?? 0,
          naturalKey: NaturalKeys.lpu(contractId, e.cd_item_servico, e.data_inicio_vigencia, e.vl_unitario),
        },
      };
  }
}

export function naturalKeyOf(contractId: string, e: ExtractedEvent): string {
  const f = toFact(contractId, e, IsoDates.fromIso('2000-01-01'));
  return f.kind === 'EVENT' ? f.event.naturalKey : f.lpu.naturalKey;
}
