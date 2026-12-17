import Decimal from 'decimal.js';

/**
 * Aritmética decimal exata para valores financeiros. Nunca usamos `number`
 * para dinheiro: 0.1 + 0.2 !== 0.3 em ponto flutuante binário.
 *
 * Arredondamento monetário: HALF_UP em 2 casas (padrão contábil brasileiro).
 * Preços unitários e quantidades preservam 4 casas.
 */
const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export type Dec = Decimal;
export type DecimalInput = Decimal.Value;

export const Dec = {
  of(v: DecimalInput | null | undefined): Decimal {
    if (v === null || v === undefined || v === '') return new D(0);
    return new D(v);
  },
  zero(): Decimal {
    return new D(0);
  },
  sum(values: DecimalInput[]): Decimal {
    return values.reduce<Decimal>((acc, v) => acc.plus(v), new D(0));
  },
  /** Arredonda para centavos. */
  money(v: DecimalInput): Decimal {
    return new D(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  },
  /** Serialização estável para persistência/JSON (string evita perda de precisão). */
  toMoneyString(v: DecimalInput): string {
    return new D(v).toFixed(2, Decimal.ROUND_HALF_UP);
  },
  toString4(v: DecimalInput): string {
    return new D(v).toFixed(4, Decimal.ROUND_HALF_UP);
  },
  max(a: DecimalInput, b: DecimalInput): Decimal {
    return Decimal.max(new D(a), new D(b));
  },
  min(a: DecimalInput, b: DecimalInput): Decimal {
    return Decimal.min(new D(a), new D(b));
  },
};

/** Tolerância padrão de arredondamento (1 centavo). */
export const CENT_TOLERANCE = Dec.of('0.01');
