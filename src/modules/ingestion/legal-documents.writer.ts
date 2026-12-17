import { Queryable } from '../../infra/database/database.service';
import { sha256 } from '../../shared/domain/hash';

export const BUSINESS_TZ = 'America/Sao_Paulo';

export interface LegalDocumentInput {
  contractId: string;
  sourceKind: 'GED' | 'OBS_JURIDICA';
  sourceRef: string;
  documentType: string;
  fileName: string | null;
  content: string;
  /** Timestamp sem fuso (horário de negócio) ou null = agora. */
  uploadedAt: string | null;
}

/**
 * Registra um instrumento jurídico com hash de conteúdo. Só conteúdo NOVO entra na fila
 * de extração (incremental). Uma nova versão do mesmo documento substitui a anterior e
 * cancela as propostas ainda pendentes dela.
 */
export async function registerLegalDocument(q: Queryable, doc: LegalDocumentInput): Promise<'NEW' | 'UNCHANGED'> {
  const hash = sha256(doc.content.normalize('NFC').trim());
  const ins = await q.query<{ document_id: string }>(
    `INSERT INTO auditoria.legal_documents
       (contract_id, source_kind, source_ref, document_type, file_name, content, content_hash, uploaded_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7, COALESCE($8::timestamp AT TIME ZONE '${BUSINESS_TZ}', now()))
     ON CONFLICT (source_kind, source_ref, content_hash) DO NOTHING
     RETURNING document_id`,
    [doc.contractId, doc.sourceKind, doc.sourceRef, doc.documentType, doc.fileName, doc.content, hash, doc.uploadedAt],
  );
  if (ins.rowCount === 0) return 'UNCHANGED';
  const newId = ins.rows[0].document_id;
  const superseded = await q.query<{ document_id: string }>(
    `UPDATE auditoria.legal_documents SET status = 'SUPERSEDED'
      WHERE source_kind = $1 AND source_ref = $2 AND document_id <> $3 AND status <> 'SUPERSEDED'
      RETURNING document_id`,
    [doc.sourceKind, doc.sourceRef, newId],
  );
  if (superseded.rowCount) {
    await q.query(
      `UPDATE auditoria.extraction_proposals
          SET status = 'REJECTED', reviewer = 'system', reviewed_at = now(),
              review_reason = 'SUPERSEDED: documento substituído por nova versão'
        WHERE document_id = ANY($1::bigint[]) AND status = 'PENDING_REVIEW'`,
      [superseded.rows.map((r) => r.document_id)],
    );
  }
  return 'NEW';
}
