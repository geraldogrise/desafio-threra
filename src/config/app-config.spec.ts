import { loadConfig } from './app-config';

const base = { DATABASE_URL: 'postgres://x' };

describe('loadConfig', () => {
  it('usa mock por padrão', () => {
    expect(loadConfig(base)).toMatchObject({ AI_PROVIDER: 'mock', PORT: 3000 });
  });

  it('gemini exige API key ou Vertex AI com projeto', () => {
    expect(() => loadConfig({ ...base, AI_PROVIDER: 'gemini' })).toThrow(/GEMINI_API_KEY/);
    expect(() => loadConfig({ ...base, AI_PROVIDER: 'gemini', GOOGLE_GENAI_USE_VERTEXAI: 'true' })).toThrow(
      /GOOGLE_CLOUD_PROJECT/,
    );
    expect(loadConfig({ ...base, AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'k' }).AI_PROVIDER).toBe('gemini');
    expect(
      loadConfig({ ...base, AI_PROVIDER: 'gemini', GOOGLE_GENAI_USE_VERTEXAI: 'true', GOOGLE_CLOUD_PROJECT: 'p' })
        .GOOGLE_GENAI_USE_VERTEXAI,
    ).toBe(true);
  });

  it('rejeita provedor desconhecido e DATABASE_URL ausente', () => {
    expect(() => loadConfig({ ...base, AI_PROVIDER: 'openai' })).toThrow(/AI_PROVIDER/);
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });
});
