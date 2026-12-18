import { IsoDate } from '../../../shared/domain/iso-date';

export type ContractEventType = 'ADITIVO_VALOR' | 'PRORROGACAO' | 'SUSPENSAO' | 'ENCERRAMENTO_ANTECIPADO';
export type FactSourceKind = 'SOURCE_COLUMN' | 'APPROVED_EXTRACTION';

/** Dados estáveis do contrato (vindos da tb_contratos_mestre, já normalizados). */
export interface ContractBase {
  contractId: string;
  categoryCode: string;
  regionalCode: string;
  originalStart: IsoDate;
  originalEnd: IsoDate;
  initialCeiling: string;
}

/**
 * Fato jurídico bitemporal.
 *  - effectiveFrom/effectiveTo: quando o fato vale no mundo real (tempo de vigência);
 *  - recordedAt/supersededAt: quando o sistema passou a conhecê-lo (tempo de registro).
 */
export interface ContractEvent {
  eventId: string;
  contractId: string;
  type: ContractEventType;
  effectiveFrom: IsoDate;
  effectiveTo: IsoDate | null;
  amount: string | null;
  newEndDate: IsoDate | null;
  aditivoNumber: number | null;
  sourceKind: FactSourceKind;
  sourceRef: string;
  literalClause: string | null;
  recordedAt: Date;
  supersededAt: Date | null;
}

export interface LpuVersion {
  lpuPriceId: string;
  contractId: string;
  itemCode: string;
  unitPrice: string;
  validFrom: IsoDate;
  validToDeclared: IsoDate | null;
  aditivoNumber: number;
  sourceRef: string;
  recordedAt: Date;
}

export interface ContractAggregate {
  base: ContractBase;
  events: ContractEvent[];
  lpu: LpuVersion[];
}

export type ContractStatus = 'NAO_INICIADO' | 'ATIVO' | 'SUSPENSO' | 'ENCERRADO' | 'EXPIRADO';

export interface ContractState {
  contractId: string;
  date: IsoDate;
  asOf: string;
  status: ContractStatus;
  term: {
    start: IsoDate;
    originalEnd: IsoDate;
    currentEnd: IsoDate;
    cutoffDate: IsoDate | null;
    effectiveEnd: IsoDate;
    extendedBy: string | null;
  };
  ceiling: {
    initial: string;
    additions: Array<{ eventId: string; aditivoNumber: number | null; amount: string; effectiveFrom: IsoDate }>;
    atDate: string;
    total: string;
  };
  activeSuspension: { eventId: string; from: IsoDate; to: IsoDate | null; literalClause: string | null } | null;
  appliedEventIds: string[];
}
