import { IsoDate, IsoDates } from '../../src/shared/domain/iso-date';
import { Dec } from '../../src/shared/domain/money';
import {
  ContractAggregate,
  ContractEvent,
  ContractEventType,
  LpuVersion,
} from '../../src/modules/contracts/domain/contract.types';
import { InvoiceLine, Measurement } from '../../src/modules/audit/domain/audit.types';

export const d = (s: string): IsoDate => IsoDates.fromIso(s);
export const T0 = new Date('2024-01-01T00:00:00Z');

let seq = 0;
const nextId = () => String(++seq);

export function contract(
  overrides: Partial<ContractAggregate['base']> = {},
  events: ContractEvent[] = [],
  lpu: LpuVersion[] = [],
): ContractAggregate {
  return {
    base: {
      contractId: 'CT-T',
      categoryCode: 'LIMPEZA',
      regionalCode: 'SUL',
      originalStart: d('2024-01-01'),
      originalEnd: d('2024-12-31'),
      initialCeiling: '100000.00',
      ...overrides,
    },
    events,
    lpu,
  };
}

export function event(type: ContractEventType, o: Partial<ContractEvent> = {}): ContractEvent {
  return {
    eventId: nextId(),
    contractId: 'CT-T',
    type,
    effectiveFrom: d('2024-01-01'),
    effectiveTo: null,
    amount: null,
    newEndDate: null,
    aditivoNumber: null,
    sourceKind: 'SOURCE_COLUMN',
    sourceRef: `test:${type}`,
    literalClause: null,
    recordedAt: T0,
    supersededAt: null,
    ...o,
  };
}

export function lpu(
  itemCode: string,
  unitPrice: string,
  validFrom: string,
  validTo: string | null,
  aditivo = 0,
  o: Partial<LpuVersion> = {},
): LpuVersion {
  const id = nextId();
  return {
    lpuPriceId: id,
    contractId: 'CT-T',
    itemCode,
    unitPrice,
    validFrom: d(validFrom),
    validToDeclared: validTo ? d(validTo) : null,
    aditivoNumber: aditivo,
    sourceRef: `LPU:${id}`,
    recordedAt: T0,
    ...o,
  };
}

export function measurement(
  boletimId: string,
  serviceDate: string,
  quantity: string,
  slaPct = '99',
  o: Partial<Measurement> = {},
): Measurement {
  return {
    boletimId,
    contractId: 'CT-T',
    itemCode: 'IT-1',
    serviceDate: d(serviceDate),
    approvalDate: null,
    quantity,
    slaPct,
    ...o,
  };
}

let ord = 0;
export function invoice(
  miroDoc: string,
  boletimId: string | null,
  type: 'FATURA' | 'ESTORNO',
  issueDate: string,
  quantity: string,
  unitPrice: string,
  totalAbs?: string,
  o: Partial<InvoiceLine> = {},
): InvoiceLine {
  const total = totalAbs ?? Dec.toMoneyString(Dec.of(quantity).times(unitPrice));
  const sign = type === 'ESTORNO' ? -1 : 1;
  ord += 1;
  return {
    lineKey: `${miroDoc}#${ord}`,
    miroDoc,
    contractId: 'CT-T',
    boletimId,
    movementType: type,
    issueDate: d(issueDate),
    quantity,
    unitPrice,
    totalAbs: total,
    signedTotal: Dec.toMoneyString(Dec.of(total).times(sign)),
    signedQuantity: Dec.of(quantity).times(sign).toString(),
    ordinal: ord,
    ...o,
  };
}
