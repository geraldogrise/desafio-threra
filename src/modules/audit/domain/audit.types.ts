import Decimal from 'decimal.js';
import { IsoDate } from '../../../shared/domain/iso-date';
import { ContractAggregate, ContractState } from '../../contracts/domain/contract.types';
import { ResolvedPrice } from '../../contracts/domain/price-resolver';
import type { CategoryPolicy, PolicyParams } from './categories/category-policy';

export type Severity = 'INFO' | 'WARNING' | 'CRITICAL';
export type MovementType = 'FATURA' | 'ESTORNO';

export interface Measurement {
  boletimId: string;
  contractId: string;
  itemCode: string;
  serviceDate: IsoDate;
  approvalDate: IsoDate | null;
  quantity: string;
  slaPct: string;
}

export interface InvoiceLine {
  lineKey: string;
  miroDoc: string;
  contractId: string;
  boletimId: string | null;
  movementType: MovementType;
  issueDate: IsoDate;
  quantity: string;
  unitPrice: string;
  totalAbs: string;
  /** Valor com sinal: ESTORNO chega positivo da origem e é normalizado como negativo. */
  signedTotal: string;
  signedQuantity: string;
  ordinal: number;
}

export interface Finding {
  subjectType: 'INVOICE_LINE' | 'MEASUREMENT' | 'CONTRACT';
  subjectKey: string;
  ruleCode: string;
  severity: Severity;
  message: string;
  /** Memória de cálculo determinística, exibível ao auditor. */
  calculation: Record<string, unknown>;
  /** Impacto financeiro estimado (positivo = valor a recuperar/glosar; negativo = devido ao fornecedor). */
  financialImpact: string | null;
}

export interface RunningPosition {
  quantity: Decimal;
  amount: Decimal;
}

export interface LineAuditContext {
  line: InvoiceLine;
  contract: ContractAggregate;
  /** Boletim referenciado (pode ser de outro contrato — regra específica trata). */
  measurement: Measurement | null;
  /** Estado do contrato na data de COMPETÊNCIA (execução do serviço); nulo se não há boletim válido. */
  state: ContractState | null;
  price: ResolvedPrice | null;
  /** Posição líquida já faturada para o mesmo boletim ANTES desta linha. */
  priorBoletimPosition: RunningPosition;
  /** Consumo líquido do contrato APÓS esta linha (replay determinístico por data de emissão). */
  consumedAfter: Decimal;
  ceilingAtIssue: Decimal;
  policy: CategoryPolicy;
  params: PolicyParams;
  asOf: Date;
}

export type RuleRequirement = 'measurement' | 'price' | 'fatura';

export interface AuditRule {
  readonly code: string;
  /** Pré-condições: o motor só executa a regra se todas forem satisfeitas. */
  readonly requires: readonly RuleRequirement[];
  evaluate(ctx: LineAuditContext): Finding[];
}
