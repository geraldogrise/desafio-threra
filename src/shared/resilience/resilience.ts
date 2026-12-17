/**
 * Primitivas de resiliência para integrações externas (IA). Sem dependências e com
 * relógio/sleep injetáveis para testes determinísticos.
 */

export class TimeoutError extends Error {
  constructor(ms: number) {
    super(`Operação excedeu ${ms}ms`);
    this.name = 'TimeoutError';
  }
}

export class CircuitOpenError extends Error {
  constructor(readonly retryAt: number) {
    super('Circuit breaker aberto: integração temporariamente desabilitada');
    this.name = 'CircuitOpenError';
  }
}

/** Executa `fn` com AbortSignal; aborta e rejeita com TimeoutError após `ms`. */
export async function withTimeout<T>(fn: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new TimeoutError(ms));
    }, ms);
  });
  try {
    return await Promise.race([fn(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export interface RetryOptions {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  isRetryable: (err: unknown) => boolean;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  onRetry?: (err: unknown, attempt: number, delayMs: number) => void;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Retry com backoff exponencial e "full jitter" (evita thundering herd na API). */
export async function retry<T>(fn: (attempt: number) => Promise<T>, opts: RetryOptions): Promise<T> {
  const sleep = opts.sleep ?? defaultSleep;
  const random = opts.random ?? Math.random;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (attempt >= opts.maxRetries || !opts.isRetryable(err)) throw err;
      const cap = Math.min(opts.maxDelayMs, opts.baseDelayMs * 2 ** attempt);
      const delay = Math.floor(random() * cap);
      opts.onRetry?.(err, attempt + 1, delay);
      await sleep(delay);
    }
  }
}

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitBreakerOptions {
  failureThreshold: number;
  cooldownMs: number;
  now?: () => number;
}

/**
 * Circuit breaker clássico: após N falhas consecutivas abre por `cooldownMs`;
 * depois deixa passar UMA chamada de prova (HALF_OPEN) e fecha se ela tiver sucesso.
 */
export class CircuitBreaker {
  private state: CircuitState = 'CLOSED';
  private failures = 0;
  private openedAt = 0;
  private probeInFlight = false;
  private readonly now: () => number;

  constructor(private readonly opts: CircuitBreakerOptions) {
    this.now = opts.now ?? Date.now;
  }

  get currentState(): CircuitState {
    if (this.state === 'OPEN' && this.now() - this.openedAt >= this.opts.cooldownMs) return 'HALF_OPEN';
    return this.state;
  }

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    const state = this.currentState;
    if (state === 'OPEN') throw new CircuitOpenError(this.openedAt + this.opts.cooldownMs);
    if (state === 'HALF_OPEN') {
      if (this.probeInFlight) throw new CircuitOpenError(this.now() + this.opts.cooldownMs);
      this.probeInFlight = true;
    }
    try {
      const result = await fn();
      this.state = 'CLOSED';
      this.failures = 0;
      return result;
    } catch (err) {
      this.failures += 1;
      if (state === 'HALF_OPEN' || this.failures >= this.opts.failureThreshold) {
        this.state = 'OPEN';
        this.openedAt = this.now();
      }
      throw err;
    } finally {
      if (state === 'HALF_OPEN') this.probeInFlight = false;
    }
  }
}
