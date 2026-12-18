import { z } from 'zod';
import { IsoDates } from '../../../shared/domain/iso-date';

/**
 * Contrato de saída da IA. A IA NUNCA calcula: apenas transcreve fatos datados de
 * instrumentos jurídicos. Tudo é validado aqui (estrutura + datas reais + coerência)
 * e depois ancorado no texto (grounding) antes de virar proposta para revisão humana.
 */
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'data deve estar em YYYY-MM-DD')
  .refine((s) => {
    try {
      IsoDates.fromIso(s);
      return true;
    } catch {
      return false;
    }
  }, 'data de calendário inexistente');

/** Aceita número ou string ("1.234,56" ou "1234.56") e normaliza para string decimal. */
const decimal = z.union([z.number(), z.string()]).transform((v, ctx) => {
  let s = typeof v === 'number' ? String(v) : v.trim();
  if (typeof v === 'string' && /,\d{1,4}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(s) || Number(s) <= 0) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `valor inválido: ${v}` });
    return z.NEVER;
  }
  return s;
});

const common = {
  trecho_literal: z.string().min(10, 'trecho literal muito curto'),
  confianca: z.number().min(0).max(1),
};

export const suspensaoSchema = z
  .object({ tipo: z.literal('SUSPENSAO'), data_inicio: isoDate, data_fim: isoDate.nullable(), ...common })
  .refine((e) => e.data_fim === null || e.data_fim >= e.data_inicio, 'data_fim anterior a data_inicio');

export const encerramentoSchema = z.object({
  tipo: z.literal('ENCERRAMENTO_ANTECIPADO'),
  data_corte: isoDate,
  ...common,
});

export const prorrogacaoSchema = z.object({ tipo: z.literal('PRORROGACAO'), nova_data_fim: isoDate, ...common });

export const aditivoValorSchema = z.object({
  tipo: z.literal('ADITIVO_VALOR'),
  numero_aditivo: z.number().int().positive(),
  valor: decimal,
  data_vigencia: isoDate.nullable().default(null),
  ...common,
});

export const reajusteLpuSchema = z.object({
  tipo: z.literal('REAJUSTE_LPU'),
  numero_aditivo: z.number().int().nonnegative().nullable().default(null),
  cd_item_servico: z.string().min(1),
  vl_unitario: decimal,
  data_inicio_vigencia: isoDate,
  ...common,
});

export const extractedEventSchema = z.union([
  suspensaoSchema,
  encerramentoSchema,
  prorrogacaoSchema,
  aditivoValorSchema,
  reajusteLpuSchema,
]);
export type ExtractedEvent = z.infer<typeof extractedEventSchema>;
export type ExtractedEventType = ExtractedEvent['tipo'];
export const EXTRACTED_EVENT_TYPES: ExtractedEventType[] = [
  'SUSPENSAO',
  'ENCERRAMENTO_ANTECIPADO',
  'PRORROGACAO',
  'ADITIVO_VALOR',
  'REAJUSTE_LPU',
];

export const schemaByType: Record<ExtractedEventType, z.ZodType<ExtractedEvent>> = {
  SUSPENSAO: suspensaoSchema,
  ENCERRAMENTO_ANTECIPADO: encerramentoSchema,
  PRORROGACAO: prorrogacaoSchema,
  ADITIVO_VALOR: aditivoValorSchema,
  REAJUSTE_LPU: reajusteLpuSchema,
} as Record<ExtractedEventType, z.ZodType<ExtractedEvent>>;

export interface ExtractionOutput {
  eventos: ExtractedEvent[];
}

export interface ParsedExtraction {
  accepted: ExtractedEvent[];
  rejected: Array<{ raw: unknown; reason: string }>;
}

/**
 * Valida a resposta crua da IA item a item: um evento inválido não descarta os demais.
 * JSON malformado ou sem a raiz `eventos` => erro (InvalidLlmOutputError).
 */
export class InvalidLlmOutputError extends Error {
  constructor(
    message: string,
    readonly raw: string,
  ) {
    super(message);
    this.name = 'InvalidLlmOutputError';
  }
}

export function parseExtraction(rawText: string): ParsedExtraction {
  let json: unknown;
  try {
    const cleaned = rawText
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/```$/, '');
    json = JSON.parse(cleaned);
  } catch {
    throw new InvalidLlmOutputError('Resposta da IA não é JSON válido', rawText);
  }
  const root = z.object({ eventos: z.array(z.unknown()) }).safeParse(json);
  if (!root.success) throw new InvalidLlmOutputError('Resposta da IA sem a lista "eventos"', rawText);

  const accepted: ExtractedEvent[] = [];
  const rejected: ParsedExtraction['rejected'] = [];
  for (const raw of root.data.eventos) {
    const tipo = (raw as { tipo?: unknown })?.tipo;
    const schema = typeof tipo === 'string' ? schemaByType[tipo as ExtractedEventType] : undefined;
    if (!schema) {
      rejected.push({ raw, reason: `tipo desconhecido: ${String(tipo)}` });
      continue;
    }
    const parsed = schema.safeParse(stripNulls(raw));
    if (parsed.success) accepted.push(parsed.data);
    else rejected.push({ raw, reason: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
  }
  return { accepted, rejected };
}

/** O schema de resposta do Gemini é "plano" (todos os campos, nulos quando não se aplicam). */
function stripNulls(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const keep = new Set(['data_fim', 'data_vigencia', 'numero_aditivo']);
  return Object.fromEntries(
    Object.entries(raw as Record<string, unknown>).filter(([k, v]) => v !== null || keep.has(k)),
  );
}
