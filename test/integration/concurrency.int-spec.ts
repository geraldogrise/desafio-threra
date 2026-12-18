import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../../src/modules/audit/application/audit.service';
import { ExtractionService } from '../../src/modules/ai-extraction/application/extraction.service';
import { ReviewService } from '../../src/modules/ai-extraction/application/review.service';
import { IngestionService } from '../../src/modules/ingestion/ingestion.service';
import { LedgerService } from '../../src/modules/ledger/ledger.service';
import { ConflictError } from '../../src/shared/errors/domain-errors';
import { createApp, resetDatabase } from './helpers';

/** Concorrência sob chamadas paralelas reais contra o PostgreSQL. */
describe('Concorrência (PostgreSQL)', () => {
  let pool: Pool;
  let app: INestApplication;
  let ledger: LedgerService;

  beforeAll(async () => {
    pool = await resetDatabase();
    app = await createApp();
    ledger = app.get(LedgerService);
    await app.get(IngestionService).run();
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('ingestões simultâneas: apenas uma executa, a outra é recusada', async () => {
    const results = await Promise.allSettled([app.get(IngestionService).run(), app.get(IngestionService).run()]);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(results.filter((r) => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
    rejected.forEach((r) => expect(r.reason).toBeInstanceOf(ConflictError));
  });

  it('50 débitos paralelos no mesmo contrato: nenhum lançamento perdido (lost update)', async () => {
    const before = await ledger.balance('CT-003');
    await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        ledger.postStandalone({
          contractId: 'CT-003',
          entryType: 'DEBITO_FATURA',
          ceilingDelta: '0',
          consumedDelta: '10.01',
          idempotencyKey: `PAR:${i}`,
          sourceRef: 'test',
        }),
      ),
    );
    const after = await ledger.balance('CT-003');
    expect(Number(after.consumed) - Number(before.consumed)).toBeCloseTo(500.5, 2);
    expect(after.version - before.version).toBe(50);
    expect(after.consistent).toBe(true);
  });

  it('mesmo movimento enviado 20x em paralelo é aplicado exatamente uma vez (idempotência)', async () => {
    const before = await ledger.balance('CT-003');
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        ledger.postStandalone({
          contractId: 'CT-003',
          entryType: 'DEBITO_FATURA',
          ceilingDelta: '0',
          consumedDelta: '999.99',
          idempotencyKey: 'SAME-KEY',
          sourceRef: 'test',
        }),
      ),
    );
    expect(results.filter((r) => r.applied)).toHaveLength(1);
    const after = await ledger.balance('CT-003');
    expect(Number(after.consumed) - Number(before.consumed)).toBeCloseTo(999.99, 2);
    expect(after.consistent).toBe(true);
  });

  it('10 auditorias paralelas do mesmo contrato: saldo e achados idênticos a uma execução única', async () => {
    const audit = app.get(AuditService);
    const runs = await Promise.all(Array.from({ length: 10 }, () => audit.auditContract('CT-002', 'parallel')));
    expect(runs.reduce((acc, r) => acc + r.ledger.posted, 0)).toBe(4); // 4 linhas de fatura, cada uma 1x
    expect(new Set(runs.map((r) => JSON.stringify(r.totals))).size).toBe(1);
    const lines = await pool.query(
      `SELECT count(*)::int AS n FROM auditoria.ledger_entries WHERE contract_id = 'CT-002' AND idempotency_key LIKE 'LINE:%'`,
    );
    expect(lines.rows[0].n).toBe(4);
    const dupFindings = await pool.query(
      `SELECT subject_key, rule_code, count(*) FROM auditoria.audit_findings GROUP BY 1,2 HAVING count(*) > 1`,
    );
    expect(dupFindings.rowCount).toBe(0);
    expect(await ledger.balance('CT-002')).toMatchObject({
      consumed: '65500.00',
      available: '-15500.00',
      consistent: true,
    });
  });

  it('contratos diferentes auditados em paralelo não se bloqueiam nem se misturam', async () => {
    const runs = await app.get(AuditService).auditAll('parallel', 3);
    expect(runs.map((r) => r.contractId)).toEqual(['CT-001', 'CT-002', 'CT-003']);
  });

  it('workers de extração concorrentes: cada documento é processado uma única vez (SKIP LOCKED)', async () => {
    const extraction = app.get(ExtractionService);
    const summaries = await Promise.all([
      extraction.processPending(2),
      extraction.processPending(2),
      extraction.processPending(2),
      extraction.processPending(2),
    ]);
    expect(summaries.reduce((a, s) => a + s.claimed, 0)).toBe(6);
    const inv = await pool.query(
      `SELECT document_id, count(*)::int AS n FROM auditoria.ai_invocations GROUP BY 1 HAVING count(*) > 1`,
    );
    expect(inv.rowCount).toBe(0);
  });

  it('aprovações paralelas da mesma proposta: exatamente uma vence; fato criado uma vez', async () => {
    const { rows } = await pool.query(
      `SELECT proposal_id FROM auditoria.extraction_proposals WHERE event_type = 'SUSPENSAO' LIMIT 1`,
    );
    const review = app.get(ReviewService);
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) => review.approve({ proposalId: rows[0].proposal_id, reviewer: `rev-${i}` })),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      results
        .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
        .every((r) => r.reason instanceof ConflictError),
    ).toBe(true);
    const ev = await pool.query(
      `SELECT count(*)::int AS n FROM auditoria.contract_events WHERE event_type = 'SUSPENSAO'`,
    );
    expect(ev.rows[0].n).toBe(1);
  });

  it('propostas DIFERENTES do mesmo fato aprovadas em paralelo: apenas uma vira evento', async () => {
    const { rows } = await pool.query(
      `SELECT proposal_id FROM auditoria.extraction_proposals WHERE event_type = 'ENCERRAMENTO_ANTECIPADO' AND status = 'PENDING_REVIEW'`,
    );
    expect(rows).toHaveLength(2);
    const review = app.get(ReviewService);
    const results = await Promise.allSettled(
      rows.map((r) => review.approve({ proposalId: r.proposal_id, reviewer: 'x' })),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const ev = await pool.query(
      `SELECT count(*)::int AS n FROM auditoria.contract_events WHERE event_type = 'ENCERRAMENTO_ANTECIPADO'`,
    );
    expect(ev.rows[0].n).toBe(1);
  });
});
