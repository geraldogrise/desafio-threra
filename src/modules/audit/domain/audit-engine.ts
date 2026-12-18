import Decimal from 'decimal.js';
import { Dec } from '../../../shared/domain/money';
import { IsoDate, IsoDates } from '../../../shared/domain/iso-date';
import { ContractStateResolver } from '../../contracts/domain/contract-state.resolver';
import { ContractAggregate } from '../../contracts/domain/contract.types';
import { PriceResolver } from '../../contracts/domain/price-resolver';
import { AuditRule, Finding, InvoiceLine, LineAuditContext, Measurement, RunningPosition } from './audit.types';
import { ResolvedCategoryPolicy } from './categories/category-policy.registry';
import { CORE_RULES } from './rules/core.rules';

export const RULESET_VERSION = '1.0.0';

export interface ContractAuditInput {
  contract: ContractAggregate;
  invoiceLines: InvoiceLine[];
  /** Boletins referenciados pelas linhas (podem pertencer a outro contrato). */
  measurements: ReadonlyMap<string, Measurement>;
  policy: ResolvedCategoryPolicy;
  /** Instante de conhecimento (bitemporal). Padrão: agora. */
  asOf?: Date;
}

export interface LineAuditResult {
  lineKey: string;
  competence: IsoDate | null;
  contractStatus: string | null;
  lpuRef: string | null;
  consumedAfter: string;
  findings: Finding[];
}

export interface ContractAuditResult {
  contractId: string;
  rulesetVersion: string;
  asOf: string;
  policyKey: string;
  findings: Finding[];
  lines: LineAuditResult[];
  totals: { invoiced: string; reversed: string; netConsumed: string; ceilingTotal: string; available: string };
}

/** Ordem canônica de processamento: garante resultado idêntico independentemente da ordem de chegada. */
export function canonicalLineOrder(a: InvoiceLine, b: InvoiceLine): number {
  return (
    IsoDates.compare(a.issueDate, b.issueDate) ||
    a.miroDoc.localeCompare(b.miroDoc) ||
    a.ordinal - b.ordinal ||
    a.lineKey.localeCompare(b.lineKey)
  );
}

/**
 * Motor de auditoria PURO e determinístico: mesma entrada => mesma saída.
 * Sem I/O, sem relógio implícito (asOf explícito), sem IA. Toda decisão vem
 * acompanhada de memória de cálculo.
 */
export class AuditEngine {
  constructor(private readonly coreRules: readonly AuditRule[] = CORE_RULES) {}

  audit(input: ContractAuditInput): ContractAuditResult {
    const asOf = input.asOf ?? new Date();
    const { contract } = input;
    const contractId = contract.base.contractId;
    const rules = [...this.coreRules, ...input.policy.policy.extraRules()];
    const lines = [...input.invoiceLines].sort(canonicalLineOrder);

    const positions = new Map<string, RunningPosition>();
    let consumed: Decimal = Dec.zero();
    let invoiced: Decimal = Dec.zero();
    let reversed: Decimal = Dec.zero();
    const results: LineAuditResult[] = [];

    for (const line of lines) {
      const measurement = line.boletimId ? (input.measurements.get(line.boletimId) ?? null) : null;
      const ownMeasurement = measurement && measurement.contractId === contractId ? measurement : null;
      const state = ownMeasurement ? ContractStateResolver.resolve(contract, ownMeasurement.serviceDate, asOf) : null;
      const price = ownMeasurement
        ? PriceResolver.resolve(contract.lpu, ownMeasurement.itemCode, ownMeasurement.serviceDate, asOf)
        : null;
      const prior = line.boletimId
        ? (positions.get(line.boletimId) ?? { quantity: Dec.zero(), amount: Dec.zero() })
        : { quantity: Dec.zero(), amount: Dec.zero() };

      consumed = consumed.plus(line.signedTotal);
      if (line.movementType === 'FATURA') invoiced = invoiced.plus(line.totalAbs);
      else reversed = reversed.plus(line.totalAbs);

      const ceilingAtIssue = Dec.of(ContractStateResolver.resolve(contract, line.issueDate, asOf).ceiling.atDate);

      const ctx: LineAuditContext = {
        line,
        contract,
        measurement,
        state,
        price,
        priorBoletimPosition: prior,
        consumedAfter: consumed,
        ceilingAtIssue,
        policy: input.policy.policy,
        params: input.policy.params,
        asOf,
      };

      const findings = rules
        .filter((rule) =>
          rule.requires.every((req) =>
            req === 'measurement'
              ? ownMeasurement !== null
              : req === 'price'
                ? price !== null
                : line.movementType === 'FATURA',
          ),
        )
        .flatMap((rule) => rule.evaluate(ctx));

      if (line.boletimId) {
        positions.set(line.boletimId, {
          quantity: prior.quantity.plus(line.signedQuantity),
          amount: prior.amount.plus(line.signedTotal),
        });
      }

      results.push({
        lineKey: line.lineKey,
        competence: ownMeasurement?.serviceDate ?? null,
        contractStatus: state?.status ?? null,
        lpuRef: price?.version.sourceRef ?? null,
        consumedAfter: Dec.toMoneyString(consumed),
        findings,
      });
    }

    const ceilingTotal = Dec.of(
      ContractStateResolver.resolve(contract, contract.base.originalStart, asOf).ceiling.total,
    );
    return {
      contractId,
      rulesetVersion: RULESET_VERSION,
      asOf: asOf.toISOString(),
      policyKey: input.policy.policy.key,
      findings: results.flatMap((r) => r.findings),
      lines: results,
      totals: {
        invoiced: Dec.toMoneyString(invoiced),
        reversed: Dec.toMoneyString(reversed),
        netConsumed: Dec.toMoneyString(consumed),
        ceilingTotal: Dec.toMoneyString(ceilingTotal),
        available: Dec.toMoneyString(ceilingTotal.minus(consumed)),
      },
    };
  }
}
