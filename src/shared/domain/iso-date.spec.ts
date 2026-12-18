import { InvalidDateError, IsoDates } from './iso-date';

describe('IsoDates', () => {
  it('converte o formato DD/MM/YYYY da tb_contratos_mestre', () => {
    expect(IsoDates.fromBr('01/04/2024')).toBe('2024-04-01');
    expect(IsoDates.parse(' 31/12/2024 ')).toBe('2024-12-31');
  });

  it('rejeita datas de calendário inexistentes (31/02, 29/02 em ano não bissexto)', () => {
    expect(() => IsoDates.fromBr('31/02/2024')).toThrow(InvalidDateError);
    expect(() => IsoDates.fromBr('29/02/2023')).toThrow(InvalidDateError);
    expect(IsoDates.fromBr('29/02/2024')).toBe('2024-02-29');
  });

  it('rejeita formatos ambíguos ou lixo', () => {
    for (const raw of ['2024/01/01', '1/1/2024', '', 'abc', 20240101, null]) {
      expect(() => IsoDates.parse(raw)).toThrow(InvalidDateError);
    }
  });

  it('lê Date do driver sem deslocamento de fuso', () => {
    expect(IsoDates.parse(new Date(2024, 3, 1))).toBe('2024-04-01');
  });

  it('parseNullable trata NULL e string vazia', () => {
    expect(IsoDates.parseNullable(null)).toBeNull();
    expect(IsoDates.parseNullable('  ')).toBeNull();
  });

  it('soma dias atravessando mês/ano e compara intervalos fechados', () => {
    expect(IsoDates.addDays(IsoDates.fromIso('2024-12-31'), 1)).toBe('2025-01-01');
    expect(IsoDates.addDays(IsoDates.fromIso('2024-03-01'), -1)).toBe('2024-02-29');
    const from = IsoDates.fromIso('2024-04-01');
    const to = IsoDates.fromIso('2024-04-15');
    expect(IsoDates.within(from, from, to)).toBe(true);
    expect(IsoDates.within(to, from, to)).toBe(true);
    expect(IsoDates.within(IsoDates.fromIso('2024-04-16'), from, to)).toBe(false);
    expect(IsoDates.within(IsoDates.fromIso('2099-01-01'), from, null)).toBe(true);
  });
});
