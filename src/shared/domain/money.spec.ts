import { Dec } from './money';

describe('Dec (aritmética monetária)', () => {
  it('não sofre erro de ponto flutuante', () => {
    expect(Dec.sum(['0.1', '0.2']).equals('0.3')).toBe(true);
  });

  it('arredonda HALF_UP em centavos', () => {
    expect(Dec.toMoneyString('2.345')).toBe('2.35');
    expect(Dec.toMoneyString('-2.345')).toBe('-2.35');
    expect(Dec.toMoneyString('2.344')).toBe('2.34');
  });

  it('trata nulos como zero', () => {
    expect(Dec.of(null).isZero()).toBe(true);
    expect(Dec.of(undefined).isZero()).toBe(true);
  });
});
