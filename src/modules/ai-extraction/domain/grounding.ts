import { normalizeText } from '../../../shared/domain/hash';
import { ExtractedEvent } from './extraction.schema';

export interface GroundingResult {
  grounded: ExtractedEvent[];
  ungrounded: ExtractedEvent[];
}

/**
 * Anti-alucinação: todo evento precisa citar um trecho LITERAL presente no documento.
 * Também confere se as datas/valores citados no evento aparecem no trecho, evitando que
 * o modelo copie um trecho verdadeiro mas atribua a ele uma data inventada.
 */
export function groundEvents(sourceText: string, events: ExtractedEvent[]): GroundingResult {
  const source = normalizeText(sourceText);
  const grounded: ExtractedEvent[] = [];
  const ungrounded: ExtractedEvent[] = [];
  for (const e of events) {
    const excerpt = normalizeText(e.trecho_literal);
    const ok = source.includes(excerpt) && datesOf(e).every((iso) => excerptMentionsDate(excerpt, iso));
    (ok ? grounded : ungrounded).push(e);
  }
  return { grounded, ungrounded };
}

function datesOf(e: ExtractedEvent): string[] {
  switch (e.tipo) {
    case 'SUSPENSAO':
      return [e.data_inicio, ...(e.data_fim ? [e.data_fim] : [])];
    case 'ENCERRAMENTO_ANTECIPADO':
      return [e.data_corte];
    case 'PRORROGACAO':
      return [e.nova_data_fim];
    case 'REAJUSTE_LPU':
      return [e.data_inicio_vigencia];
    case 'ADITIVO_VALOR':
      return e.data_vigencia ? [e.data_vigencia] : [];
  }
}

function excerptMentionsDate(excerpt: string, iso: string): boolean {
  const [y, m, d] = iso.split('-');
  return excerpt.includes(`${d}/${m}/${y}`) || excerpt.includes(iso);
}
