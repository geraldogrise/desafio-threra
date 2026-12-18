import { IsoDates } from '../../../shared/domain/iso-date';
import { LlmClient, LlmPermanentError, LlmRequest, LlmResponse, LlmTransientError } from '../domain/llm-client.port';
import { MockLlmClient } from '../infra/mock-llm.client';
import { ResilientLlmClient } from '../infra/resilient-llm.client';
import { ExtractionService } from './extraction.service';
import { ExtractionStore, InvocationLog, LegalDocument, ProposalDraft } from './ports';

class FakeStore implements ExtractionStore {
  queue: LegalDocument[] = [];
  cache = new Map<string, unknown>();
  proposals: ProposalDraft[] = [];
  status = new Map<string, string>();
  invocations: InvocationLog[] = [];
  known = new Set<string>();

  async claimBatch(limit: number) {
    const batch = this.queue
      .filter((d) => ['PENDING', 'RETRY'].includes(this.status.get(d.documentId) ?? 'PENDING'))
      .slice(0, limit);
    batch.forEach((d) => this.status.set(d.documentId, 'PROCESSING'));
    return batch.map((d) => ({ ...d }));
  }
  async findCached(h: string, pv: string, m: string) {
    return this.cache.get(`${h}|${pv}|${m}`) ?? null;
  }
  async saveCache(h: string, pv: string, m: string, o: unknown) {
    this.cache.set(`${h}|${pv}|${m}`, o);
  }
  async existingNaturalKeys() {
    return this.known;
  }
  async completeWithProposals(doc: LegalDocument, drafts: ProposalDraft[]) {
    this.proposals.push(...drafts);
    this.status.set(doc.documentId, 'EXTRACTED');
    return drafts.length;
  }
  async scheduleRetry(id: string) {
    this.status.set(id, 'RETRY');
    const d = this.queue.find((x) => x.documentId === id)!;
    d.attempts++;
  }
  async markFailed(id: string) {
    this.status.set(id, 'FAILED');
  }
  async release(id: string) {
    this.status.set(id, 'PENDING');
  }
  async logInvocation(e: InvocationLog) {
    this.invocations.push(e);
  }
}

const SUSP = 'Contrato suspenso de 01/04/2024 a 15/04/2024 por determinação da fiscalização.';
const doc = (id: string, content = SUSP, hash = `h-${id}`): LegalDocument => ({
  documentId: id,
  contractId: 'CT-1',
  sourceKind: 'GED',
  sourceRef: `GED-${id}`,
  documentType: 'TERMO',
  fileName: null,
  content,
  contentHash: hash,
  documentDate: IsoDates.fromIso('2024-04-01'),
  attempts: 0,
});

class ScriptedLlm implements LlmClient {
  readonly provider = 'scripted';
  readonly model = 'scripted-1';
  calls = 0;
  constructor(private readonly script: Array<() => Promise<LlmResponse>>) {}
  generate(_req: LlmRequest): Promise<LlmResponse> {
    const step = this.script[Math.min(this.calls, this.script.length - 1)];
    this.calls++;
    return step();
  }
}
const ok = (text: string) => async (): Promise<LlmResponse> => ({
  text,
  model: 'scripted-1',
  inputTokens: 10,
  outputTokens: 5,
});
const opts = { maxAttempts: 3, retryBaseDelayMs: 1000, leaseMs: 60000, now: () => new Date('2025-01-01T00:00:00Z') };
const fastResilience = {
  timeoutMs: 1000,
  maxRetries: 2,
  baseDelayMs: 1,
  maxDelayMs: 2,
  circuitFailureThreshold: 3,
  circuitCooldownMs: 60000,
};

describe('ExtractionService', () => {
  it('gera propostas pendentes de revisão, ancoradas e marcadas com a versão do prompt', async () => {
    const store = new FakeStore();
    store.queue.push(doc('1'));
    const summary = await new ExtractionService(store, new MockLlmClient(), opts).processPending();
    expect(summary).toMatchObject({ claimed: 1, extracted: 1, proposals: 1, failed: 0 });
    expect(store.proposals[0]).toMatchObject({ eventType: 'SUSPENSAO', payload: { alreadyRegistered: false } });
    expect(store.invocations[0]).toMatchObject({ outcome: 'SUCCESS', promptVersion: 'legal-extraction/v1' });
  });

  it('FinOps: conteúdo idêntico (mesmo hash) usa cache e não chama a IA novamente', async () => {
    const store = new FakeStore();
    store.queue.push(doc('1', SUSP, 'same'), doc('2', SUSP, 'same'));
    const llm = new ScriptedLlm([
      ok(
        JSON.stringify({
          eventos: [
            {
              tipo: 'SUSPENSAO',
              data_inicio: '2024-04-01',
              data_fim: '2024-04-15',
              trecho_literal: 'suspenso de 01/04/2024 a 15/04/2024',
              confianca: 0.9,
            },
          ],
        }),
      ),
    ]);
    const s = await new ExtractionService(store, llm, opts).processPending();
    expect(llm.calls).toBe(1);
    expect(s).toMatchObject({ extracted: 2, cacheHits: 1, proposals: 2 });
    expect(store.invocations.map((i) => i.outcome)).toEqual(['SUCCESS', 'CACHE_HIT']);
  });

  it('marca como já registrado o fato que existe por chave natural (ex.: veio de coluna da origem)', async () => {
    const store = new FakeStore();
    store.known.add('SUSPENSAO:CT-1:2024-04-01:2024-04-15');
    store.queue.push(doc('1'));
    await new ExtractionService(store, new MockLlmClient(), opts).processPending();
    expect(store.proposals[0].payload.alreadyRegistered).toBe(true);
  });

  it('descarta eventos não ancorados no texto (alucinação) sem descartar os válidos', async () => {
    const store = new FakeStore();
    store.queue.push(doc('1'));
    const llm = new ScriptedLlm([
      ok(
        JSON.stringify({
          eventos: [
            {
              tipo: 'SUSPENSAO',
              data_inicio: '2024-04-01',
              data_fim: '2024-04-15',
              trecho_literal: 'suspenso de 01/04/2024 a 15/04/2024',
              confianca: 0.9,
            },
            {
              tipo: 'ENCERRAMENTO_ANTECIPADO',
              data_corte: '2024-12-31',
              trecho_literal: 'encerrado em 31/12/2024 por acordo',
              confianca: 0.7,
            },
          ],
        }),
      ),
    ]);
    const s = await new ExtractionService(store, llm, opts).processPending();
    expect(s).toMatchObject({ proposals: 1, discardedUngrounded: 1 });
    expect(store.invocations[0].error).toContain('sem ancoragem literal: ENCERRAMENTO_ANTECIPADO');
  });

  it('falha transitória: o cliente resiliente repete e o documento é extraído', async () => {
    const store = new FakeStore();
    store.queue.push(doc('1'));
    const inner = new ScriptedLlm([
      async () => {
        throw new LlmTransientError('429', 429);
      },
      async () => {
        throw new LlmTransientError('503', 503);
      },
      ok('{"eventos": []}'),
    ]);
    const s = await new ExtractionService(store, new ResilientLlmClient(inner, fastResilience), opts).processPending();
    expect(inner.calls).toBe(3);
    expect(s).toMatchObject({ extracted: 1, retryScheduled: 0 });
  });

  it('falhas persistentes: reagenda com backoff e, esgotadas as tentativas, vai para dead-letter', async () => {
    const store = new FakeStore();
    store.queue.push(doc('1'));
    const llm = new ScriptedLlm([
      async () => {
        throw new LlmTransientError('503', 503);
      },
    ]);
    const svc = new ExtractionService(store, llm, opts);
    expect((await svc.processPending()).retryScheduled).toBe(1);
    expect(store.status.get('1')).toBe('RETRY');
    await svc.processPending();
    expect(await svc.processPending()).toMatchObject({ failed: 1 });
    expect(store.status.get('1')).toBe('FAILED');
  });

  it('erro permanente (ex.: 400/permissão) vai direto para dead-letter', async () => {
    const store = new FakeStore();
    store.queue.push(doc('1'));
    const llm = new ScriptedLlm([
      async () => {
        throw new LlmPermanentError('403 permission denied', 403);
      },
    ]);
    expect(await new ExtractionService(store, llm, opts).processPending()).toMatchObject({ failed: 1 });
  });

  it('saída inválida (JSON quebrado) é registrada e reprocessada depois', async () => {
    const store = new FakeStore();
    store.queue.push(doc('1'));
    const s = await new ExtractionService(store, new ScriptedLlm([ok('{eventos: [')]), opts).processPending();
    expect(s.retryScheduled).toBe(1);
    expect(store.invocations.map((i) => i.outcome)).toEqual(['INVALID_OUTPUT']);
    expect(store.cache.size).toBe(0); // saída inválida nunca é cacheada
  });

  it('circuit breaker aberto: devolve o lote à fila sem consumir tentativas', async () => {
    const store = new FakeStore();
    store.queue.push(doc('1', SUSP, 'a'), doc('2', SUSP, 'b'), doc('3', SUSP, 'c'), doc('4', SUSP, 'd'));
    const inner = new ScriptedLlm([
      async () => {
        throw new LlmTransientError('503', 503);
      },
    ]);
    const resilient = new ResilientLlmClient(inner, { ...fastResilience, maxRetries: 0, circuitFailureThreshold: 2 });
    const s = await new ExtractionService(store, resilient, opts).processPending();
    expect(s).toMatchObject({ retryScheduled: 2, deferredCircuitOpen: 2 });
    expect(inner.calls).toBe(2);
    expect(store.queue.filter((d) => d.attempts === 0).map((d) => d.documentId)).toEqual(['3', '4']);
    expect(store.status.get('3')).toBe('PENDING');
  });
});
