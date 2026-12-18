import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../../src/modules/audit/application/audit.service';
import { ExtractionService } from '../../src/modules/ai-extraction/application/extraction.service';
import { ReviewService } from '../../src/modules/ai-extraction/application/review.service';
import { PgExtractionStore } from '../../src/modules/ai-extraction/infra/pg-extraction.store';
import { ContractsService } from '../../src/modules/contracts/application/contracts.service';
import { IngestionService } from '../../src/modules/ingestion/ingestion.service';
import { LedgerService } from '../../src/modules/ledger/ledger.service';
import { IsoDates } from '../../src/shared/domain/iso-date';
import { createApp, resetDatabase } from './helpers';

/**
 * TESTE DE MESA EXECUTÁVEL — cada linha esperada abaixo foi calculada à mão em
 * TESTES_DE_MESA.md (mesma numeração). Se o motor divergir de um único valor, o teste falha.
 *
 * Formato de cada linha: MIRO | competência | status na competência | preço LPU usado |
 *                        consumo acumulado após a linha | achados=impacto
 */
describe('Teste de mesa (massa de origem completa, após revisão humana)', () => {
  let pool: Pool;
  let app: INestApplication;

  beforeAll(async () => {
    pool = await resetDatabase();
    app = await createApp();
    await app.get(IngestionService).run();
    await app.get(AuditService).auditAll('desk-check');
    await app.get(ExtractionService).processPending(50);

    // Revisão humana igual à da demo: aprova o 1º de cada fato, rejeita duplicatas.
    const review = app.get(ReviewService);
    const seen = new Set<string>();
    for (const p of await app.get(PgExtractionStore).listProposals({ status: 'PENDING_REVIEW' })) {
      const key = p.payload.naturalKey as string;
      if (seen.has(key)) await review.reject({ proposalId: p.proposal_id, reviewer: 'mesa', reasonCode: 'DUPLICADO' });
      else {
        await review.approve({ proposalId: p.proposal_id, reviewer: 'mesa' });
        seen.add(key);
      }
    }
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  async function trace(contractId: string): Promise<string[]> {
    const lpuPrice = new Map(
      (
        await pool.query(`SELECT source_ref, unit_price FROM auditoria.lpu_prices WHERE contract_id = $1`, [contractId])
      ).rows.map((r) => [r.source_ref, r.unit_price]),
    );
    const r = await app.get(AuditService).preview(contractId);
    return r.lines.map((l) => {
      const miro = l.lineKey.split(':')[0];
      const price = l.lpuRef ? Number(lpuPrice.get(l.lpuRef)).toFixed(2) : '-';
      const f = l.findings
        .map((x) => `${x.ruleCode}${x.financialImpact ? `=${x.financialImpact}` : ''}`)
        .sort()
        .join(',');
      return `${miro} | ${l.competence ?? '-'} | ${l.contractStatus ?? '-'} | ${price} | ${l.consumedAfter} | ${f || 'OK'}`;
    });
  }

  it('Mesa 1 — CT-001 LIMPEZA (SLA por faixas, suspensão, prorrogação, reajuste retroativo, estornos)', async () => {
    expect(await trace('CT-001')).toEqual([
      'MIRO-1001 | 2024-03-10 | ATIVO | 100.00 | 5000.00 | OK',
      'MIRO-1001 | 2024-03-10 | ATIVO | 100.00 | 10000.00 | OK',
      'MIRO-1002 | 2024-04-05 | SUSPENSO | 100.00 | 15000.00 | SERVICO_EM_SUSPENSAO=5000.00',
      'MIRO-1005 | 2024-03-10 | ATIVO | 100.00 | 11000.00 | OK',
      'MIRO-1006 | 2024-04-05 | SUSPENSO | 100.00 | 5000.00 | ESTORNO_EXCEDENTE=-1000.00',
      'MIRO-1003 | 2024-08-10 | ATIVO | 110.00 | 27000.00 | GLOSA_SLA_NAO_APLICADA=1100.00',
      'MIRO-1009 | 2024-03-10 | ATIVO | 100.00 | 32000.00 | QUANTIDADE_EXCEDENTE=1000.00',
      'MIRO-1004 | 2024-11-10 | ATIVO | 115.00 | 43000.00 | REAJUSTE_RETROATIVO_PENDENTE=-500.00',
      'MIRO-1007 | - | - | - | 44100.00 | FATURA_SEM_BOLETIM',
      'MIRO-1008 | 2025-03-10 | ATIVO | 115.00 | 45200.00 | REAJUSTE_RETROATIVO_PENDENTE=-50.00,SERVICO_EM_PRORROGACAO',
    ]);
    expect(await app.get(LedgerService).balance('CT-001')).toMatchObject({
      ceiling: '1150000.00',
      consumed: '45200.00',
      available: '1104800.00',
      entries: 13,
      consistent: true,
    });
  });

  it('Mesa 2 — CT-002 MANUTENCAO (encerramento com residual, sobrepreço, saldo estourado)', async () => {
    expect(await trace('CT-002')).toEqual([
      'MIRO-2004 | 2024-02-10 | ATIVO | 1000.00 | 5500.00 | SOBREPRECO=500.00',
      'MIRO-2003 | 2024-05-10 | ATIVO | 1000.00 | 35500.00 | OK',
      'MIRO-2001 | 2024-06-20 | ATIVO | 1000.00 | 55500.00 | FATURAMENTO_RESIDUAL,SALDO_EXCEDIDO=5500.00',
      'MIRO-2002 | 2024-07-10 | ENCERRADO | 1000.00 | 65500.00 | SALDO_EXCEDIDO=10000.00,SERVICO_APOS_ENCERRAMENTO=10000.00',
    ]);
    expect(await app.get(LedgerService).balance('CT-002')).toMatchObject({
      ceiling: '50000.00',
      consumed: '65500.00',
      available: '-15500.00',
      entries: 5,
      consistent: true,
    });
  });

  it('Mesa 3 — CT-003 LOCACAO (regra da categoria, LPU sobreposta, total, vigência, boletim alheio)', async () => {
    expect(await trace('CT-003')).toEqual([
      'MIRO-3001 | 2024-03-15 | ATIVO | 2500.00 | 6250.00 | QUANTIDADE_FRACIONADA',
      'MIRO-3002 | 2024-10-15 | ATIVO | 2600.00 | 14150.00 | TOTAL_INCONSISTENTE=100.00',
      'MIRO-3003 | 2025-02-10 | EXPIRADO | 2600.00 | 16750.00 | SERVICO_FORA_DA_VIGENCIA=2600.00',
      'MIRO-3004 | - | - | - | 19350.00 | BOLETIM_DE_OUTRO_CONTRATO=2600.00',
    ]);
    expect(await app.get(LedgerService).balance('CT-003')).toMatchObject({
      ceiling: '200000.00',
      consumed: '19350.00',
      available: '180650.00',
      entries: 5,
      consistent: true,
    });
  });

  it('Mesa 4 — estado vigente e preço por data de competência', async () => {
    const c = app.get(ContractsService);
    const rows: string[] = [];
    for (const [id, date] of [
      ['CT-001', '2023-12-31'],
      ['CT-001', '2024-03-31'],
      ['CT-001', '2024-04-01'],
      ['CT-001', '2024-04-15'],
      ['CT-001', '2024-04-16'],
      ['CT-001', '2024-06-30'],
      ['CT-001', '2024-07-01'],
      ['CT-001', '2024-09-30'],
      ['CT-001', '2024-10-01'],
      ['CT-001', '2025-06-30'],
      ['CT-001', '2025-07-01'],
      ['CT-002', '2024-06-30'],
      ['CT-002', '2024-07-01'],
      ['CT-003', '2024-08-31'],
      ['CT-003', '2024-09-01'],
      ['CT-003', '2025-01-31'],
      ['CT-003', '2025-02-01'],
    ] as const) {
      const s = await c.stateAt(id, IsoDates.fromIso(date));
      const price = Object.values(s.prices)[0];
      rows.push(
        `${id} ${date} ${s.status} ${price ? Number(price.unitPrice).toFixed(2) : '-'} teto=${s.ceiling.atDate}`,
      );
    }
    expect(rows).toEqual([
      'CT-001 2023-12-31 NAO_INICIADO - teto=1000000.00',
      'CT-001 2024-03-31 ATIVO 100.00 teto=1100000.00',
      'CT-001 2024-04-01 SUSPENSO 100.00 teto=1100000.00',
      'CT-001 2024-04-15 SUSPENSO 100.00 teto=1100000.00',
      'CT-001 2024-04-16 ATIVO 100.00 teto=1100000.00',
      'CT-001 2024-06-30 ATIVO 100.00 teto=1100000.00',
      'CT-001 2024-07-01 ATIVO 110.00 teto=1100000.00',
      'CT-001 2024-09-30 ATIVO 110.00 teto=1100000.00',
      'CT-001 2024-10-01 ATIVO 115.00 teto=1100000.00',
      'CT-001 2025-06-30 ATIVO 115.00 teto=1150000.00',
      'CT-001 2025-07-01 EXPIRADO 115.00 teto=1150000.00',
      'CT-002 2024-06-30 ATIVO 1000.00 teto=50000.00',
      'CT-002 2024-07-01 ENCERRADO 1000.00 teto=50000.00',
      'CT-003 2024-08-31 ATIVO 2500.00 teto=200000.00',
      'CT-003 2024-09-01 ATIVO 2600.00 teto=200000.00',
      'CT-003 2025-01-31 ATIVO 2600.00 teto=200000.00',
      'CT-003 2025-02-01 EXPIRADO 2600.00 teto=200000.00',
    ]);
  });

  it('Mesa 5 — ingestão, IA e revisão (contagens)', async () => {
    const q = async (sql: string) => (await pool.query(sql)).rows;
    expect(await q(`SELECT source_table, source_key FROM auditoria.ingestion_rejections ORDER BY 1`)).toEqual([
      { source_table: 'tb_contratos_mestre', source_key: 'CT-004' },
      { source_table: 'tb_itens_lpu_origem', source_key: '6' },
      { source_table: 'tb_medicoes_campo', source_key: 'BM-999-01' },
    ]);
    expect(await q(`SELECT outcome, count(*)::int AS n FROM auditoria.ai_invocations GROUP BY 1 ORDER BY 1`)).toEqual([
      { outcome: 'CACHE_HIT', n: 1 },
      { outcome: 'SUCCESS', n: 5 },
    ]);
    expect(
      await q(
        `SELECT event_type, status, count(*)::int AS n FROM auditoria.extraction_proposals GROUP BY 1,2 ORDER BY 1,2`,
      ),
    ).toEqual([
      { event_type: 'ADITIVO_VALOR', status: 'APPROVED', n: 1 },
      { event_type: 'ADITIVO_VALOR', status: 'REJECTED', n: 1 },
      { event_type: 'ENCERRAMENTO_ANTECIPADO', status: 'APPROVED', n: 1 },
      { event_type: 'ENCERRAMENTO_ANTECIPADO', status: 'REJECTED', n: 1 },
      { event_type: 'REAJUSTE_LPU', status: 'APPROVED', n: 1 },
      { event_type: 'REAJUSTE_LPU', status: 'REJECTED', n: 1 },
      { event_type: 'SUSPENSAO', status: 'APPROVED', n: 1 },
    ]);
  });
});
