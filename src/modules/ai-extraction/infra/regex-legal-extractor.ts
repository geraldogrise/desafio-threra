import { IsoDates } from '../../../shared/domain/iso-date';

/**
 * Extrator determinístico por padrões textuais. Usado pelo provedor "mock" (execução
 * local e CI sem custo) e como referência de comportamento esperado do LLM.
 * Produz exatamente o mesmo formato JSON que o modelo devolveria.
 */
const DATE = String.raw`(\d{2}\/\d{2}\/\d{4})`;
const MONEY = String.raw`R\$\s*([\d.]+,\d{2})`;

function sentences(text: string): string[] {
  return text
    .split(/(?<=[.;])\s+(?=[A-ZÁÉÍÓÚÂÊÔÃÕÇ])/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

const iso = (br: string) => IsoDates.fromBr(br);
const brMoney = (s: string) => s.replace(/\./g, '').replace(',', '.');

export function regexExtract(text: string): { eventos: Record<string, unknown>[] } {
  const eventos: Record<string, unknown>[] = [];
  const parts = sentences(text);
  const aditivoNumber = /termo\s+aditivo\s+n[º°o.]*\s*(\d+)/i.exec(text)?.[1];
  const mentionsTermination = /encerramento\s+antecipado|termo\s+de\s+encerramento/i.test(text);

  for (const s of parts) {
    let m: RegExpExecArray | null;

    if ((m = new RegExp(String.raw`suspens\w*\s+de\s+${DATE}\s+a(?:té)?\s+${DATE}`, 'i').exec(s))) {
      eventos.push({
        tipo: 'SUSPENSAO',
        data_inicio: iso(m[1]),
        data_fim: iso(m[2]),
        trecho_literal: s,
        confianca: 0.95,
      });
    } else if ((m = new RegExp(String.raw`suspens\w*\s+(?:a\s+partir\s+de|desde)\s+${DATE}`, 'i').exec(s))) {
      eventos.push({ tipo: 'SUSPENSAO', data_inicio: iso(m[1]), data_fim: null, trecho_literal: s, confianca: 0.85 });
    }

    if (mentionsTermination && (m = new RegExp(String.raw`data\s+de\s+corte\s*(?:em|:)?\s*${DATE}`, 'i').exec(s))) {
      eventos.push({ tipo: 'ENCERRAMENTO_ANTECIPADO', data_corte: iso(m[1]), trecho_literal: s, confianca: 0.95 });
    }

    if ((m = new RegExp(String.raw`prorroga\w*[^.]*?(?:até|para)\s+${DATE}`, 'i').exec(s))) {
      eventos.push({ tipo: 'PRORROGACAO', nova_data_fim: iso(m[1]), trecho_literal: s, confianca: 0.9 });
    }

    if (aditivoNumber && (m = new RegExp(String.raw`acrescid\w*[^;]*?${MONEY}`, 'i').exec(s))) {
      eventos.push({
        tipo: 'ADITIVO_VALOR',
        numero_aditivo: Number(aditivoNumber),
        valor: Number(brMoney(m[1])),
        data_vigencia: null,
        trecho_literal: s,
        confianca: 0.9,
      });
    }

    if (
      (m = new RegExp(
        String.raw`reajustad\w*\s+o\s+item\s+([A-Z0-9][A-Z0-9_-]*)\s+para\s+${MONEY}[^;]*?(?:retroativos?\s+a|a\s+partir\s+de|a\s+contar\s+de)\s+${DATE}`,
        'i',
      ).exec(s))
    ) {
      eventos.push({
        tipo: 'REAJUSTE_LPU',
        numero_aditivo: aditivoNumber ? Number(aditivoNumber) : null,
        cd_item_servico: m[1],
        vl_unitario: Number(brMoney(m[2])),
        data_inicio_vigencia: iso(m[3]),
        trecho_literal: s,
        confianca: 0.9,
      });
    }
  }
  return { eventos };
}
