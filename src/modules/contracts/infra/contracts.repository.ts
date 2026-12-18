import { Injectable } from '@nestjs/common';
import { DatabaseService, Queryable } from '../../../infra/database/database.service';
import { IsoDate } from '../../../shared/domain/iso-date';
import {
  ContractAggregate,
  ContractBase,
  ContractEvent,
  ContractEventType,
  FactSourceKind,
  LpuVersion,
} from '../domain/contract.types';

interface ContractRow {
  contract_id: string;
  category_code: string;
  regional_code: string;
  original_start: string;
  original_end: string;
  initial_ceiling: string;
}

interface ContractEventRow {
  event_id: string;
  contract_id: string;
  event_type: ContractEventType;
  effective_from: IsoDate;
  effective_to: IsoDate | null;
  amount: string | null;
  new_end_date: IsoDate | null;
  aditivo_number: number | null;
  source_kind: FactSourceKind;
  source_ref: string;
  literal_clause: string | null;
  recorded_at: Date;
  superseded_at: Date | null;
}

interface LpuPriceRow {
  lpu_price_id: string;
  contract_id: string;
  item_code: string;
  unit_price: string;
  valid_from: IsoDate;
  valid_to_declared: IsoDate | null;
  aditivo_number: number;
  source_ref: string;
  recorded_at: Date;
}

export const toBase = (r: ContractRow): ContractBase => ({
  contractId: r.contract_id,
  categoryCode: r.category_code,
  regionalCode: r.regional_code,
  originalStart: r.original_start as IsoDate,
  originalEnd: r.original_end as IsoDate,
  initialCeiling: r.initial_ceiling,
});

@Injectable()
export class ContractsRepository {
  constructor(private readonly db: DatabaseService) {}

  async loadAggregate(contractId: string, q: Queryable = this.db.pool): Promise<ContractAggregate | null> {
    const c = await q.query<ContractRow>('SELECT * FROM auditoria.contracts WHERE contract_id = $1', [contractId]);
    if (!c.rows[0]) return null;
    const [events, lpu] = await Promise.all([
      q.query<ContractEventRow>(
        `SELECT * FROM auditoria.contract_events WHERE contract_id = $1 ORDER BY effective_from, event_id`,
        [contractId],
      ),
      q.query<LpuPriceRow>(
        `SELECT * FROM auditoria.lpu_prices WHERE contract_id = $1 ORDER BY item_code, valid_from, lpu_price_id`,
        [contractId],
      ),
    ]);
    return {
      base: toBase(c.rows[0]),
      events: events.rows.map((r): ContractEvent => ({
        eventId: r.event_id,
        contractId: r.contract_id,
        type: r.event_type,
        effectiveFrom: r.effective_from,
        effectiveTo: r.effective_to,
        amount: r.amount,
        newEndDate: r.new_end_date,
        aditivoNumber: r.aditivo_number,
        sourceKind: r.source_kind,
        sourceRef: r.source_ref,
        literalClause: r.literal_clause,
        recordedAt: r.recorded_at,
        supersededAt: r.superseded_at,
      })),
      lpu: lpu.rows.map((r): LpuVersion => ({
        lpuPriceId: r.lpu_price_id,
        contractId: r.contract_id,
        itemCode: r.item_code,
        unitPrice: r.unit_price,
        validFrom: r.valid_from,
        validToDeclared: r.valid_to_declared,
        aditivoNumber: r.aditivo_number,
        sourceRef: r.source_ref,
        recordedAt: r.recorded_at,
      })),
    };
  }

  async list(filter: { category?: string; regional?: string; limit: number; offset: number }) {
    const res = await this.db.query<ContractRow & { open_findings: string; pending_proposals: string }>(
      `SELECT c.*,
              (SELECT count(*) FROM auditoria.audit_findings f WHERE f.contract_id = c.contract_id AND f.status = 'OPEN' AND f.severity = 'CRITICAL') AS open_findings,
              (SELECT count(*) FROM auditoria.extraction_proposals p WHERE p.contract_id = c.contract_id AND p.status = 'PENDING_REVIEW') AS pending_proposals
         FROM auditoria.contracts c
        WHERE ($1::text IS NULL OR c.category_code = $1) AND ($2::text IS NULL OR c.regional_code = $2)
        ORDER BY c.contract_id LIMIT $3 OFFSET $4`,
      [filter.category ?? null, filter.regional ?? null, filter.limit, filter.offset],
    );
    return res.rows.map((r) => ({
      ...toBase(r),
      criticalFindings: Number(r.open_findings),
      pendingProposals: Number(r.pending_proposals),
    }));
  }

  async listIds(): Promise<string[]> {
    return (
      await this.db.query<{ contract_id: string }>('SELECT contract_id FROM auditoria.contracts ORDER BY contract_id')
    ).rows.map((r) => r.contract_id);
  }
}
