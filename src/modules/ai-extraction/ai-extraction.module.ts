import { Logger, Module } from '@nestjs/common';
import { APP_CONFIG } from '../../config/app-config';
import type { AppConfig } from '../../config/app-config';
import { AuditModule } from '../audit/audit.module';
import { AuditService } from '../audit/application/audit.service';
import { ExtractionController } from './api/extraction.controller';
import { EXTRACTION_OPTIONS, ExtractionOptions, ExtractionService } from './application/extraction.service';
import { CONTRACT_CHANGE_LISTENER, EXTRACTION_STORE, REVIEW_STORE } from './application/ports';
import { ReviewService } from './application/review.service';
import { LLM_CLIENT, LlmClient } from './domain/llm-client.port';
import { GeminiLlmClient } from './infra/gemini.client';
import { MockLlmClient } from './infra/mock-llm.client';
import { PgExtractionStore, PgReviewStore } from './infra/pg-extraction.store';
import { ResilientLlmClient } from './infra/resilient-llm.client';

/** Seleciona o provedor de IA pelo .env (mock | gemini) e o envolve com resiliência. */
export function createLlmClient(cfg: AppConfig): LlmClient {
  const inner: LlmClient =
    cfg.AI_PROVIDER === 'gemini'
      ? new GeminiLlmClient({
          model: cfg.AI_MODEL,
          apiKey: cfg.GEMINI_API_KEY,
          vertex: cfg.GOOGLE_GENAI_USE_VERTEXAI
            ? { project: cfg.GOOGLE_CLOUD_PROJECT!, location: cfg.GOOGLE_CLOUD_LOCATION }
            : undefined,
        })
      : new MockLlmClient(cfg.MOCK_AI_FAILURE_RATE);
  new Logger('AiExtractionModule').log(`Provedor de IA: ${inner.provider} (${inner.model})`);
  return new ResilientLlmClient(inner, {
    timeoutMs: cfg.AI_TIMEOUT_MS,
    maxRetries: cfg.AI_MAX_RETRIES,
    baseDelayMs: 500,
    maxDelayMs: 8000,
    circuitFailureThreshold: cfg.AI_CIRCUIT_FAILURE_THRESHOLD,
    circuitCooldownMs: cfg.AI_CIRCUIT_COOLDOWN_MS,
  });
}

@Module({
  imports: [AuditModule],
  controllers: [ExtractionController],
  providers: [
    PgExtractionStore,
    PgReviewStore,
    ExtractionService,
    ReviewService,
    { provide: EXTRACTION_STORE, useExisting: PgExtractionStore },
    { provide: REVIEW_STORE, useExisting: PgReviewStore },
    { provide: CONTRACT_CHANGE_LISTENER, useExisting: AuditService },
    { provide: LLM_CLIENT, inject: [APP_CONFIG], useFactory: createLlmClient },
    {
      provide: EXTRACTION_OPTIONS,
      inject: [APP_CONFIG],
      useFactory: (cfg: AppConfig): ExtractionOptions => ({
        maxAttempts: cfg.EXTRACTION_MAX_ATTEMPTS,
        retryBaseDelayMs: cfg.EXTRACTION_RETRY_BASE_MS,
        leaseMs: 5 * 60_000,
      }),
    },
  ],
  exports: [ExtractionService, ReviewService],
})
export class AiExtractionModule {}
