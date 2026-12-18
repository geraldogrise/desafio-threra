import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { loadDotEnv } from '../src/config/app-config';
import { AuditService } from '../src/modules/audit/application/audit.service';
import { ExtractionService } from '../src/modules/ai-extraction/application/extraction.service';
import { ReviewService } from '../src/modules/ai-extraction/application/review.service';
import { PgExtractionStore } from '../src/modules/ai-extraction/infra/pg-extraction.store';
import { ContractsService } from '../src/modules/contracts/application/contracts.service';
import { IngestionService } from '../src/modules/ingestion/ingestion.service';
import { LedgerService } from '../src/modules/ledger/ledger.service';
import { IsoDates } from '../src/shared/domain/iso-date';

/**
 * Roteiro ponta a ponta: ingestão -> auditoria -> extração IA -> revisão humana -> reauditoria.
 * Pré-requisitos: docker compose up -d && npm run db:seed-source && npm run db:migrate -- --reset
 */
async function main() {
  loadDotEnv();
  Logger.overrideLogger(['error', 'warn']);
  const app = await NestFactory.createApplicationContext(AppModule);
  const h = (t: string) => console.log(`\n${'='.repeat(78)}\n${t}\n${'='.repeat(78)}`);
  try {
    h('1. INGESTÃO das tabelas de origem');
    const report = await app.get(IngestionService).run();
    console.table(
      Object.fromEntries(
        ['contracts', 'lpu', 'measurements', 'invoices', 'documents'].map((k) => [k, report[k as 'lpu']]),
      ),
    );

    const audit = app.get(AuditService);
    h('2. AUDITORIA inicial (somente fatos estruturados; IA ainda não influencia nada)');
    console.table(
      (await audit.auditAll('demo')).map((r) => ({
        contrato: r.contractId,
        politica: r.policyKey,
        ...r.findings,
        disponivel: r.totals.available,
      })),
    );

    h('3. EXTRAÇÃO por IA (documentos novos -> propostas pendentes de revisão)');
    console.log(await app.get(ExtractionService).processPending(50));
    const store = app.get(PgExtractionStore);
    const pending = await store.listProposals({ status: 'PENDING_REVIEW' });
    console.table(
      pending.map((p) => ({
        id: p.proposal_id,
        contrato: p.contract_id,
        tipo: p.event_type,
        fonte: `${p.source_kind}:${p.source_ref}`,
        jaRegistrado: p.payload.alreadyRegistered,
        trecho: String(p.literal_excerpt).slice(0, 60),
      })),
    );

    h('4. REVISÃO HUMANA (aprova novos fatos; rejeita duplicados com motivo estruturado)');
    const review = app.get(ReviewService);
    const seen = new Set<string>();
    for (const p of pending) {
      const key = p.payload.naturalKey as string;
      if (p.payload.alreadyRegistered || seen.has(key)) {
        await review.reject({
          proposalId: p.proposal_id,
          reviewer: 'demo.auditor',
          reasonCode: 'DUPLICADO',
          comment: key,
        });
        console.log(`  rejeitada  #${p.proposal_id} (${p.event_type}) — duplicada`);
      } else {
        await review.approve({ proposalId: p.proposal_id, reviewer: 'demo.auditor' });
        seen.add(key);
        console.log(`  aprovada   #${p.proposal_id} (${p.event_type}) -> reauditoria disparada`);
      }
    }

    h('5. ACHADOS após aprovação (abertos)');
    const findings = await audit.listFindings({ status: 'OPEN', limit: 500, offset: 0 });
    console.table(
      findings.map((f) => ({
        contrato: f.contract_id,
        regra: f.rule_code,
        sev: f.severity,
        impacto: f.financial_impact,
        linha: String(f.subject_key).split(':')[0],
      })),
    );

    h('6. ESTADO VIGENTE na competência e SALDO');
    const contracts = app.get(ContractsService);
    for (const [id, date] of [
      ['CT-001', '2024-04-05'],
      ['CT-001', '2024-11-10'],
      ['CT-002', '2024-07-10'],
    ] as const) {
      const s = await contracts.stateAt(id, IsoDates.fromIso(date));
      console.log(
        `  ${id} em ${date}: ${s.status}; fim ${s.term.currentEnd}; corte ${s.term.cutoffDate ?? '-'}; preços ${JSON.stringify(Object.fromEntries(Object.entries(s.prices).map(([k, v]) => [k, v?.unitPrice])))}`,
      );
    }
    const ledger = app.get(LedgerService);
    for (const id of ['CT-001', 'CT-002', 'CT-003']) console.log(' ', await ledger.balance(id));

    h('7. USO DA IA (FinOps)');
    console.table(await store.usage());
  } finally {
    await app.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
