/**
 * Data civil sem fuso horário ("YYYY-MM-DD").
 *
 * Datas de vigência e de competência são datas de calendário, não instantes.
 * Usar `Date` do JS introduziria deslocamentos de fuso (ex.: 2024-04-01T00:00-03:00
 * vira 31/03 em UTC). Por isso todo o domínio trabalha com strings ISO, que
 * também são comparáveis lexicograficamente.
 */
export type IsoDate = string & { readonly __brand: 'IsoDate' };

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const BR_RE = /^(\d{2})\/(\d{2})\/(\d{4})$/;

export class InvalidDateError extends Error {
  constructor(readonly raw: unknown) {
    super(`Data inválida: ${JSON.stringify(raw)}`);
    this.name = 'InvalidDateError';
  }
}

function isValidCalendarDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1) return false;
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d <= daysInMonth;
}

function build(y: number, m: number, d: number, raw: unknown): IsoDate {
  if (!isValidCalendarDate(y, m, d)) throw new InvalidDateError(raw);
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` as IsoDate;
}

export const IsoDates = {
  /** 'DD/MM/YYYY' (formato da tb_contratos_mestre). */
  fromBr(raw: string): IsoDate {
    const m = BR_RE.exec(raw?.trim() ?? '');
    if (!m) throw new InvalidDateError(raw);
    return build(Number(m[3]), Number(m[2]), Number(m[1]), raw);
  },

  fromIso(raw: string): IsoDate {
    const m = ISO_RE.exec(raw?.trim() ?? '');
    if (!m) throw new InvalidDateError(raw);
    return build(Number(m[1]), Number(m[2]), Number(m[3]), raw);
  },

  /**
   * Aceita os formatos que chegam das origens: 'DD/MM/YYYY', 'YYYY-MM-DD'
   * ou `Date` (colunas DATE lidas pelo driver — usamos os componentes locais,
   * que é como o node-pg materializa DATE).
   */
  parse(raw: unknown): IsoDate {
    if (raw instanceof Date) {
      if (Number.isNaN(raw.getTime())) throw new InvalidDateError(raw);
      return build(raw.getFullYear(), raw.getMonth() + 1, raw.getDate(), raw);
    }
    if (typeof raw !== 'string') throw new InvalidDateError(raw);
    const s = raw.trim();
    if (BR_RE.test(s)) return IsoDates.fromBr(s);
    if (ISO_RE.test(s)) return IsoDates.fromIso(s);
    if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return IsoDates.fromIso(s.slice(0, 10));
    throw new InvalidDateError(raw);
  },

  parseNullable(raw: unknown): IsoDate | null {
    if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) return null;
    return IsoDates.parse(raw);
  },

  addDays(date: IsoDate, days: number): IsoDate {
    const [y, m, d] = date.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + days));
    return build(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate(), date);
  },

  compare(a: IsoDate, b: IsoDate): number {
    return a < b ? -1 : a > b ? 1 : 0;
  },

  /** Intervalo fechado [from, to]; `to` nulo = aberto. */
  within(date: IsoDate, from: IsoDate, to: IsoDate | null): boolean {
    return date >= from && (to === null || date <= to);
  },

  min(a: IsoDate, b: IsoDate): IsoDate {
    return a <= b ? a : b;
  },

  max(a: IsoDate, b: IsoDate): IsoDate {
    return a >= b ? a : b;
  },
};
