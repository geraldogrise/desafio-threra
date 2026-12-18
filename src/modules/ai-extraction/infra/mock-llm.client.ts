import { extractDocumentFromUserContent } from '../prompts/legal-extraction.prompt';
import { LlmClient, LlmRequest, LlmResponse, LlmTransientError } from '../domain/llm-client.port';
import { regexExtract } from './regex-legal-extractor';

/** Provedor local sem custo/rede. `failureRate` simula falhas transitórias (429/503). */
export class MockLlmClient implements LlmClient {
  readonly provider = 'mock';
  readonly model = 'mock-regex-v1';

  constructor(
    private readonly failureRate = 0,
    private readonly latencyMs = 5,
    private readonly random: () => number = Math.random,
  ) {}

  async generate(req: LlmRequest, signal: AbortSignal): Promise<LlmResponse> {
    await new Promise((resolve) => setTimeout(resolve, this.latencyMs));
    if (signal.aborted) throw new LlmTransientError('abortado');
    if (this.random() < this.failureRate) throw new LlmTransientError('mock: 503 Service Unavailable (simulado)', 503);
    const doc = extractDocumentFromUserContent(req.userContent);
    const text = JSON.stringify(regexExtract(doc));
    return {
      text,
      model: this.model,
      inputTokens: Math.ceil(req.userContent.length / 4),
      outputTokens: Math.ceil(text.length / 4),
    };
  }
}
