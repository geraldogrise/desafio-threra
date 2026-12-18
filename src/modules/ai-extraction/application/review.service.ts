import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors/domain-errors';
import { ExtractedEvent, schemaByType } from '../domain/extraction.schema';
import { toFact } from '../domain/proposal-mapper';
import { CONTRACT_CHANGE_LISTENER, REVIEW_STORE } from './ports';
import type { ContractChangeListener, ReviewStore } from './ports';

export const REJECTION_REASONS = [
  'TEXTO_NAO_SUSTENTA',
  'DATA_INCORRETA',
  'VALOR_INCORRETO',
  'DUPLICADO',
  'FORA_DE_ESCOPO',
  'OUTRO',
] as const;
export type RejectionReason = (typeof REJECTION_REASONS)[number];

export interface ApproveCommand {
  proposalId: string;
  reviewer: string;
  /** Correções do revisor sobre os campos extraídos (o tipo do evento não pode mudar). */
  corrections?: Record<string, unknown>;
  comment?: string;
}

export interface RejectCommand {
  proposalId: string;
  reviewer: string;
  reasonCode: RejectionReason;
  comment?: string;
}

export interface ReviewResult {
  proposalId: string;
  status: 'APPROVED' | 'REJECTED';
  appliedRefs?: { kind: 'EVENT' | 'LPU'; id: string; naturalKey: string };
  corrected?: boolean;
}

/**
 * Human-in-the-loop: somente aqui uma sugestão da IA se torna fato contratual.
 * Toda a operação é transacional e travada por proposta (SELECT ... FOR UPDATE),
 * impedindo dupla aprovação concorrente; fatos duplicados são barrados por chave natural.
 */
@Injectable()
export class ReviewService {
  private readonly logger = new Logger(ReviewService.name);

  constructor(
    @Inject(REVIEW_STORE) private readonly store: ReviewStore,
    @Inject(CONTRACT_CHANGE_LISTENER) private readonly listener: ContractChangeListener,
  ) {}

  async approve(cmd: ApproveCommand): Promise<ReviewResult> {
    const result = await this.store.transaction(async (tx) => {
      const p = await tx.lockProposal(cmd.proposalId);
      if (!p) throw new NotFoundError(`Proposta ${cmd.proposalId} não encontrada`);
      if (p.status !== 'PENDING_REVIEW')
        throw new ConflictError(`Proposta ${p.proposalId} já revisada (${p.status} por ${p.reviewer})`);

      const original = p.payload.event;
      const corrections = cmd.corrections ?? {};
      if ('tipo' in corrections && corrections.tipo !== original.tipo) {
        throw new ValidationError('O tipo do evento não pode ser alterado na revisão; rejeite e registre o correto.');
      }
      const parsed = schemaByType[original.tipo].safeParse({ ...original, ...corrections });
      if (!parsed.success) throw new ValidationError('Correções inválidas', parsed.error.issues);
      const finalEvent: ExtractedEvent = parsed.data;
      const corrected = Object.keys(corrections).length > 0;

      const fact = toFact(p.contractId, finalEvent, p.documentDate);
      const sourceRef = `PROPOSAL:${p.proposalId}`;
      const id =
        fact.kind === 'EVENT' ? await tx.insertEvent(fact.event, sourceRef) : await tx.insertLpu(fact.lpu, sourceRef);
      const naturalKey = fact.kind === 'EVENT' ? fact.event.naturalKey : fact.lpu.naturalKey;
      if (!id) {
        throw new ConflictError(
          `Fato já registrado para o contrato (${naturalKey}). Rejeite a proposta como DUPLICADO.`,
        );
      }
      const appliedRefs = { kind: fact.kind, id, naturalKey };
      await tx.markReviewed({
        proposalId: p.proposalId,
        status: 'APPROVED',
        reviewer: cmd.reviewer,
        reason: cmd.comment ?? null,
        finalPayload: { event: finalEvent, corrections: corrected ? corrections : null },
        appliedRefs,
      });
      return {
        contractId: p.contractId,
        out: { proposalId: p.proposalId, status: 'APPROVED' as const, appliedRefs, corrected },
      };
    });

    this.logger.log(`Proposta ${cmd.proposalId} aprovada por ${cmd.reviewer} -> ${result.out.appliedRefs.naturalKey}`);
    await this.listener.onContractFactsChanged(result.contractId, `proposta ${cmd.proposalId} aprovada`);
    return result.out;
  }

  async reject(cmd: RejectCommand): Promise<ReviewResult> {
    if (!REJECTION_REASONS.includes(cmd.reasonCode)) throw new ValidationError(`Motivo inválido: ${cmd.reasonCode}`);
    return this.store.transaction(async (tx) => {
      const p = await tx.lockProposal(cmd.proposalId);
      if (!p) throw new NotFoundError(`Proposta ${cmd.proposalId} não encontrada`);
      if (p.status !== 'PENDING_REVIEW')
        throw new ConflictError(`Proposta ${p.proposalId} já revisada (${p.status} por ${p.reviewer})`);
      await tx.markReviewed({
        proposalId: p.proposalId,
        status: 'REJECTED',
        reviewer: cmd.reviewer,
        reason: cmd.comment ? `${cmd.reasonCode}: ${cmd.comment}` : cmd.reasonCode,
        finalPayload: null,
        appliedRefs: null,
      });
      return { proposalId: p.proposalId, status: 'REJECTED' as const };
    });
  }
}
