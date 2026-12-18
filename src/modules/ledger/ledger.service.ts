import { Injectable } from '@nestjs/common';
import { DatabaseService, Queryable } from '../../infra/database/database.service';
import { Dec } from '../../shared/domain/money';
import { NotFoundError } from '../../shared/errors/domain-errors';

export type LedgerEntryType =
  'CREDITO_TETO' | 'AJUSTE_TETO' | 'CREDITO_ADITIVO' | 'REVERSAO_ADITIVO' | 'DEBITO_FATURA' | 'CREDITO_ESTORNO';

export interface LedgerPosting {
  contractId: string;
  entryType: LedgerEntryType;
  ceilingDelta: string;
  consumedDelta: string;
  idempotencyKey: string;
  sourceRef: string;
}

export interface PostingResult {
  applied: boolean;
  ceiling: string;
  consumed: string;
  available: string;
}

/**
 * Controle de saldo: razão append-only (fonte da verdade) + projeção por contrato.
 *
 * Consistência sob concorrência:
 *  - a linha da projeção é travada com SELECT ... FOR UPDATE (serializa lançamentos do MESMO
 *    contrato; contratos diferentes seguem em paralelo);
 *  - cada lançamento tem chave de idempotência UNIQUE: reprocessar/chamar em paralelo
 *    o mesmo fato nunca debita duas vezes;
 *  - invariante verificável: projeção == soma do razão (ver balance()).
 */
@Injectable()
export class LedgerService {
  constructor(private readonly db: DatabaseService) {}

  async post(q: Queryable, p: LedgerPosting): Promise<PostingResult> {
    const current = await this.lockAccount(q, p.contractId);
    const ceiling = Dec.of(current.ceiling).plus(p.ceilingDelta);
    const consumed = Dec.of(current.consumed).plus(p.consumedDelta);
    const available = Dec.toMoneyString(ceiling.minus(consumed));

    const inserted = await q.query(
      `INSERT INTO auditoria.ledger_entries
         (contract_id, entry_type, ceiling_delta, consumed_delta, idempotency_key, source_ref, available_after)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING entry_id`,
      [p.contractId, p.entryType, p.ceilingDelta, p.consumedDelta, p.idempotencyKey, p.sourceRef, available],
    );
    if (inserted.rowCount === 0) {
      return { applied: false, ...this.view(current.ceiling, current.consumed) };
    }
    await q.query(
      `UPDATE auditoria.contract_balances
          SET ceiling = $2, consumed = $3, version = version + 1, updated_at = now()
        WHERE contract_id = $1`,
      [p.contractId, Dec.toMoneyString(ceiling), Dec.toMoneyString(consumed)],
    );
    return { applied: true, ...this.view(ceiling.toString(), consumed.toString()) };
  }

  /** Lançamento avulso em transação própria (API/testes de concorrência). */
  postStandalone(p: LedgerPosting): Promise<PostingResult> {
    return this.db.transaction((tx) => this.post(tx, p));
  }

  /**
   * Recalcula o teto a partir dos FATOS (teto inicial + aditivos vigentes) e lança
   * somente as diferenças, de forma idempotente. Prorrogação não gera lançamento algum.
   */
  async syncCeiling(q: Queryable, contractId: string): Promise<void> {
    await this.lockAccount(q, contractId);
    const c = await q.query<{ initial_ceiling: string; source_hash: string }>(
      'SELECT initial_ceiling, source_hash FROM auditoria.contracts WHERE contract_id = $1',
      [contractId],
    );
    if (!c.rows[0]) throw new NotFoundError(`Contrato ${contractId} não encontrado`);
    const { initial_ceiling: initial, source_hash: hash } = c.rows[0];

    const teto = await q.query<{ n: string; total: string }>(
      `SELECT count(*) FILTER (WHERE entry_type = 'CREDITO_TETO') AS n, coalesce(sum(ceiling_delta), 0) AS total
         FROM auditoria.ledger_entries WHERE contract_id = $1 AND entry_type IN ('CREDITO_TETO','AJUSTE_TETO')`,
      [contractId],
    );
    if (Number(teto.rows[0].n) === 0) {
      await this.post(q, {
        contractId,
        entryType: 'CREDITO_TETO',
        ceilingDelta: initial,
        consumedDelta: '0',
        idempotencyKey: `TETO:${contractId}`,
        sourceRef: 'tb_contratos_mestre.vl_teto_inicial',
      });
    } else if (!Dec.of(teto.rows[0].total).equals(initial)) {
      const delta = Dec.toMoneyString(Dec.of(initial).minus(teto.rows[0].total));
      await this.post(q, {
        contractId,
        entryType: 'AJUSTE_TETO',
        ceilingDelta: delta,
        consumedDelta: '0',
        idempotencyKey: `AJUSTE_TETO:${contractId}:${hash}`,
        sourceRef: 'tb_contratos_mestre.vl_teto_inicial',
      });
    }

    const aditivos = await q.query<{
      event_id: string;
      amount: string;
      superseded_at: Date | null;
      source_ref: string;
    }>(
      `SELECT event_id, amount, superseded_at, source_ref FROM auditoria.contract_events
        WHERE contract_id = $1 AND event_type = 'ADITIVO_VALOR' ORDER BY event_id`,
      [contractId],
    );
    for (const a of aditivos.rows) {
      await this.post(q, {
        contractId,
        entryType: 'CREDITO_ADITIVO',
        ceilingDelta: a.amount,
        consumedDelta: '0',
        idempotencyKey: `ADITIVO:${a.event_id}`,
        sourceRef: a.source_ref,
      });
      if (a.superseded_at) {
        await this.post(q, {
          contractId,
          entryType: 'REVERSAO_ADITIVO',
          ceilingDelta: Dec.toMoneyString(Dec.of(a.amount).negated()),
          consumedDelta: '0',
          idempotencyKey: `ADITIVO_REV:${a.event_id}`,
          sourceRef: a.source_ref,
        });
      }
    }
  }

  async balance(contractId: string) {
    const res = await this.db.query<{
      ceiling: string;
      consumed: string;
      version: string;
      sum_ceiling: string;
      sum_consumed: string;
      entries: string;
    }>(
      `SELECT b.ceiling, b.consumed, b.version,
              coalesce(sum(e.ceiling_delta), 0) AS sum_ceiling, coalesce(sum(e.consumed_delta), 0) AS sum_consumed, count(e.entry_id) AS entries
         FROM auditoria.contract_balances b
         LEFT JOIN auditoria.ledger_entries e ON e.contract_id = b.contract_id
        WHERE b.contract_id = $1
        GROUP BY b.contract_id`,
      [contractId],
    );
    const r = res.rows[0];
    if (!r) throw new NotFoundError(`Conta de saldo do contrato ${contractId} não encontrada`);
    return {
      contractId,
      ...this.view(r.ceiling, r.consumed),
      version: Number(r.version),
      entries: Number(r.entries),
      consistent: Dec.of(r.ceiling).equals(r.sum_ceiling) && Dec.of(r.consumed).equals(r.sum_consumed),
    };
  }

  async entries(contractId: string) {
    const exists = await this.db.query('SELECT 1 FROM auditoria.contracts WHERE contract_id = $1', [contractId]);
    if (!exists.rowCount) throw new NotFoundError(`Contrato ${contractId} não encontrado`);
    return (
      await this.db.query(
        `SELECT entry_id, entry_type, ceiling_delta, consumed_delta, available_after, idempotency_key, source_ref, created_at
           FROM auditoria.ledger_entries WHERE contract_id = $1 ORDER BY entry_id`,
        [contractId],
      )
    ).rows;
  }

  private async lockAccount(q: Queryable, contractId: string): Promise<{ ceiling: string; consumed: string }> {
    await q.query('INSERT INTO auditoria.contract_balances (contract_id) VALUES ($1) ON CONFLICT DO NOTHING', [
      contractId,
    ]);
    const res = await q.query<{ ceiling: string; consumed: string }>(
      'SELECT ceiling, consumed FROM auditoria.contract_balances WHERE contract_id = $1 FOR UPDATE',
      [contractId],
    );
    return res.rows[0];
  }

  private view(ceiling: string, consumed: string) {
    return {
      ceiling: Dec.toMoneyString(ceiling),
      consumed: Dec.toMoneyString(consumed),
      available: Dec.toMoneyString(Dec.of(ceiling).minus(consumed)),
    };
  }
}
