import { d, lpu } from '../../../../test/support/fixtures';
import { PriceResolver } from './price-resolver';

describe('PriceResolver — resolução temporal da LPU pela data de competência', () => {
  it('versão anterior com dt_fim_vigencia NULL é sobreposta pelo reajuste a partir do início dele', () => {
    const v0 = lpu('IT-1', '100', '2024-01-01', null, 0);
    const v1 = lpu('IT-1', '110', '2024-07-01', null, 1);
    expect(PriceResolver.resolve([v0, v1], 'IT-1', d('2024-06-30'))!.version.unitPrice).toBe('100');
    const r = PriceResolver.resolve([v1, v0], 'IT-1', d('2024-07-01'))!;
    expect(r.version.unitPrice).toBe('110');
    expect(r.overridden.map((v) => v.unitPrice)).toEqual(['100']);
  });

  it('fim declarado da versão antiga posterior ao início da nova: a nova prevalece na sobreposição', () => {
    const v0 = lpu('IT-1', '2500', '2024-02-01', '2024-12-31', 0);
    const v1 = lpu('IT-1', '2600', '2024-09-01', null, 1);
    expect(PriceResolver.resolve([v0, v1], 'IT-1', d('2024-08-31'))!.version.unitPrice).toBe('2500');
    expect(PriceResolver.resolve([v0, v1], 'IT-1', d('2024-10-15'))!.version.unitPrice).toBe('2600');
    expect(PriceResolver.resolve([v0, v1], 'IT-1', d('2025-03-01'))!.version.unitPrice).toBe('2600');
  });

  it('reajuste retroativo registrado depois passa a valer para competências passadas', () => {
    const v0 = lpu('IT-1', '100', '2024-01-01', null, 0);
    const retro = lpu('IT-1', '115', '2024-10-01', null, 3, { recordedAt: new Date('2025-01-20T00:00:00Z') });
    const competence = d('2024-11-10');
    // O que o sistema sabia no momento da emissão da NF (antes do aditivo):
    expect(
      PriceResolver.resolve([v0, retro], 'IT-1', competence, new Date('2024-11-20T00:00:00Z'))!.version.unitPrice,
    ).toBe('100');
    // O que se sabe hoje:
    expect(
      PriceResolver.resolve([v0, retro], 'IT-1', competence, new Date('2025-02-01T00:00:00Z'))!.version.unitPrice,
    ).toBe('115');
  });

  it('mesma data de início: o aditivo de número maior prevalece (desempate determinístico)', () => {
    const a = lpu('IT-1', '120', '2024-05-01', null, 2);
    const b = lpu('IT-1', '125', '2024-05-01', null, 3);
    expect(PriceResolver.resolve([b, a], 'IT-1', d('2024-05-01'))!.version.unitPrice).toBe('125');
    expect(PriceResolver.resolve([a, b], 'IT-1', d('2024-05-01'))!.version.unitPrice).toBe('125');
  });

  it('retorna null antes da primeira vigência, em lacunas e para item desconhecido', () => {
    const v0 = lpu('IT-1', '100', '2024-01-01', '2024-03-31', 0);
    const v1 = lpu('IT-1', '105', '2024-05-01', null, 1);
    expect(PriceResolver.resolve([v0, v1], 'IT-1', d('2023-12-31'))).toBeNull();
    expect(PriceResolver.resolve([v0, v1], 'IT-1', d('2024-04-15'))).toBeNull();
    expect(PriceResolver.resolve([v0, v1], 'IT-X', d('2024-02-01'))).toBeNull();
  });

  it('effectiveTimeline elimina sobreposições', () => {
    const v0 = lpu('IT-1', '100', '2024-01-01', null, 0);
    const v1 = lpu('IT-1', '110', '2024-07-01', null, 1);
    const tl = PriceResolver.effectiveTimeline([v1, v0], 'IT-1');
    expect(tl.map((r) => [r.version.unitPrice, r.effectiveFrom, r.effectiveTo])).toEqual([
      ['100', '2024-01-01', '2024-06-30'],
      ['110', '2024-07-01', null],
    ]);
  });
});
