export interface LlmRequest {
  systemInstruction: string;
  userContent: string;
  /** JSON schema (subset OpenAPI) da resposta estruturada. */
  responseSchema: Record<string, unknown>;
}

export interface LlmResponse {
  text: string;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface LlmClient {
  readonly provider: string;
  readonly model: string;
  generate(req: LlmRequest, signal: AbortSignal): Promise<LlmResponse>;
}

export const LLM_CLIENT = Symbol('LLM_CLIENT');

/** Falha temporária (429, 5xx, rede, timeout): vale repetir. */
export class LlmTransientError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'LlmTransientError';
  }
}

/** Falha definitiva (400, 401, 403, safety block): repetir não resolve. */
export class LlmPermanentError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'LlmPermanentError';
  }
}
