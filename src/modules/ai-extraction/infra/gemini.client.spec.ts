import { ApiError } from '@google/genai';
import { LlmPermanentError, LlmTransientError } from '../domain/llm-client.port';
import { classify, GeminiLlmClient } from './gemini.client';

describe('Gemini: classificação de falhas', () => {
  it.each([429, 500, 503, 504, 408])('HTTP %i é transitório (retry)', (status) => {
    expect(classify(new ApiError({ message: 'x', status }))).toBeInstanceOf(LlmTransientError);
  });

  it.each([400, 401, 403, 404])('HTTP %i é permanente (dead-letter)', (status) => {
    expect(classify(new ApiError({ message: 'x', status }))).toBeInstanceOf(LlmPermanentError);
  });

  it('erro de rede é transitório', () => {
    expect(classify(new TypeError('fetch failed'))).toBeInstanceOf(LlmTransientError);
  });

  it('exige credencial', () => {
    expect(() => new GeminiLlmClient({ model: 'm' })).toThrow(/GEMINI_API_KEY/);
    expect(new GeminiLlmClient({ model: 'm', apiKey: 'k' }).provider).toBe('gemini-api');
  });
});
