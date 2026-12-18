import { contract, d, event, lpu } from '../../../../test/support/fixtures';
import { buildTimeline } from './contract-timeline';

describe('buildTimeline', () => {
  it('consolida suspensão, prorrogação e encerramento em períodos contíguos', () => {
    const c = contract(
      {},
      [
        event('SUSPENSAO', { effectiveFrom: d('2024-04-01'), effectiveTo: d('2024-04-15') }),
        event('PRORROGACAO', { newEndDate: d('2025-06-30') }),
        event('ENCERRAMENTO_ANTECIPADO', { effectiveFrom: d('2025-03-31') }),
      ],
      [lpu('IT-1', '100', '2024-01-01', null), lpu('IT-1', '110', '2024-07-01', null, 1)],
    );
    const t = buildTimeline(c, new Date('2030-01-01T00:00:00Z'));
    expect(t.periods).toEqual([
      { from: '2024-01-01', to: '2024-03-31', status: 'ATIVO' },
      { from: '2024-04-01', to: '2024-04-15', status: 'SUSPENSO' },
      { from: '2024-04-16', to: '2025-03-31', status: 'ATIVO' },
      { from: '2025-04-01', to: null, status: 'ENCERRADO' },
    ]);
    expect(t.lpu['IT-1'].map((x) => [x.unitPrice, x.from, x.to])).toEqual([
      ['100', '2024-01-01', '2024-06-30'],
      ['110', '2024-07-01', null],
    ]);
  });
});
