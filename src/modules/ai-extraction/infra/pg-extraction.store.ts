import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DatabaseService } from '../../../infra/database/database.service';
import { IsoDate } from '../../../shared/domain/iso-date';
import { BUSINESS_TZ } from '../../ingestion/legal-documents.writer';
import { NewContractEvent, NewLpuPrice } from '../domain/proposal-mapper';
import {
  ExtractionStore,
  InvocationLog,
  LegalDocument,
  ProposalDraft,
  ProposalRecord,
  ReviewStore,
  ReviewTx,
} from '../application/ports';

interface ProposalRow {
  proposal_id: string;
  contract_id: string;
  document_id: string;
  document_date: ProposalRecord['documentDate'];
  event_type: ProposalRecord['eventType'];
  payload: ProposalRecord['payload'];
  status: ProposalRecord['status'];
  reviewer: string | null;
}

const docColumns = `document_id, contract_id, source_kind, source_ref, document_type, file_name, content, content_hash, attempts,
  to_char((uploaded_at AT TIME ZONE '${BUSINESS_TZ}')::date, 'YYYY-MM-DD') AS document_date`;

function toDoc(r: Record<string, unknown>): LegalDocument {
  return {
    documentId: String(r.document_id),
    contractId: String(r.contract_id),
    sourceKind: r.source_kind as LegalDocument['sourceKind'],
    sourceRef: String(r.source_ref),
    documentType: String(r.document_type),
    fileName: (r.file_name as string) ?? null,
    content: String(r.content),
    contentHash: String(r.content_hash),
    documentDate: r.document_date as IsoDate,
    attempts: Number(r.attempts),
  };
}

@Injectable()
export class PgExtractionStore implements ExtractionStore {
  constructor(private readonly db: DatabaseService) {}

  async claimBatch(limit: number, leaseMs: number): Promise<LegalDocument[]> {
    const res = await this.db.query(
      `UPDATE auditoria.legal_documents d
          SET status = 'PROCESSING', locked_until = now() + ($2 || ' milliseconds')::interval
        WHERE d.document_id IN (
          SELECT document_id FROM auditoria.legal_documents
           WHERE (status IN ('PENDING','RETRY') AND next_attempt_at <= now())
              OR (status = 'PROCESSING' AND locked_until < now())          -- lease expirado (worker caiu)
           ORDER BY next_attempt_at, document_id
           LIMIT $1
           FOR UPDATE SKIP LOCKED)
        RETURNING ${docColumns}`,
      [limit, String(leaseMs)],
    );
    return res.rows.map(toDoc).sort((a, b) => Number(a.documentId) - Number(b.documentId));
  }

  async findCached(contentHash: string, promptVersion: string, model: string): Promise<unknown> {
    const res = await this.db.query(
      `SELECT output FROM auditoria.extraction_cache WHERE content_hash = $1 AND prompt_version = $2 AND model = $3`,
      [contentHash, promptVersion, model],
    );
    return res.rows[0]?.output ?? null;
  }

  async saveCache(contentHash: string, promptVersion: string, model: string, output: unknown): Promise<void> {
    await this.db.query(
      `INSERT INTO auditoria.extraction_cache (content_hash, prompt_version, model, output) VALUES ($1,$2,$3,$4)
       ON CONFLICT DO NOTHING`,
      [contentHash, promptVersion, model, JSON.stringify(output)],
    );
  }

  async existingNaturalKeys(contractId: string): Promise<Set<string>> {
    const res = await this.db.query<{ k: string }>(
      `SELECT natural_key AS k FROM auditoria.contract_events WHERE contract_id = $1 AND superseded_at IS NULL
       UNION ALL
       SELECT 'LPU:' || contract_id || ':' || item_code || ':' || valid_from || ':' || to_char(unit_price, 'FM9999999999990.0000')
         FROM auditoria.lpu_prices WHERE contract_id = $1`,
      [contractId],
    );
    return new Set(res.rows.map((r) => r.k));
  }

  async completeWithProposals(
    doc: LegalDocument,
    drafts: ProposalDraft[],
    meta: { promptVersion: string; model: string },
  ): Promise<number> {
    return this.db.transaction(async (tx) => {
      let created = 0;
      for (const d of drafts) {
        const r = await tx.query(
          `INSERT INTO auditoria.extraction_proposals
             (document_id, contract_id, event_type, payload, literal_excerpt, confidence, prompt_version, model)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT (document_id, event_type, literal_excerpt) DO NOTHING`,
          [
            doc.documentId,
            doc.contractId,
            d.eventType,
            JSON.stringify(d.payload),
            d.literalExcerpt,
            d.confidence,
            meta.promptVersion,
            meta.model,
          ],
        );
        created += r.rowCount ?? 0;
      }
      await tx.query(
        `UPDATE auditoria.legal_documents SET status = 'EXTRACTED', locked_until = NULL, last_error = NULL WHERE document_id = $1`,
        [doc.documentId],
      );
      return created;
    });
  }

  async scheduleRetry(documentId: string, error: string, nextAttemptAt: Date): Promise<void> {
    await this.db.query(
      `UPDATE auditoria.legal_documents SET status = 'RETRY', attempts = attempts + 1, last_error = $2,
              next_attempt_at = $3, locked_until = NULL WHERE document_id = $1`,
      [documentId, error.slice(0, 2000), nextAttemptAt],
    );
  }

  async markFailed(documentId: string, error: string): Promise<void> {
    await this.db.query(
      `UPDATE auditoria.legal_documents SET status = 'FAILED', attempts = attempts + 1, last_error = $2, locked_until = NULL
        WHERE document_id = $1`,
      [documentId, error.slice(0, 2000)],
    );
  }

  async release(documentId: string): Promise<void> {
    await this.db.query(
      `UPDATE auditoria.legal_documents SET status = 'PENDING', locked_until = NULL WHERE document_id = $1`,
      [documentId],
    );
  }

  async logInvocation(e: InvocationLog): Promise<void> {
    await this.db.query(
      `INSERT INTO auditoria.ai_invocations
         (document_id, provider, model, prompt_version, outcome, latency_ms, input_tokens, output_tokens, error)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        e.documentId,
        e.provider,
        e.model,
        e.promptVersion,
        e.outcome,
        e.latencyMs,
        e.inputTokens,
        e.outputTokens,
        e.error?.slice(0, 2000) ?? null,
      ],
    );
  }

  // ---- consultas para a API
  async listDocuments(status?: string) {
    return (
      await this.db.query(
        `SELECT document_id, contract_id, source_kind, source_ref, document_type, file_name, content_hash, status,
                attempts, next_attempt_at, last_error, uploaded_at
           FROM auditoria.legal_documents WHERE ($1::text IS NULL OR status = $1) ORDER BY document_id`,
        [status ?? null],
      )
    ).rows;
  }

  async requeue(documentId: string): Promise<boolean> {
    const r = await this.db.query(
      `UPDATE auditoria.legal_documents SET status = 'PENDING', attempts = 0, next_attempt_at = now(), last_error = NULL
        WHERE document_id = $1 AND status IN ('FAILED','RETRY')`,
      [documentId],
    );
    return (r.rowCount ?? 0) > 0;
  }

  async listProposals(filter: { status?: string; contractId?: string }) {
    return (
      await this.db.query(
        `SELECT p.proposal_id, p.contract_id, p.event_type, p.payload, p.literal_excerpt, p.confidence, p.status,
                p.reviewer, p.reviewed_at, p.review_reason, p.final_payload, p.applied_refs, p.prompt_version, p.model,
                p.created_at, d.document_id, d.source_kind, d.source_ref, d.document_type, d.file_name
           FROM auditoria.extraction_proposals p JOIN auditoria.legal_documents d USING (document_id)
          WHERE ($1::text IS NULL OR p.status = $1) AND ($2::text IS NULL OR p.contract_id = $2)
          ORDER BY p.contract_id, p.proposal_id`,
        [filter.status ?? null, filter.contractId ?? null],
      )
    ).rows;
  }

  async usage() {
    return (
      await this.db.query(
        `SELECT provider, model, prompt_version, outcome, count(*)::int AS calls,
                coalesce(sum(input_tokens),0)::int AS input_tokens, coalesce(sum(output_tokens),0)::int AS output_tokens,
                round(avg(latency_ms))::int AS avg_latency_ms
           FROM auditoria.ai_invocations GROUP BY 1,2,3,4 ORDER BY 1,2,3,4`,
      )
    ).rows;
  }
}

class PgReviewTx implements ReviewTx {
  constructor(private readonly tx: PoolClient) {}

  async lockProposal(proposalId: string): Promise<ProposalRecord | null> {
    const res = await this.tx.query<ProposalRow>(
      `SELECT p.proposal_id, p.contract_id, p.document_id, p.event_type, p.payload, p.status, p.reviewer,
              to_char((d.uploaded_at AT TIME ZONE '${BUSINESS_TZ}')::date, 'YYYY-MM-DD') AS document_date
         FROM auditoria.extraction_proposals p JOIN auditoria.legal_documents d USING (document_id)
        WHERE p.proposal_id = $1
        FOR UPDATE OF p`,
      [proposalId],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      proposalId: String(r.proposal_id),
      contractId: r.contract_id,
      documentId: String(r.document_id),
      documentDate: r.document_date,
      eventType: r.event_type,
      payload: r.payload,
      status: r.status,
      reviewer: r.reviewer,
    };
  }

  async insertEvent(e: NewContractEvent, sourceRef: string): Promise<string | null> {
    const res = await this.tx.query<{ event_id: string }>(
      `INSERT INTO auditoria.contract_events
         (contract_id, event_type, effective_from, effective_to, amount, new_end_date, aditivo_number,
          natural_key, source_kind, source_ref, literal_clause)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'APPROVED_EXTRACTION',$9,$10)
       ON CONFLICT DO NOTHING
       RETURNING event_id`,
      [
        e.contractId,
        e.type,
        e.effectiveFrom,
        e.effectiveTo,
        e.amount,
        e.newEndDate,
        e.aditivoNumber,
        e.naturalKey,
        sourceRef,
        e.literalClause,
      ],
    );
    return res.rows[0]?.event_id ?? null;
  }

  async insertLpu(l: NewLpuPrice, sourceRef: string): Promise<string | null> {
    const dup = await this.tx.query(
      `SELECT 1 FROM auditoria.lpu_prices WHERE contract_id = $1 AND item_code = $2 AND valid_from = $3 AND unit_price = $4`,
      [l.contractId, l.itemCode, l.validFrom, l.unitPrice],
    );
    if (dup.rowCount) return null;
    const res = await this.tx.query<{ lpu_price_id: string }>(
      `INSERT INTO auditoria.lpu_prices (contract_id, item_code, unit_price, valid_from, valid_to_declared, aditivo_number, source_kind, source_ref)
       VALUES ($1,$2,$3,$4,$5,$6,'APPROVED_EXTRACTION',$7)
       ON CONFLICT (source_ref) DO NOTHING RETURNING lpu_price_id`,
      [l.contractId, l.itemCode, l.unitPrice, l.validFrom, l.validToDeclared, l.aditivoNumber, sourceRef],
    );
    return res.rows[0]?.lpu_price_id ?? null;
  }

  async markReviewed(i: Parameters<ReviewTx['markReviewed']>[0]): Promise<void> {
    await this.tx.query(
      `UPDATE auditoria.extraction_proposals
          SET status = $2, reviewer = $3, reviewed_at = now(), review_reason = $4, final_payload = $5, applied_refs = $6
        WHERE proposal_id = $1`,
      [
        i.proposalId,
        i.status,
        i.reviewer,
        i.reason,
        i.finalPayload === null ? null : JSON.stringify(i.finalPayload),
        i.appliedRefs === null ? null : JSON.stringify(i.appliedRefs),
      ],
    );
  }
}

@Injectable()
export class PgReviewStore implements ReviewStore {
  constructor(private readonly db: DatabaseService) {}

  transaction<T>(fn: (tx: ReviewTx) => Promise<T>): Promise<T> {
    return this.db.transaction((client) => fn(new PgReviewTx(client)));
  }
}
