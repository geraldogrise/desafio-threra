import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService, Queryable } from '../../infra/database/database.service';
import { hashOf, sha256 } from '../../shared/domain/hash';
import { IsoDate, IsoDates } from '../../shared/domain/iso-date';
import { Dec } from '../../shared/domain/money';
import { ConflictError } from '../../shared/errors/domain-errors';
import { NaturalKeys } from '../contracts/domain/natural-keys';
import { LedgerService } from '../ledger/ledger.service';
import { registerLegalDocument } from './legal-documents.writer';

interface TableStats {
  read: number;
  inserted: number;
  updated: number;
  unchanged: number;
  rejected: number;
}

export interface IngestionReport {
  startedAt: string;
  finishedAt: string;
  contracts: TableStats;
  lpu: TableStats;
  measurements: TableStats;
  invoices: TableStats;
  documents: TableStats;
  changedContracts: string[];
}

const emptyStats = (): TableStats => ({ read: 0, inserted: 0, updated: 0, unchanged: 0, rejected: 0 });

class RowRejected extends Error {}

const INGESTION_LOCK = 4242001;

/**
 * Ingestão das 5 tabelas de origem para o modelo de auditoria.
 *  - Lê a origem com papel SOMENTE LEITURA, em transação READ ONLY.
 *  - Idempotente: reexecutar não duplica nada (chaves naturais + hash de linha).
 *  - Incremental: linhas cujo hash não mudou são ignoradas.
 *  - Preserva histórico do que a origem sobrescreve (snapshots + eventos bitemporais).
 *  - Linha inválida não aborta a carga: vai para ingestion_rejections com o motivo.
 */
@Injectable()
export class IngestionService {
  private readonly logger = new Logger(IngestionService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly ledger: LedgerService,
  ) {}

  /** Uma carga por vez (advisory lock de sessão): cargas paralelas são recusadas, não intercaladas. */
  async run(): Promise<IngestionReport> {
    const lockClient = await this.db.pool.connect();
    try {
      const { rows } = await lockClient.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1) AS ok', [
        INGESTION_LOCK,
      ]);
      if (!rows[0].ok) throw new ConflictError('Já existe uma ingestão em execução');
      try {
        return await this.runLocked();
      } finally {
        await lockClient.query('SELECT pg_advisory_unlock($1)', [INGESTION_LOCK]);
      }
    } finally {
      lockClient.release();
    }
  }

  private async runLocked(): Promise<IngestionReport> {
    const startedAt = new Date().toISOString();
    const changed = new Set<string>();
    const contracts = await this.ingestContracts(changed);
    const known = new Set(
      (await this.db.query<{ contract_id: string }>('SELECT contract_id FROM auditoria.contracts')).rows.map(
        (r) => r.contract_id,
      ),
    );
    const lpu = await this.ingestLpu(known, changed);
    const measurements = await this.ingestMeasurements(known, changed);
    const invoices = await this.ingestInvoices(known, changed);
    const documents = await this.ingestGed(known, changed);
    const report = {
      startedAt,
      finishedAt: new Date().toISOString(),
      contracts,
      lpu,
      measurements,
      invoices,
      documents,
      changedContracts: [...changed].sort(),
    };
    this.logger.log(
      `Ingestão concluída: ${JSON.stringify({ ...report, changedContracts: report.changedContracts.length })}`,
    );
    return report;
  }

  // ------------------------------------------------------------------ contratos
  private async ingestContracts(changed: Set<string>): Promise<TableStats> {
    const stats = emptyStats();
    const rows = await this.db.sourceQuery<Record<string, string | null>>(
      `SELECT cd_contrato, cd_categoria, cd_regional, dt_inicio_orig, dt_fim_orig, dt_prorrogacao_fim,
              vl_teto_inicial::text, vl_aditivo_1::text, vl_aditivo_2::text, vl_saldo_calculado::text, ds_obs_juridica
         FROM origem.tb_contratos_mestre ORDER BY cd_contrato`,
    );
    const today = IsoDates.parse(new Date());

    for (const row of rows) {
      stats.read++;
      const id = (row.cd_contrato ?? '').trim();
      let start: IsoDate, end: IsoDate, prorrogacao: IsoDate | null;
      try {
        if (!id) throw new RowRejected('cd_contrato vazio');
        start = IsoDates.fromBr(row.dt_inicio_orig!);
        end = IsoDates.fromBr(row.dt_fim_orig!);
        prorrogacao = row.dt_prorrogacao_fim ? IsoDates.fromBr(row.dt_prorrogacao_fim) : null;
        if (end < start) throw new RowRejected(`dt_fim_orig (${end}) anterior a dt_inicio_orig (${start})`);
        if (prorrogacao && prorrogacao < start)
          throw new RowRejected(`dt_prorrogacao_fim (${prorrogacao}) anterior ao início`);
        if (Dec.of(row.vl_teto_inicial).isNegative()) throw new RowRejected('vl_teto_inicial negativo');
      } catch (err) {
        await this.reject('tb_contratos_mestre', id || '?', (err as Error).message, row);
        stats.rejected++;
        continue;
      }
      const rowHash = hashOf(row);

      await this.db.transaction(async (tx) => {
        const up = await tx.query<{ inserted: boolean }>(
          `INSERT INTO auditoria.contracts (contract_id, category_code, regional_code, original_start, original_end, initial_ceiling, source_hash)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (contract_id) DO UPDATE SET
             category_code = EXCLUDED.category_code, regional_code = EXCLUDED.regional_code,
             original_start = EXCLUDED.original_start, original_end = EXCLUDED.original_end,
             initial_ceiling = EXCLUDED.initial_ceiling, source_hash = EXCLUDED.source_hash, last_synced_at = now()
           RETURNING (xmax = 0) AS inserted`,
          [id, row.cd_categoria, row.cd_regional, start, end, row.vl_teto_inicial, rowHash],
        );
        const snap = await tx.query(
          `INSERT INTO auditoria.contract_source_snapshots (contract_id, row_hash, raw) VALUES ($1,$2,$3)
           ON CONFLICT (contract_id, row_hash) DO NOTHING RETURNING snapshot_id`,
          [id, rowHash, row],
        );
        if (snap.rowCount === 0) {
          stats.unchanged++;
          return;
        }
        if (up.rows[0].inserted) stats.inserted++;
        else stats.updated++;
        changed.add(id);

        // Aditivos em colunas fixas -> eventos ADITIVO_VALOR (vigência: início do contrato, data não informada na origem)
        for (const n of [1, 2] as const) {
          const amount = row[`vl_aditivo_${n}`];
          const key = NaturalKeys.aditivo(id, n);
          if (amount && Dec.of(amount).gt(0)) {
            await this.upsertColumnEvent(tx, {
              contractId: id,
              type: 'ADITIVO_VALOR',
              effectiveFrom: start,
              amount: Dec.toMoneyString(amount),
              newEndDate: null,
              aditivoNumber: n,
              naturalKey: key,
              sourceRef: `tb_contratos_mestre.vl_aditivo_${n}`,
            });
          } else {
            await this.supersedeColumnEvents(tx, id, 'ADITIVO_VALOR', key);
          }
        }

        // dt_prorrogacao_fim é sobrescrita na origem: cada valor distinto vira um evento; o anterior é substituído.
        if (prorrogacao) {
          const key = NaturalKeys.prorrogacao(id, prorrogacao);
          await this.supersedeColumnEvents(tx, id, 'PRORROGACAO', null, key);
          await this.upsertColumnEvent(tx, {
            contractId: id,
            type: 'PRORROGACAO',
            effectiveFrom: today,
            amount: null,
            newEndDate: prorrogacao,
            aditivoNumber: null,
            naturalKey: key,
            sourceRef: 'tb_contratos_mestre.dt_prorrogacao_fim',
          });
        } else {
          await this.supersedeColumnEvents(tx, id, 'PRORROGACAO', null);
        }

        // Texto livre jurídico (suspensões / corte): vai para o pipeline de IA com revisão humana.
        if (row.ds_obs_juridica?.trim()) {
          await registerLegalDocument(tx, {
            contractId: id,
            sourceKind: 'OBS_JURIDICA',
            sourceRef: id,
            documentType: 'OBS_JURIDICA',
            fileName: null,
            content: row.ds_obs_juridica.trim(),
            uploadedAt: null,
          });
        }

        await this.ledger.syncCeiling(tx, id);
      });
    }
    return stats;
  }

  private async upsertColumnEvent(
    q: Queryable,
    e: {
      contractId: string;
      type: string;
      effectiveFrom: IsoDate;
      amount: string | null;
      newEndDate: IsoDate | null;
      aditivoNumber: number | null;
      naturalKey: string;
      sourceRef: string;
    },
  ): Promise<void> {
    const existing = await q.query<{ event_id: string; amount: string | null }>(
      `SELECT event_id, amount FROM auditoria.contract_events WHERE natural_key = $1 AND superseded_at IS NULL FOR UPDATE`,
      [e.naturalKey],
    );
    if (existing.rows[0]) {
      const same = e.amount === null || Dec.of(existing.rows[0].amount).equals(e.amount);
      if (same) return;
      await q.query('UPDATE auditoria.contract_events SET superseded_at = now() WHERE event_id = $1', [
        existing.rows[0].event_id,
      ]);
    }
    await q.query(
      `INSERT INTO auditoria.contract_events
         (contract_id, event_type, effective_from, amount, new_end_date, aditivo_number, natural_key, source_kind, source_ref)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'SOURCE_COLUMN',$8)`,
      [e.contractId, e.type, e.effectiveFrom, e.amount, e.newEndDate, e.aditivoNumber, e.naturalKey, e.sourceRef],
    );
  }

  /** Substitui eventos vindos de coluna que deixaram de existir na origem. */
  private async supersedeColumnEvents(
    q: Queryable,
    contractId: string,
    type: string,
    onlyKey: string | null,
    exceptKey?: string,
  ): Promise<void> {
    await q.query(
      `UPDATE auditoria.contract_events SET superseded_at = now()
        WHERE contract_id = $1 AND event_type = $2 AND source_kind = 'SOURCE_COLUMN' AND superseded_at IS NULL
          AND ($3::text IS NULL OR natural_key = $3) AND ($4::text IS NULL OR natural_key <> $4)`,
      [contractId, type, onlyKey, exceptKey ?? null],
    );
  }

  // ------------------------------------------------------------------ LPU
  private async ingestLpu(known: Set<string>, changed: Set<string>): Promise<TableStats> {
    const stats = emptyStats();
    const rows = await this.db.sourceQuery<Record<string, string | null>>(
      `SELECT id_seq::text, cd_contrato, cd_item_servico, vl_unitario::text, dt_inicio_vigencia::text,
              dt_fim_vigencia::text, nr_aditivo_origem FROM origem.tb_itens_lpu_origem ORDER BY id_seq`,
    );
    await this.db.transaction(async (tx) => {
      for (const r of rows) {
        stats.read++;
        try {
          if (!known.has(r.cd_contrato!))
            throw new RowRejected(`contrato ${r.cd_contrato} inexistente (LPU sem FK na origem)`);
          const from = IsoDates.parse(r.dt_inicio_vigencia);
          const to = IsoDates.parseNullable(r.dt_fim_vigencia);
          if (to && to < from) throw new RowRejected('dt_fim_vigencia anterior a dt_inicio_vigencia');
          if (Dec.of(r.vl_unitario).isNegative()) throw new RowRejected('vl_unitario negativo');
          const res = await tx.query<{ inserted: boolean }>(
            `INSERT INTO auditoria.lpu_prices (contract_id, item_code, unit_price, valid_from, valid_to_declared, aditivo_number, source_kind, source_ref)
             VALUES ($1,$2,$3,$4,$5,$6,'SOURCE_COLUMN',$7)
             ON CONFLICT (source_ref) DO UPDATE SET unit_price = EXCLUDED.unit_price, valid_from = EXCLUDED.valid_from,
               valid_to_declared = EXCLUDED.valid_to_declared, aditivo_number = EXCLUDED.aditivo_number
             WHERE (lpu_prices.unit_price, lpu_prices.valid_from, lpu_prices.valid_to_declared, lpu_prices.aditivo_number)
                   IS DISTINCT FROM (EXCLUDED.unit_price, EXCLUDED.valid_from, EXCLUDED.valid_to_declared, EXCLUDED.aditivo_number)
             RETURNING (xmax = 0) AS inserted`,
            [
              r.cd_contrato,
              r.cd_item_servico,
              r.vl_unitario,
              from,
              to,
              Number(r.nr_aditivo_origem ?? 0),
              `tb_itens_lpu_origem:${r.id_seq}`,
            ],
          );
          this.count(stats, res.rows[0], r.cd_contrato!, changed);
        } catch (err) {
          if (!(err instanceof RowRejected) && !(err instanceof Error && err.name === 'InvalidDateError')) throw err;
          await this.reject('tb_itens_lpu_origem', r.id_seq!, err.message, r, tx);
          stats.rejected++;
        }
      }
    });
    return stats;
  }

  // ------------------------------------------------------------------ medições
  private async ingestMeasurements(known: Set<string>, changed: Set<string>): Promise<TableStats> {
    const stats = emptyStats();
    const rows = await this.db.sourceQuery<Record<string, string | null>>(
      `SELECT id_boletim, cd_contrato, cd_item_servico, dt_execucao_servico::text, dt_aprovacao_campo::text,
              qtd_medida::text, pct_sla_atingido::text FROM origem.tb_medicoes_campo ORDER BY id_boletim`,
    );
    await this.db.transaction(async (tx) => {
      for (const r of rows) {
        stats.read++;
        try {
          if (!known.has(r.cd_contrato!)) throw new RowRejected(`contrato ${r.cd_contrato} inexistente`);
          const exec = IsoDates.parse(r.dt_execucao_servico);
          const approval = IsoDates.parseNullable(r.dt_aprovacao_campo);
          if (approval && approval < exec) throw new RowRejected('aprovação anterior à execução do serviço');
          if (Dec.of(r.qtd_medida).isNegative()) throw new RowRejected('qtd_medida negativa');
          const sla = Dec.of(r.pct_sla_atingido);
          if (sla.isNegative() || sla.gt(100)) throw new RowRejected('pct_sla_atingido fora de 0..100');
          const res = await tx.query<{ inserted: boolean }>(
            `INSERT INTO auditoria.measurements (boletim_id, contract_id, item_code, service_date, approval_date, quantity, sla_pct, source_hash)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
             ON CONFLICT (boletim_id) DO UPDATE SET contract_id = EXCLUDED.contract_id, item_code = EXCLUDED.item_code,
               service_date = EXCLUDED.service_date, approval_date = EXCLUDED.approval_date, quantity = EXCLUDED.quantity,
               sla_pct = EXCLUDED.sla_pct, source_hash = EXCLUDED.source_hash, synced_at = now()
             WHERE measurements.source_hash <> EXCLUDED.source_hash
             RETURNING (xmax = 0) AS inserted`,
            [
              r.id_boletim,
              r.cd_contrato,
              r.cd_item_servico,
              exec,
              approval,
              r.qtd_medida,
              r.pct_sla_atingido,
              hashOf(r),
            ],
          );
          this.count(stats, res.rows[0], r.cd_contrato!, changed);
        } catch (err) {
          if (!(err instanceof RowRejected) && !(err instanceof Error && err.name === 'InvalidDateError')) throw err;
          await this.reject('tb_medicoes_campo', r.id_boletim!, err.message, r, tx);
          stats.rejected++;
        }
      }
    });
    return stats;
  }

  // ------------------------------------------------------------------ faturas SAP
  /**
   * tb_faturas_sap não tem chave de linha: várias linhas por nr_doc_miro, inclusive idênticas.
   * Chave determinística = hash do conteúdo FINANCEIRO + ordinal entre linhas idênticas.
   * id_boletim_ref fica FORA da chave: ele pode chegar NULL e ser preenchido depois na origem;
   * nesse caso a mesma linha é atualizada (vínculo), nunca duplicada (o que debitaria o saldo 2x).
   */
  private async ingestInvoices(known: Set<string>, changed: Set<string>): Promise<TableStats> {
    const stats = emptyStats();
    const rows = await this.db.sourceQuery<Record<string, string | null>>(
      `SELECT nr_doc_miro, cd_contrato, id_boletim_ref, tp_movimento, dt_emissao_nf::text,
              qtd_faturada::text, vl_unitario_cobrado::text, vl_total_movimento::text,
              row_number() OVER (PARTITION BY nr_doc_miro, cd_contrato, tp_movimento, dt_emissao_nf,
                                              qtd_faturada, vl_unitario_cobrado, vl_total_movimento
                                 ORDER BY id_boletim_ref NULLS LAST)::int AS dup_ordinal,
              row_number() OVER (PARTITION BY nr_doc_miro ORDER BY id_boletim_ref NULLS LAST, tp_movimento,
                                              qtd_faturada, vl_unitario_cobrado, vl_total_movimento)::int AS line_ordinal
         FROM origem.tb_faturas_sap`,
    );
    await this.db.transaction(async (tx) => {
      for (const r of rows) {
        stats.read++;
        const contentKey = sha256(
          [
            r.nr_doc_miro,
            r.cd_contrato,
            r.tp_movimento,
            r.dt_emissao_nf,
            Dec.toString4(r.qtd_faturada!),
            Dec.toString4(r.vl_unitario_cobrado!),
            Dec.toMoneyString(r.vl_total_movimento!),
          ].join('|'),
        ).slice(0, 20);
        const lineKey = `${r.nr_doc_miro}:${contentKey}#${r.dup_ordinal}`;
        try {
          if (!known.has(r.cd_contrato!)) throw new RowRejected(`contrato ${r.cd_contrato} inexistente`);
          if (r.tp_movimento !== 'FATURA' && r.tp_movimento !== 'ESTORNO')
            throw new RowRejected(`tp_movimento inválido: ${r.tp_movimento}`);
          const total = Dec.of(r.vl_total_movimento);
          if (total.isNegative())
            throw new RowRejected('vl_total_movimento negativo (origem registra valores absolutos)');
          const sign = r.tp_movimento === 'ESTORNO' ? -1 : 1;
          const res = await tx.query<{ inserted: boolean }>(
            `INSERT INTO auditoria.invoice_lines
               (line_key, miro_doc, contract_id, boletim_id, movement_type, issue_date, quantity, unit_price,
                total_abs, signed_total, signed_quantity, ordinal)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
             ON CONFLICT (line_key) DO UPDATE SET boletim_id = EXCLUDED.boletim_id, synced_at = now()
               WHERE invoice_lines.boletim_id IS DISTINCT FROM EXCLUDED.boletim_id
             RETURNING (xmax = 0) AS inserted`,
            [
              lineKey,
              r.nr_doc_miro,
              r.cd_contrato,
              r.id_boletim_ref,
              r.tp_movimento,
              IsoDates.parse(r.dt_emissao_nf),
              r.qtd_faturada,
              r.vl_unitario_cobrado,
              Dec.toMoneyString(total),
              Dec.toMoneyString(total.times(sign)),
              Dec.of(r.qtd_faturada).times(sign).toString(),
              r.line_ordinal,
            ],
          );
          this.count(stats, res.rows[0], r.cd_contrato!, changed);
        } catch (err) {
          if (!(err instanceof RowRejected) && !(err instanceof Error && err.name === 'InvalidDateError')) throw err;
          await this.reject('tb_faturas_sap', lineKey, err.message, r, tx);
          stats.rejected++;
        }
      }
    });
    return stats;
  }

  // ------------------------------------------------------------------ GED
  private async ingestGed(known: Set<string>, changed: Set<string>): Promise<TableStats> {
    const stats = emptyStats();
    const rows = await this.db.sourceQuery<Record<string, string | null>>(
      `SELECT id_anexo, cd_contrato, tp_documento, nm_arquivo, dt_upload::text, conteudo_extraido_txt
         FROM origem.tb_anexos_ged ORDER BY dt_upload, id_anexo`,
    );
    for (const r of rows) {
      stats.read++;
      if (!known.has(r.cd_contrato!) || !r.conteudo_extraido_txt?.trim()) {
        await this.reject(
          'tb_anexos_ged',
          r.id_anexo!,
          !known.has(r.cd_contrato!) ? `contrato ${r.cd_contrato} inexistente` : 'documento sem texto extraído',
          r,
        );
        stats.rejected++;
        continue;
      }
      const outcome = await this.db.transaction((tx) =>
        registerLegalDocument(tx, {
          contractId: r.cd_contrato!,
          sourceKind: 'GED',
          sourceRef: r.id_anexo!,
          documentType: r.tp_documento!,
          fileName: r.nm_arquivo,
          content: r.conteudo_extraido_txt!.trim(),
          uploadedAt: r.dt_upload,
        }),
      );
      if (outcome === 'NEW') {
        stats.inserted++;
        changed.add(r.cd_contrato!);
      } else stats.unchanged++;
    }
    return stats;
  }

  private count(stats: TableStats, row: { inserted: boolean } | undefined, contractId: string, changed: Set<string>) {
    if (!row) {
      stats.unchanged++;
      return;
    }
    if (row.inserted) stats.inserted++;
    else stats.updated++;
    changed.add(contractId);
  }

  private async reject(table: string, key: string, reason: string, raw: unknown, q: Queryable = this.db.pool) {
    this.logger.warn(`Rejeitado ${table}[${key}]: ${reason}`);
    await q.query(
      `INSERT INTO auditoria.ingestion_rejections (source_table, source_key, reason, raw) VALUES ($1,$2,$3,$4)
       ON CONFLICT (source_table, source_key, reason) DO NOTHING`,
      [table, key, reason, raw],
    );
  }
}
