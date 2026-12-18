import { Logger } from '@nestjs/common';
import { CircuitBreaker, retry, TimeoutError, withTimeout } from '../../../shared/resilience/resilience';
import { LlmClient, LlmRequest, LlmResponse, LlmTransientError } from '../domain/llm-client.port';

export interface ResilienceConfig {
  timeoutMs: number;
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  circuitFailureThreshold: number;
  circuitCooldownMs: number;
}

/** Decorator: circuit breaker -> retry com backoff/jitter -> timeout com abort. */
export class ResilientLlmClient implements LlmClient {
  private readonly logger = new Logger(ResilientLlmClient.name);
  readonly breaker: CircuitBreaker;

  constructor(
    private readonly inner: LlmClient,
    private readonly cfg: ResilienceConfig,
  ) {
    this.breaker = new CircuitBreaker({
      failureThreshold: cfg.circuitFailureThreshold,
      cooldownMs: cfg.circuitCooldownMs,
    });
  }

  get provider(): string {
    return this.inner.provider;
  }

  get model(): string {
    return this.inner.model;
  }

  generate(req: LlmRequest): Promise<LlmResponse> {
    return this.breaker.execute(() =>
      retry(() => withTimeout((signal) => this.inner.generate(req, signal), this.cfg.timeoutMs), {
        maxRetries: this.cfg.maxRetries,
        baseDelayMs: this.cfg.baseDelayMs,
        maxDelayMs: this.cfg.maxDelayMs,
        isRetryable: (e) => e instanceof LlmTransientError || e instanceof TimeoutError,
        onRetry: (e, attempt, delay) =>
          this.logger.warn(`IA falhou (${(e as Error).message}); tentativa ${attempt} em ${delay}ms`),
      }),
    );
  }
}
