/**
 * Chaves naturais dos fatos contratuais. Compartilhadas pela ingestão (colunas da origem)
 * e pela extração por IA: o mesmo fato vindo de fontes diferentes colide e é deduplicado.
 */
export const NaturalKeys = {
  aditivo: (c: string, n: number) => `ADITIVO_VALOR:${c}:${n}`,
  prorrogacao: (c: string, end: string) => `PRORROGACAO:${c}:${end}`,
  suspensao: (c: string, from: string, to: string | null) => `SUSPENSAO:${c}:${from}:${to ?? 'ABERTA'}`,
  encerramento: (c: string, cutoff: string) => `ENCERRAMENTO_ANTECIPADO:${c}:${cutoff}`,
  lpu: (c: string, item: string, from: string, price: string) => `LPU:${c}:${item}:${from}:${Number(price).toFixed(4)}`,
};
