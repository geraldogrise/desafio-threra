import { CircuitBreaker, CircuitOpenError, retry, TimeoutError, withTimeout } from './resilience';

class Transient extends Error {}
class Permanent extends Error {}
const noSleep = async () => undefined;

describe('retry', () => {
  it('repete erros transitórios até o sucesso com backoff exponencial limitado', async () => {
    const delays: number[] = [];
    let calls = 0;
    const result = await retry(
      async () => {
        calls++;
        if (calls < 3) throw new Transient();
        return 'ok';
      },
      {
        maxRetries: 5,
        baseDelayMs: 100,
        maxDelayMs: 150,
        isRetryable: (e) => e instanceof Transient,
        sleep: noSleep,
        random: () => 0.999,
        onRetry: (_e, _a, ms) => delays.push(ms),
      },
    );
    expect(result).toBe('ok');
    expect(calls).toBe(3);
    expect(delays).toEqual([99, 149]); // 100*2^0, min(150, 100*2^1)
  });

  it('não repete erros permanentes', async () => {
    let calls = 0;
    await expect(
      retry(
        async () => {
          calls++;
          throw new Permanent('400');
        },
        { maxRetries: 5, baseDelayMs: 1, maxDelayMs: 1, isRetryable: (e) => e instanceof Transient, sleep: noSleep },
      ),
    ).rejects.toBeInstanceOf(Permanent);
    expect(calls).toBe(1);
  });

  it('desiste após maxRetries', async () => {
    let calls = 0;
    await expect(
      retry(
        async () => {
          calls++;
          throw new Transient();
        },
        { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 1, isRetryable: () => true, sleep: noSleep },
      ),
    ).rejects.toBeInstanceOf(Transient);
    expect(calls).toBe(3);
  });
});

describe('withTimeout', () => {
  it('aborta a operação lenta e sinaliza o AbortSignal', async () => {
    let aborted = false;
    await expect(
      withTimeout(
        (signal) =>
          new Promise((resolve) => {
            signal.addEventListener('abort', () => (aborted = true));
            setTimeout(resolve, 1000);
          }),
        20,
      ),
    ).rejects.toBeInstanceOf(TimeoutError);
    expect(aborted).toBe(true);
  });

  it('retorna o valor quando dentro do prazo', async () => {
    await expect(withTimeout(async () => 42, 1000)).resolves.toBe(42);
  });
});

describe('CircuitBreaker', () => {
  it('abre após N falhas, rejeita rápido, e fecha após prova bem-sucedida', async () => {
    let now = 0;
    const cb = new CircuitBreaker({ failureThreshold: 2, cooldownMs: 1000, now: () => now });
    const fail = () =>
      cb.execute(async () => {
        throw new Error('x');
      });

    await expect(fail()).rejects.toThrow('x');
    expect(cb.currentState).toBe('CLOSED');
    await expect(fail()).rejects.toThrow('x');
    expect(cb.currentState).toBe('OPEN');

    let called = false;
    await expect(
      cb.execute(async () => {
        called = true;
      }),
    ).rejects.toBeInstanceOf(CircuitOpenError);
    expect(called).toBe(false);

    now = 1000;
    expect(cb.currentState).toBe('HALF_OPEN');
    await expect(cb.execute(async () => 'ok')).resolves.toBe('ok');
    expect(cb.currentState).toBe('CLOSED');
  });

  it('falha na prova HALF_OPEN reabre o circuito', async () => {
    let now = 0;
    const cb = new CircuitBreaker({ failureThreshold: 1, cooldownMs: 100, now: () => now });
    await expect(
      cb.execute(async () => {
        throw new Error('a');
      }),
    ).rejects.toThrow();
    now = 100;
    await expect(
      cb.execute(async () => {
        throw new Error('b');
      }),
    ).rejects.toThrow('b');
    expect(cb.currentState).toBe('OPEN');
  });

  it('permite apenas uma prova concorrente em HALF_OPEN', async () => {
    let now = 0;
    const cb = new CircuitBreaker({ failureThreshold: 1, cooldownMs: 100, now: () => now });
    await expect(
      cb.execute(async () => {
        throw new Error('a');
      }),
    ).rejects.toThrow();
    now = 100;
    let release!: () => void;
    const probe = cb.execute(() => new Promise<void>((r) => (release = r)));
    await expect(cb.execute(async () => 'second')).rejects.toBeInstanceOf(CircuitOpenError);
    release();
    await probe;
    expect(cb.currentState).toBe('CLOSED');
  });
});
