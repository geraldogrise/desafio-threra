import { Inject, Injectable, Logger } from '@nestjs/common';
import { CircuitOpenError } from '../../../shared/resilience/resilience';
import { InvalidLlmOutputError, parseExtraction } from '../domain/extraction.schema';
import { groundEvents } from '../domain/grounding';
import { LLM_CLIENT, LlmPermanentError } from '../domain/llm-client.port';
import type { LlmClient } from '../domain/llm-client.port';
import { naturalKeyOf } from '../domain/proposal-mapper';
import {
  buildUserContent,
  LEGAL_EXTRACTION_PROMPT_VERSION,
  RESPONSE_SCHEMA,
  SYSTEM_INSTRUCTION,
} from '../prompts/legal-extraction.prompt';
import { EXTRACTION_STORE, InvocationOutcome } from './ports';
import type { ExtractionStore, LegalDocument } from './ports';

export const EXTRACTION_OPTIONS = Symbol('EXTRACTION_OPTIONS');
export interface ExtractionOptions {
  maxAttempts: number;
  retryBaseDelayMs: number;
  leaseMs: number;
  now?: () => Date;
}

export interface ExtractionRunSummary {
  claimed: number;
  extracted: number;
  cacheHits: number;
  proposals: number;
  discardedUngrounded: number;
  retryScheduled: number;
  failed: number;
  deferredCircuitOpen: number;
}

/**
 * Pipeline de extração incremental:
 *  1. só documentos novos/alterados (hash de conteúdo) entram na fila;
 *  2. cache por (hash, versão do prompt, modelo): conteúdo idêntico nunca é reenviado à IA;
 *  3. resposta validada por schema + ancoragem literal (anti-alucinação);
 *  4. resultado vira PROPOSTA pendente de revisão humana — nunca altera fatos diretamente;
 *  5. falhas: retry com backoff por documento, dead-letter (FAILED) e circuit breaker.
 */
@Injectable()
export class ExtractionService {
  private readonly logger = new Logger(ExtractionService.name);

  constructor(
    @Inject(EXTRACTION_STORE) private readonly store: ExtractionStore,
    @Inject(LLM_CLIENT) private readonly llm: LlmClient,
    @Inject(EXTRACTION_OPTIONS) private readonly opts: ExtractionOptions,
  ) {}

  async processPending(limit = 20): Promise<ExtractionRunSummary> {
    const summary: ExtractionRunSummary = {
      claimed: 0,
      extracted: 0,
      cacheHits: 0,
      proposals: 0,
      discardedUngrounded: 0,
      retryScheduled: 0,
      failed: 0,
      deferredCircuitOpen: 0,
    };
    const docs = await this.store.claimBatch(limit, this.opts.leaseMs);
    summary.claimed = docs.length;

    for (let i = 0; i < docs.length; i++) {
      const doc = docs[i];
      try {
        await this.processOne(doc, summary);
      } catch (err) {
        if (err instanceof CircuitOpenError) {
          // Circuito aberto: devolve este e os demais à fila sem consumir tentativas.
          for (const pending of docs.slice(i)) {
            await this.store.release(pending.documentId);
            summary.deferredCircuitOpen++;
          }
          await this.log(doc, 'CIRCUIT_OPEN', 0, null, err.message);
          this.logger.warn(`Circuit breaker aberto; ${docs.length - i} documento(s) adiados`);
          break;
        }
        await this.handleFailure(doc, err, summary);
      }
    }
    return summary;
  }

  private async processOne(doc: LegalDocument, summary: ExtractionRunSummary): Promise<void> {
    const started = Date.now();
    const cached = await this.store.findCached(doc.contentHash, LEGAL_EXTRACTION_PROMPT_VERSION, this.llm.model);
    let rawText: string;
    let usage: { in: number | null; out: number | null } = { in: null, out: null };

    if (cached) {
      rawText = JSON.stringify(cached);
    } else {
      const res = await this.llm.generate(
        { systemInstruction: SYSTEM_INSTRUCTION, userContent: buildUserContent(doc), responseSchema: RESPONSE_SCHEMA },
        new AbortController().signal,
      );
      rawText = res.text;
      usage = { in: res.inputTokens, out: res.outputTokens };
    }

    let parsed;
    try {
      parsed = parseExtraction(rawText);
    } catch (err) {
      await this.log(doc, 'INVALID_OUTPUT', Date.now() - started, usage, (err as Error).message);
      throw err;
    }
    const { grounded, ungrounded } = groundEvents(doc.content, parsed.accepted);
    if (!cached)
      await this.store.saveCache(doc.contentHash, LEGAL_EXTRACTION_PROMPT_VERSION, this.llm.model, {
        eventos: grounded,
      });

    const known = await this.store.existingNaturalKeys(doc.contractId);
    const drafts = grounded.map((event) => {
      const naturalKey = naturalKeyOf(doc.contractId, event);
      return {
        eventType: event.tipo,
        payload: { event, naturalKey, alreadyRegistered: known.has(naturalKey) },
        literalExcerpt: event.trecho_literal,
        confidence: event.confianca,
      };
    });
    const created = await this.store.completeWithProposals(doc, drafts, {
      promptVersion: LEGAL_EXTRACTION_PROMPT_VERSION,
      model: this.llm.model,
    });

    const notes = [
      ...parsed.rejected.map((r) => `inválido: ${r.reason}`),
      ...ungrounded.map((e) => `sem ancoragem literal: ${e.tipo}`),
    ];
    await this.log(
      doc,
      cached ? 'CACHE_HIT' : 'SUCCESS',
      Date.now() - started,
      usage,
      notes.length ? notes.join(' | ') : null,
    );

    summary.extracted++;
    if (cached) summary.cacheHits++;
    summary.proposals += created;
    summary.discardedUngrounded += ungrounded.length + parsed.rejected.length;
  }

  private async handleFailure(doc: LegalDocument, err: unknown, summary: ExtractionRunSummary): Promise<void> {
    const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    if (!(err instanceof InvalidLlmOutputError)) await this.log(doc, 'FAILURE', 0, null, message);

    const exhausted = doc.attempts + 1 >= this.opts.maxAttempts;
    if (err instanceof LlmPermanentError || exhausted) {
      await this.store.markFailed(doc.documentId, message);
      summary.failed++;
      this.logger.error(`Documento ${doc.documentId} movido para FAILED (dead-letter): ${message}`);
      return;
    }
    const now = (this.opts.now ?? (() => new Date()))();
    const delay = this.opts.retryBaseDelayMs * 2 ** doc.attempts;
    await this.store.scheduleRetry(doc.documentId, message, new Date(now.getTime() + delay));
    summary.retryScheduled++;
  }

  private log(
    doc: LegalDocument,
    outcome: InvocationOutcome,
    latencyMs: number,
    usage: { in: number | null; out: number | null } | null,
    error: string | null,
  ) {
    return this.store.logInvocation({
      documentId: doc.documentId,
      provider: this.llm.provider,
      model: this.llm.model,
      promptVersion: LEGAL_EXTRACTION_PROMPT_VERSION,
      outcome,
      latencyMs,
      inputTokens: usage?.in ?? null,
      outputTokens: usage?.out ?? null,
      error,
    });
  }
}
