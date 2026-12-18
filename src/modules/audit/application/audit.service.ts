import { Inject, Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../../../infra/database/database.service';
import { NotFoundError } from '../../../shared/errors/domain-errors';
import { ContractsRepository } from '../../contracts/infra/contracts.repository';
import { LedgerService } from '../../ledger/ledger.service';
import type { ContractChangeListener } from '../../contracts/application/contract-change.listener';
import { AuditEngine, ContractAuditResult, RULESET_VERSION } from '../domain/audit-engine';
import { CategoryPolicyRegistry } from '../domain/categories/category-policy.registry';
import { AuditRepository } from '../infra/audit.repository';

export const AUDIT_ENGINE = Symbol('AUDIT_ENGINE');

export interface AuditRunSummary {
  contractId: string;
  runId: string;
  rulesetVersion: string;
  policyKey: string;
  findings: { total: number; critical: number; warning: number; info: number; resolved: number };
  ledger: { posted: number; alreadyPosted: number };
  totals: ContractAuditResult['totals'];
}

/**
 * Orquestra a auditoria de um contrato: carrega fatos, roda o motor puro, persiste
 * achados (idempotente) e lança os movimentos no razão de saldo.
 *
 * Concorrência: pg_advisory_xact_lock por contrato serializa auditorias do MESMO contrato
 * (chamadas paralelas não intercalam), enquanto contratos diferentes rodam em paralelo.
 */
@Injectable()
export class AuditService implements ContractChangeListener {
  private readonly logger = new Logger(AuditService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly contracts: ContractsRepository,
    private readonly repo: AuditRepository,
    private readonly ledger: LedgerService,
    private readonly registry: CategoryPolicyRegistry,
    @Inject(AUDIT_ENGINE) private readonly engine: AuditEngine,
  ) {}

  async auditContract(contractId: string, triggeredBy = 'api', asOf?: Date): Promise<AuditRunSummary> {
    return this.db.transaction(async (tx) => {
      await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`audit:${contractId}`]);
      const contract = await this.contracts.loadAggregate(contractId, tx);
      if (!contract) throw new NotFoundError(`Contrato ${contractId} não encontrado`);

      const lines = await this.repo.invoiceLines(tx, contractId);
      const boletins = [...new Set(lines.map((l) => l.boletimId).filter((b): b is string => !!b))];
      const measurements = await this.repo.measurements(tx, boletins);
      const policy = this.registry.resolve(await this.repo.categoryConfig(tx, contract.base.categoryCode));

      const result = this.engine.audit({ contract, invoiceLines: lines, measurements, policy, asOf });

      const runId = await this.repo.startRun(tx, contractId, RULESET_VERSION, triggeredBy);
      const { resolved } = await this.repo.saveFindings(tx, contractId, runId, result.findings);

      await this.ledger.syncCeiling(tx, contractId);
      let posted = 0;
      let alreadyPosted = 0;
      for (const line of lines) {
        const r = await this.ledger.post(tx, {
          contractId,
          entryType: line.movementType === 'FATURA' ? 'DEBITO_FATURA' : 'CREDITO_ESTORNO',
          ceilingDelta: '0',
          consumedDelta: line.signedTotal,
          idempotencyKey: `LINE:${line.lineKey}`,
          sourceRef: `tb_faturas_sap:${line.miroDoc}`,
        });
        if (r.applied) posted++;
        else alreadyPosted++;
      }

      const count = (s: string) => result.findings.filter((f) => f.severity === s).length;
      const summary: AuditRunSummary = {
        contractId,
        runId,
        rulesetVersion: RULESET_VERSION,
        policyKey: result.policyKey,
        findings: {
          total: result.findings.length,
          critical: count('CRITICAL'),
          warning: count('WARNING'),
          info: count('INFO'),
          resolved,
        },
        ledger: { posted, alreadyPosted },
        totals: result.totals,
      };
      await this.repo.finishRun(tx, runId, summary);
      return summary;
    });
  }

  async auditAll(triggeredBy = 'api', concurrency = 4): Promise<AuditRunSummary[]> {
    const ids = await this.contracts.listIds();
    const out: AuditRunSummary[] = [];
    let next = 0;
    const worker = async () => {
      while (next < ids.length) {
        const id = ids[next++];
        out.push(await this.auditContract(id, triggeredBy));
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, ids.length) }, worker));
    return out.sort((a, b) => a.contractId.localeCompare(b.contractId));
  }

  /** Simulação sem persistência (ex.: "como fica se este aditivo for aprovado?"). */
  async preview(contractId: string, asOf?: Date): Promise<ContractAuditResult> {
    const contract = await this.contracts.loadAggregate(contractId);
    if (!contract) throw new NotFoundError(`Contrato ${contractId} não encontrado`);
    const lines = await this.repo.invoiceLines(this.db.pool, contractId);
    const measurements = await this.repo.measurements(this.db.pool, [
      ...new Set(lines.map((l) => l.boletimId).filter((b): b is string => !!b)),
    ]);
    const policy = this.registry.resolve(await this.repo.categoryConfig(this.db.pool, contract.base.categoryCode));
    return this.engine.audit({ contract, invoiceLines: lines, measurements, policy, asOf });
  }

  listFindings(filter: Parameters<AuditRepository['listFindings']>[0]) {
    return this.repo.listFindings(filter);
  }

  async onContractFactsChanged(contractId: string, reason: string): Promise<void> {
    this.logger.log(`Fatos do contrato ${contractId} alterados (${reason}); reauditando`);
    await this.auditContract(contractId, `reaudit: ${reason}`);
  }
}
