import { IsoDates } from '../../../shared/domain/iso-date';
import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors/domain-errors';
import { NewContractEvent, NewLpuPrice } from '../domain/proposal-mapper';
import { ContractChangeListener, ProposalRecord, ReviewStore, ReviewTx } from './ports';
import { ReviewService } from './review.service';

/** Fake transacional: aplica mudanças só no commit; serializa transações como o FOR UPDATE. */
class FakeReviewStore implements ReviewStore {
  proposals = new Map<string, ProposalRecord & { finalPayload?: unknown; reason?: string | null }>();
  events = new Map<string, NewContractEvent>();
  lpus = new Map<string, NewLpuPrice>();
  private chain: Promise<unknown> = Promise.resolve();

  transaction<T>(fn: (tx: ReviewTx) => Promise<T>): Promise<T> {
    const run = async () => {
      const staged: Array<() => void> = [];
      const pendingKeys = new Set<string>();
      const tx: ReviewTx = {
        lockProposal: async (id) => (this.proposals.has(id) ? { ...this.proposals.get(id)! } : null),
        insertEvent: async (e) => {
          if (this.events.has(e.naturalKey) || pendingKeys.has(e.naturalKey)) return null;
          pendingKeys.add(e.naturalKey);
          staged.push(() => this.events.set(e.naturalKey, e));
          return `ev-${this.events.size + 1}`;
        },
        insertLpu: async (l) => {
          if (this.lpus.has(l.naturalKey)) return null;
          staged.push(() => this.lpus.set(l.naturalKey, l));
          return `lpu-${this.lpus.size + 1}`;
        },
        markReviewed: async (i) => {
          staged.push(() =>
            Object.assign(this.proposals.get(i.proposalId)!, {
              status: i.status,
              reviewer: i.reviewer,
              finalPayload: i.finalPayload,
              reason: i.reason,
            }),
          );
        },
      };
      const out = await fn(tx);
      staged.forEach((s) => s());
      return out;
    };
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => undefined);
    return p;
  }
}

const listener: ContractChangeListener & { calls: string[] } = {
  calls: [],
  async onContractFactsChanged(c) {
    this.calls.push(c);
  },
};

function seed(store: FakeReviewStore, id: string, event: ProposalRecord['payload']['event']) {
  store.proposals.set(id, {
    proposalId: id,
    contractId: 'CT-1',
    documentId: 'D1',
    documentDate: IsoDates.fromIso('2025-01-15'),
    eventType: event.tipo,
    payload: { event, naturalKey: 'n/a', alreadyRegistered: false },
    status: 'PENDING_REVIEW',
    reviewer: null,
  });
}

const suspensao = {
  tipo: 'SUSPENSAO' as const,
  data_inicio: '2024-04-01',
  data_fim: '2024-04-15',
  trecho_literal: 'suspenso de 01/04/2024 a 15/04/2024',
  confianca: 0.9,
};
const reajuste = {
  tipo: 'REAJUSTE_LPU' as const,
  numero_aditivo: 3,
  cd_item_servico: 'LIMP-01',
  vl_unitario: '115',
  data_inicio_vigencia: '2024-10-01',
  trecho_literal: 'reajustado o item LIMP-01',
  confianca: 0.9,
};

describe('ReviewService (validação humana)', () => {
  let store: FakeReviewStore;
  let svc: ReviewService;
  beforeEach(() => {
    store = new FakeReviewStore();
    listener.calls = [];
    svc = new ReviewService(store, listener);
  });

  it('aprovação materializa o fato com proveniência e dispara reauditoria', async () => {
    seed(store, 'P1', suspensao);
    const r = await svc.approve({ proposalId: 'P1', reviewer: 'ana' });
    expect(r).toMatchObject({
      status: 'APPROVED',
      appliedRefs: { kind: 'EVENT', naturalKey: 'SUSPENSAO:CT-1:2024-04-01:2024-04-15' },
    });
    expect(store.events.size).toBe(1);
    expect(listener.calls).toEqual(['CT-1']);
  });

  it('reajuste de LPU aprovado vira nova versão de preço', async () => {
    seed(store, 'P1', reajuste);
    const r = await svc.approve({ proposalId: 'P1', reviewer: 'ana' });
    expect(r.appliedRefs!.kind).toBe('LPU');
    expect([...store.lpus.values()][0]).toMatchObject({
      itemCode: 'LIMP-01',
      unitPrice: '115',
      validFrom: '2024-10-01',
      aditivoNumber: 3,
    });
  });

  it('revisor corrige a data extraída; correção é validada e registrada', async () => {
    seed(store, 'P1', suspensao);
    const r = await svc.approve({ proposalId: 'P1', reviewer: 'ana', corrections: { data_fim: '2024-04-20' } });
    expect(r.corrected).toBe(true);
    expect([...store.events.values()][0].effectiveTo).toBe('2024-04-20');
    expect(store.proposals.get('P1')!.finalPayload).toMatchObject({ corrections: { data_fim: '2024-04-20' } });
  });

  it('correções inválidas ou troca de tipo são recusadas', async () => {
    seed(store, 'P1', suspensao);
    await expect(
      svc.approve({ proposalId: 'P1', reviewer: 'ana', corrections: { data_fim: '2024-03-01' } }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      svc.approve({ proposalId: 'P1', reviewer: 'ana', corrections: { tipo: 'PRORROGACAO' } }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(store.proposals.get('P1')!.status).toBe('PENDING_REVIEW');
  });

  it('aprovações concorrentes da mesma proposta: exatamente uma vence', async () => {
    seed(store, 'P1', suspensao);
    const results = await Promise.allSettled(
      [1, 2, 3, 4, 5].map((i) => svc.approve({ proposalId: 'P1', reviewer: `rev-${i}` })),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected' && r.reason instanceof ConflictError)).toHaveLength(4);
    expect(store.events.size).toBe(1);
  });

  it('fato duplicado (mesma chave natural de outra proposta) é barrado', async () => {
    seed(store, 'P1', suspensao);
    seed(store, 'P2', { ...suspensao, trecho_literal: 'outro documento: suspenso de 01/04/2024 a 15/04/2024' });
    await svc.approve({ proposalId: 'P1', reviewer: 'ana' });
    await expect(svc.approve({ proposalId: 'P2', reviewer: 'ana' })).rejects.toThrow(/DUPLICADO/);
    expect(store.proposals.get('P2')!.status).toBe('PENDING_REVIEW');
  });

  it('rejeição exige motivo estruturado e não altera fatos', async () => {
    seed(store, 'P1', suspensao);
    await expect(
      svc.reject({ proposalId: 'P1', reviewer: 'ana', reasonCode: 'QUALQUER' as never }),
    ).rejects.toBeInstanceOf(ValidationError);
    const r = await svc.reject({
      proposalId: 'P1',
      reviewer: 'ana',
      reasonCode: 'DATA_INCORRETA',
      comment: 'ofício cita outra data',
    });
    expect(r.status).toBe('REJECTED');
    expect(store.proposals.get('P1')!.reason).toBe('DATA_INCORRETA: ofício cita outra data');
    expect(store.events.size).toBe(0);
    expect(listener.calls).toEqual([]);
  });

  it('proposta inexistente', async () => {
    await expect(svc.approve({ proposalId: 'X', reviewer: 'ana' })).rejects.toBeInstanceOf(NotFoundError);
  });
});
