import { IsoDate } from '../../../shared/domain/iso-date';
import { ExtractedEvent, ExtractedEventType } from '../domain/extraction.schema';
import { NewContractEvent, NewLpuPrice } from '../domain/proposal-mapper';

export interface LegalDocument {
  documentId: string;
  contractId: string;
  sourceKind: 'GED' | 'OBS_JURIDICA';
  sourceRef: string;
  documentType: string;
  fileName: string | null;
  content: string;
  contentHash: string;
  /** Data do instrumento (upload no GED / data da sincronização da observação). */
  documentDate: IsoDate;
  attempts: number;
}

export interface ProposalPayload {
  event: ExtractedEvent;
  naturalKey: string;
  /** Dica determinística ao revisor: o fato já existe (ex.: aditivo vindo de coluna fixa). */
  alreadyRegistered: boolean;
}

export interface ProposalDraft {
  eventType: ExtractedEventType;
  payload: ProposalPayload;
  literalExcerpt: string;
  confidence: number;
}

export type InvocationOutcome = 'SUCCESS' | 'CACHE_HIT' | 'FAILURE' | 'INVALID_OUTPUT' | 'CIRCUIT_OPEN';

export interface InvocationLog {
  documentId: string;
  provider: string;
  model: string;
  promptVersion: string;
  outcome: InvocationOutcome;
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  error: string | null;
}

export interface ExtractionStore {
  /** Reivindica documentos pendentes com lease (FOR UPDATE SKIP LOCKED): seguro para N workers. */
  claimBatch(limit: number, leaseMs: number): Promise<LegalDocument[]>;
  findCached(contentHash: string, promptVersion: string, model: string): Promise<unknown>;
  saveCache(contentHash: string, promptVersion: string, model: string, output: unknown): Promise<void>;
  existingNaturalKeys(contractId: string): Promise<Set<string>>;
  completeWithProposals(
    doc: LegalDocument,
    drafts: ProposalDraft[],
    meta: { promptVersion: string; model: string },
  ): Promise<number>;
  scheduleRetry(documentId: string, error: string, nextAttemptAt: Date): Promise<void>;
  markFailed(documentId: string, error: string): Promise<void>;
  release(documentId: string): Promise<void>;
  logInvocation(entry: InvocationLog): Promise<void>;
}
export const EXTRACTION_STORE = Symbol('EXTRACTION_STORE');

export type ProposalStatus = 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED';

export interface ProposalRecord {
  proposalId: string;
  contractId: string;
  documentId: string;
  documentDate: IsoDate;
  eventType: ExtractedEventType;
  payload: ProposalPayload;
  status: ProposalStatus;
  reviewer: string | null;
}

export interface ReviewTx {
  lockProposal(proposalId: string): Promise<ProposalRecord | null>;
  insertEvent(event: NewContractEvent, sourceRef: string): Promise<string | null>;
  insertLpu(lpu: NewLpuPrice, sourceRef: string): Promise<string | null>;
  markReviewed(input: {
    proposalId: string;
    status: 'APPROVED' | 'REJECTED';
    reviewer: string;
    reason: string | null;
    finalPayload: unknown;
    appliedRefs: unknown;
  }): Promise<void>;
}

export interface ReviewStore {
  transaction<T>(fn: (tx: ReviewTx) => Promise<T>): Promise<T>;
}
export const REVIEW_STORE = Symbol('REVIEW_STORE');

export { CONTRACT_CHANGE_LISTENER } from '../../contracts/application/contract-change.listener';
export type { ContractChangeListener } from '../../contracts/application/contract-change.listener';
