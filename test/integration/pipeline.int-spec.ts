import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../../src/modules/audit/application/audit.service';
import { ExtractionService } from '../../src/modules/ai-extraction/application/extraction.service';
import { PgExtractionStore } from '../../src/modules/ai-extraction/infra/pg-extraction.store';
import { IngestionService } from '../../src/modules/ingestion/ingestion.service';
import { LedgerService } from '../../src/modules/ledger/ledger.service';
import { createApp, http, resetDatabase } from './helpers';

/**
 * Fluxo ponta a ponta sobre PostgreSQL real, com a massa de dados de origem
 * (db/source/002_origem_seed.sql), onde cada linha representa um cenário de borda.
 */
describe('Pipeline completo (PostgreSQL)', () => {
  let pool: Pool;
  let app: INestApplication;
  let audit: AuditService;

  const openFindings = async (contractId: string) =>
    (
      await pool.query(
        `SELECT rule_code, miro_doc, financial_impact FROM auditoria.audit_findings f
                         JOIN auditoria.invoice_lines l ON l.line_key = f.subject_key
                        WHERE f.contract_id = $1 AND f.status = 'OPEN' ORDER BY miro_doc, rule_code`,
        [contractId],
      )
    ).rows.map((r) => `${r.miro_doc}:${r.rule_code}${r.financial_impact ? `=${r.financial_impact}` : ''}`);

  beforeAll(async () => {
    pool = await resetDatabase();
    app = await createApp();
    audit = app.get(AuditService);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('a aplicação NÃO consegue escrever na origem (papel somente leitura)', async () => {
    const ro = new Pool({ connectionString: (await import('./helpers')).TEST_SOURCE_URL });
    await expect(ro.query(`UPDATE origem.tb_contratos_mestre SET vl_teto_inicial = 0`)).rejects.toThrow(
      /permission denied/,
    );
    await ro.end();
  });

  it('ingestão: consolida, rejeita linhas inválidas com motivo e é idempotente', async () => {
    const first = await app.get(IngestionService).run();
    expect(first.contracts).toMatchObject({ read: 4, inserted: 3, rejected: 1 });
    expect(first.lpu).toMatchObject({ inserted: 5, rejected: 1 });
    expect(first.measurements).toMatchObject({ inserted: 12, rejected: 1 });
    expect(first.invoices).toMatchObject({ read: 18, inserted: 18 });
    expect(first.documents).toMatchObject({ inserted: 4 });

    const rej = (
      await pool.query('SELECT source_table, source_key, reason FROM auditoria.ingestion_rejections ORDER BY 1,2')
    ).rows;
    expect(rej).toEqual([
      expect.objectContaining({
        source_table: 'tb_contratos_mestre',
        source_key: 'CT-004',
        reason: expect.stringContaining('31/02/2024'),
      }),
      expect.objectContaining({ source_table: 'tb_itens_lpu_origem', source_key: '6' }),
      expect.objectContaining({ source_table: 'tb_medicoes_campo', source_key: 'BM-999-01' }),
    ]);

    // Duas linhas idênticas no mesmo MIRO viram duas linhas distintas e estáveis
    const dup = await pool.query(
      `SELECT line_key FROM auditoria.invoice_lines WHERE miro_doc = 'MIRO-1001' ORDER BY line_key`,
    );
    expect(dup.rows.map((r) => r.line_key.split('#')[1])).toEqual(['1', '2']);
    // ESTORNO normalizado com sinal negativo
    const est = await pool.query(`SELECT signed_total FROM auditoria.invoice_lines WHERE miro_doc = 'MIRO-1005'`);
    expect(est.rows[0].signed_total).toBe('-4000.00');

    const second = await app.get(IngestionService).run();
    expect(second.contracts).toMatchObject({ inserted: 0, updated: 0, unchanged: 3 });
    expect(second.invoices).toMatchObject({ inserted: 0, unchanged: 18 });
    expect(second.documents).toMatchObject({ inserted: 0, unchanged: 4 });
    expect(second.changedContracts).toEqual([]);
  });

  it('auditoria inicial: só fatos estruturados (IA ainda não altera nada)', async () => {
    await audit.auditAll('test');
    expect(await openFindings('CT-001')).toEqual([
      'MIRO-1003:GLOSA_SLA_NAO_APLICADA=1100.00',
      'MIRO-1006:ESTORNO_EXCEDENTE=-1000.00',
      'MIRO-1007:FATURA_SEM_BOLETIM',
      'MIRO-1008:SERVICO_EM_PRORROGACAO',
      'MIRO-1009:QUANTIDADE_EXCEDENTE=1000.00',
    ]);
    expect(await openFindings('CT-002')).toEqual([
      'MIRO-2001:SALDO_EXCEDIDO=5500.00',
      'MIRO-2002:SALDO_EXCEDIDO=10000.00',
      'MIRO-2004:SOBREPRECO=500.00',
    ]);
    expect(await openFindings('CT-003')).toEqual([
      'MIRO-3001:QUANTIDADE_FRACIONADA',
      'MIRO-3002:TOTAL_INCONSISTENTE=100.00',
      'MIRO-3003:SERVICO_FORA_DA_VIGENCIA=2600.00',
      'MIRO-3004:BOLETIM_DE_OUTRO_CONTRATO=2600.00',
    ]);
  });

  it('prorrogação sem verba: teto do CT-001 = inicial + aditivo 1 (prorrogação não credita)', async () => {
    const b = await app.get(LedgerService).balance('CT-001');
    expect(b).toMatchObject({ ceiling: '1100000.00', consumed: '45200.00', consistent: true });
    const types = (
      await pool.query(
        `SELECT entry_type FROM auditoria.ledger_entries WHERE contract_id = 'CT-001' AND ceiling_delta <> 0`,
      )
    ).rows.map((r) => r.entry_type);
    expect(types.sort()).toEqual(['CREDITO_ADITIVO', 'CREDITO_TETO']);
  });

  it('reauditar é idempotente: nenhum lançamento novo e mesmos achados', async () => {
    const before = await pool.query('SELECT count(*)::int AS n FROM auditoria.ledger_entries');
    const r = await audit.auditContract('CT-001', 'test');
    expect(r.ledger.posted).toBe(0);
    expect(r.findings.resolved).toBe(0);
    expect((await pool.query('SELECT count(*)::int AS n FROM auditoria.ledger_entries')).rows[0].n).toBe(
      before.rows[0].n,
    );
  });

  it('extração IA: incremental, com cache por hash e propostas pendentes de revisão', async () => {
    const extraction = app.get(ExtractionService);
    const s = await extraction.processPending(50);
    expect(s).toMatchObject({ claimed: 6, extracted: 6, cacheHits: 1, failed: 0 });
    expect(await extraction.processPending(50)).toMatchObject({ claimed: 0 }); // nada novo
    const pending = await app.get(PgExtractionStore).listProposals({ status: 'PENDING_REVIEW' });
    expect(pending.map((p) => `${p.contract_id}:${p.event_type}`).sort()).toEqual([
      'CT-001:ADITIVO_VALOR',
      'CT-001:ADITIVO_VALOR',
      'CT-001:REAJUSTE_LPU',
      'CT-001:REAJUSTE_LPU',
      'CT-001:SUSPENSAO',
      'CT-002:ENCERRAMENTO_ANTECIPADO',
      'CT-002:ENCERRAMENTO_ANTECIPADO',
    ]);
    // Antes da aprovação humana, a suspensão NÃO afeta o estado do contrato
    const st = await http(app, 'GET', '/contracts/CT-001/state?date=2024-04-05');
    expect(st.body.status).toBe('ATIVO');
  });

  it('aprovação humana (HTTP): materializa fatos e reaudita; duplicata e dupla aprovação são barradas', async () => {
    const store = app.get(PgExtractionStore);
    const pending = await store.listProposals({ status: 'PENDING_REVIEW' });
    const pick = (type: string, ref: string) =>
      pending.find((p) => p.event_type === type && p.source_ref === ref)!.proposal_id;

    const susp = pick('SUSPENSAO', 'CT-001');
    expect((await http(app, 'POST', `/extractions/proposals/${susp}/approve`, { reviewer: 'ana' })).status).toBe(200);
    const again = await http(app, 'POST', `/extractions/proposals/${susp}/approve`, { reviewer: 'bia' });
    expect(again.status).toBe(409);

    expect(
      (
        await http(app, 'POST', `/extractions/proposals/${pick('REAJUSTE_LPU', 'GED-002')}/approve`, {
          reviewer: 'ana',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await http(app, 'POST', `/extractions/proposals/${pick('ADITIVO_VALOR', 'GED-002')}/approve`, {
          reviewer: 'ana',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await http(app, 'POST', `/extractions/proposals/${pick('ENCERRAMENTO_ANTECIPADO', 'CT-002')}/approve`, {
          reviewer: 'ana',
        })
      ).status,
    ).toBe(200);

    // Mesmo fato vindo de outro documento (GED-004 / GED-003) é barrado por chave natural
    const dup = await http(app, 'POST', `/extractions/proposals/${pick('ADITIVO_VALOR', 'GED-004')}/approve`, {
      reviewer: 'ana',
    });
    expect(dup.status).toBe(409);
    expect(dup.body.message).toContain('DUPLICADO');
    const rej = await http(app, 'POST', `/extractions/proposals/${pick('ENCERRAMENTO_ANTECIPADO', 'GED-003')}/reject`, {
      reviewer: 'ana',
      reasonCode: 'DUPLICADO',
    });
    expect(rej.body.status).toBe('REJECTED');
    expect(
      (
        await http(app, 'POST', `/extractions/proposals/${pick('REAJUSTE_LPU', 'GED-004')}/reject`, {
          reviewer: 'ana',
          reasonCode: 'INVENTADO',
        })
      ).status,
    ).toBe(400);
  });

  it('após aprovação: suspensão, encerramento com residual, reajuste retroativo e aditivo refletidos', async () => {
    expect(await openFindings('CT-001')).toEqual([
      'MIRO-1002:SERVICO_EM_SUSPENSAO=5000.00',
      'MIRO-1003:GLOSA_SLA_NAO_APLICADA=1100.00',
      'MIRO-1004:REAJUSTE_RETROATIVO_PENDENTE=-500.00',
      'MIRO-1006:ESTORNO_EXCEDENTE=-1000.00',
      'MIRO-1007:FATURA_SEM_BOLETIM',
      'MIRO-1008:REAJUSTE_RETROATIVO_PENDENTE=-50.00',
      'MIRO-1008:SERVICO_EM_PRORROGACAO',
      'MIRO-1009:QUANTIDADE_EXCEDENTE=1000.00',
    ]);
    expect(await openFindings('CT-002')).toEqual([
      'MIRO-2001:FATURAMENTO_RESIDUAL',
      'MIRO-2001:SALDO_EXCEDIDO=5500.00',
      'MIRO-2002:SALDO_EXCEDIDO=10000.00',
      'MIRO-2002:SERVICO_APOS_ENCERRAMENTO=10000.00',
      'MIRO-2004:SOBREPRECO=500.00',
    ]);
    expect(await app.get(LedgerService).balance('CT-001')).toMatchObject({ ceiling: '1150000.00', consistent: true });

    const st = await http(app, 'GET', '/contracts/CT-001/state?date=2024-04-05');
    expect(st.body).toMatchObject({ status: 'SUSPENSO', prices: { 'LIMP-01': { unitPrice: '100.0000' } } });
    const nov = await http(app, 'GET', '/contracts/CT-001/state?date=10/11/2024');
    expect(nov.body.prices['LIMP-01'].unitPrice).toBe('115.0000');
    expect((await http(app, 'GET', '/contracts/CT-001/state?date=31/02/2024')).status).toBe(422);

    const tl = await http(app, 'GET', '/contracts/CT-002/timeline');
    expect(tl.body.periods).toEqual([
      { from: '2024-01-01', to: '2024-06-30', status: 'ATIVO' },
      { from: '2024-07-01', to: null, status: 'ENCERRADO' },
    ]);
  });

  it('origem sobrescreve dt_prorrogacao_fim: histórico preservado (bitemporal)', async () => {
    const beforeChange = new Date();
    await new Promise((r) => setTimeout(r, 20));
    await pool.query(
      `UPDATE origem.tb_contratos_mestre SET dt_prorrogacao_fim = '31/12/2025' WHERE cd_contrato = 'CT-001'`,
    );
    const rep = await app.get(IngestionService).run();
    expect(rep.contracts).toMatchObject({ updated: 1 });

    const ev = (
      await pool.query(`SELECT new_end_date, superseded_at IS NOT NULL AS superseded FROM auditoria.contract_events
                                   WHERE contract_id = 'CT-001' AND event_type = 'PRORROGACAO' ORDER BY event_id`)
    ).rows;
    expect(ev).toEqual([
      { new_end_date: '2025-06-30', superseded: true },
      { new_end_date: '2025-12-31', superseded: false },
    ]);

    const now = await http(app, 'GET', '/contracts/CT-001/state?date=2025-09-01');
    expect(now.body.status).toBe('ATIVO');
    const past = await http(app, 'GET', `/contracts/CT-001/state?date=2025-09-01&asOf=${beforeChange.toISOString()}`);
    expect(past.body.status).toBe('EXPIRADO');
    // Prorrogação continua sem verba
    expect(await app.get(LedgerService).balance('CT-001')).toMatchObject({ ceiling: '1150000.00' });
  });

  it('boletim que chega depois da fatura: reauditoria resolve a pendência automaticamente', async () => {
    await pool.query(`UPDATE origem.tb_faturas_sap SET id_boletim_ref = 'BM-001-06' WHERE nr_doc_miro = 'MIRO-1007'`);
    await pool.query(
      `INSERT INTO origem.tb_medicoes_campo VALUES ('BM-001-06','CT-001','LIMP-01','2024-11-25','2024-11-28',10,99.0)`,
    );
    const consumedBefore = (await app.get(LedgerService).balance('CT-001')).consumed;
    const rep = await app.get(IngestionService).run();
    expect(rep.invoices).toMatchObject({ inserted: 0, updated: 1 }); // mesma linha, agora vinculada — não duplica
    await audit.auditContract('CT-001', 'test');
    expect((await app.get(LedgerService).balance('CT-001')).consumed).toBe(consumedBefore);
    const f = await openFindings('CT-001');
    expect(f.filter((x) => x.startsWith('MIRO-1007'))).toEqual(['MIRO-1007:REAJUSTE_RETROATIVO_PENDENTE=-50.00']);
    const resolved = await pool.query(
      `SELECT count(*)::int AS n FROM auditoria.audit_findings WHERE rule_code = 'FATURA_SEM_BOLETIM' AND status = 'RESOLVED_BY_REAUDIT'`,
    );
    expect(resolved.rows[0].n).toBe(1);
  });

  it('API valida entrada e expõe telemetria de IA', async () => {
    const bad = await http(app, 'POST', '/extractions/proposals/1/approve', { reviewer: '', hack: true });
    expect(bad.status).toBe(400);
    const usage = await http(app, 'GET', '/extractions/usage');
    expect(usage.body.map((u: { outcome: string }) => u.outcome).sort()).toEqual(['CACHE_HIT', 'SUCCESS']);
    for (const path of [
      '/contracts/NAO-EXISTE/timeline',
      '/contracts/NAO-EXISTE/balance',
      '/contracts/NAO-EXISTE/ledger',
      '/contracts/NAO-EXISTE/state?date=2024-01-01',
      '/audits/contracts/NAO-EXISTE/preview',
    ]) {
      expect([path, (await http(app, 'GET', path)).status]).toEqual([path, 404]);
    }
    expect((await http(app, 'POST', '/audits/contracts/NAO-EXISTE')).status).toBe(404);
    expect((await http(app, 'POST', '/extractions/proposals/999/approve', { reviewer: 'ana' })).status).toBe(404);
    expect((await http(app, 'POST', '/extractions/documents/999/requeue')).status).toBe(404);
    expect((await http(app, 'GET', '/contracts/CT-001/state?date=2024-01-01&asOf=ontem')).status).toBe(422);
  });
});
