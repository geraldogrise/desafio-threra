import { z } from 'zod';

const bool = z
  .union([z.boolean(), z.string()])
  .transform((v) => (typeof v === 'boolean' ? v : ['true', '1', 'yes'].includes(v.toLowerCase())));

export const envSchema = z
  .object({
    PORT: z.coerce.number().int().positive().default(3000),
    DATABASE_URL: z.string().min(1),
    SOURCE_DATABASE_URL: z.string().optional(),
    AI_PROVIDER: z.enum(['mock', 'gemini']).default('mock'),
    AI_MODEL: z.string().default('gemini-2.5-flash'),
    GEMINI_API_KEY: z.string().optional(),
    GOOGLE_GENAI_USE_VERTEXAI: bool.default(false),
    GOOGLE_CLOUD_PROJECT: z.string().optional(),
    GOOGLE_CLOUD_LOCATION: z.string().default('us-central1'),
    AI_TIMEOUT_MS: z.coerce.number().int().positive().default(30000),
    AI_MAX_RETRIES: z.coerce.number().int().min(0).default(3),
    AI_CIRCUIT_FAILURE_THRESHOLD: z.coerce.number().int().positive().default(5),
    AI_CIRCUIT_COOLDOWN_MS: z.coerce.number().int().positive().default(60000),
    EXTRACTION_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
    EXTRACTION_RETRY_BASE_MS: z.coerce.number().int().positive().default(60000),
    MOCK_AI_FAILURE_RATE: z.coerce.number().min(0).max(1).default(0),
  })
  .superRefine((env, ctx) => {
    if (env.AI_PROVIDER !== 'gemini') return;
    if (env.GOOGLE_GENAI_USE_VERTEXAI && !env.GOOGLE_CLOUD_PROJECT) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'GOOGLE_CLOUD_PROJECT é obrigatório com Vertex AI',
        path: ['GOOGLE_CLOUD_PROJECT'],
      });
    }
    if (!env.GOOGLE_GENAI_USE_VERTEXAI && !env.GEMINI_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'GEMINI_API_KEY é obrigatório (ou use Vertex AI)',
        path: ['GEMINI_API_KEY'],
      });
    }
  });

export type AppConfig = z.infer<typeof envSchema>;
export const APP_CONFIG = Symbol('APP_CONFIG');

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n  ');
    throw new Error(`Configuração inválida:\n  ${issues}`);
  }
  return parsed.data;
}

/** Carrega .env sem dependências extras (Node >= 20.12). Variáveis já definidas prevalecem. */
export function loadDotEnv(path = '.env'): void {
  try {
    process.loadEnvFile(path);
  } catch {
    /* .env opcional */
  }
}
