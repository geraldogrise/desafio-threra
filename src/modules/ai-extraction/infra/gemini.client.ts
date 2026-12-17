import { ApiError, GoogleGenAI } from '@google/genai';
import { LlmClient, LlmPermanentError, LlmRequest, LlmResponse, LlmTransientError } from '../domain/llm-client.port';

export interface GeminiClientOptions {
  model: string;
  apiKey?: string;
  vertex?: { project: string; location: string };
}

/**
 * Adaptador Gemini (Vertex AI ou API key) via SDK oficial @google/genai.
 * temperature 0 + resposta JSON com schema => saída o mais estável possível.
 */
export class GeminiLlmClient implements LlmClient {
  readonly provider: string;
  readonly model: string;
  private readonly ai: GoogleGenAI;

  constructor(opts: GeminiClientOptions) {
    this.model = opts.model;
    if (opts.vertex) {
      this.provider = 'vertex-ai';
      this.ai = new GoogleGenAI({ vertexai: true, project: opts.vertex.project, location: opts.vertex.location });
    } else if (opts.apiKey) {
      this.provider = 'gemini-api';
      this.ai = new GoogleGenAI({ apiKey: opts.apiKey });
    } else {
      throw new Error('Gemini: informe GEMINI_API_KEY ou GOOGLE_GENAI_USE_VERTEXAI=true + GOOGLE_CLOUD_PROJECT');
    }
  }

  async generate(req: LlmRequest, signal: AbortSignal): Promise<LlmResponse> {
    try {
      const res = await this.ai.models.generateContent({
        model: this.model,
        contents: [{ role: 'user', parts: [{ text: req.userContent }] }],
        config: {
          systemInstruction: req.systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: req.responseSchema,
          temperature: 0,
          abortSignal: signal,
        },
      });
      const text = res.text;
      if (!text) {
        const reason = res.candidates?.[0]?.finishReason ?? res.promptFeedback?.blockReason ?? 'desconhecido';
        throw new LlmPermanentError(`Gemini não retornou conteúdo (motivo: ${reason})`);
      }
      return {
        text,
        model: res.modelVersion ?? this.model,
        inputTokens: res.usageMetadata?.promptTokenCount ?? null,
        outputTokens: res.usageMetadata?.candidatesTokenCount ?? null,
      };
    } catch (err) {
      throw classify(err);
    }
  }
}

export function classify(err: unknown): Error {
  if (err instanceof LlmPermanentError || err instanceof LlmTransientError) return err;
  if (err instanceof ApiError) {
    const transient = err.status === 408 || err.status === 429 || err.status >= 500;
    return transient ? new LlmTransientError(err.message, err.status) : new LlmPermanentError(err.message, err.status);
  }
  // Erros de rede/abort: transitórios.
  return new LlmTransientError(err instanceof Error ? err.message : String(err));
}
