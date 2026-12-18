import { contract, d, event } from '../../../../test/support/fixtures';
import { ContractStateResolver } from './contract-state.resolver';

const NOW = new Date('2030-01-01T00:00:00Z');

describe('ContractStateResolver — estado vigente na data de competência', () => {
  it('contrato simples: não iniciado, ativo e expirado', () => {
    const c = contract();
    expect(ContractStateResolver.resolve(c, d('2023-12-31'), NOW).status).toBe('NAO_INICIADO');
    expect(ContractStateResolver.resolve(c, d('2024-01-01'), NOW).status).toBe('ATIVO');
    expect(ContractStateResolver.resolve(c, d('2024-12-31'), NOW).status).toBe('ATIVO');
    expect(ContractStateResolver.resolve(c, d('2025-01-01'), NOW).status).toBe('EXPIRADO');
  });

  it('prorrogação sem verba: estende o prazo mas NÃO altera o teto', () => {
    const c = contract({}, [
      event('ADITIVO_VALOR', { amount: '10000.00', aditivoNumber: 1 }),
      event('PRORROGACAO', { newEndDate: d('2025-06-30'), effectiveFrom: d('2024-12-01') }),
    ]);
    const s = ContractStateResolver.resolve(c, d('2025-03-10'), NOW);
    expect(s.status).toBe('ATIVO');
    expect(s.term.currentEnd).toBe('2025-06-30');
    expect(s.term.originalEnd).toBe('2024-12-31');
    expect(s.ceiling.total).toBe('110000.00');
  });

  it('várias prorrogações (origem sobrescreve): vale a registrada por último', () => {
    const c = contract({}, [
      event('PRORROGACAO', { newEndDate: d('2025-06-30'), recordedAt: new Date('2024-11-01T00:00:00Z') }),
      event('PRORROGACAO', { newEndDate: d('2025-12-31'), recordedAt: new Date('2025-05-01T00:00:00Z') }),
    ]);
    expect(ContractStateResolver.resolve(c, d('2025-09-01'), NOW).status).toBe('ATIVO');
    // Bitemporal: antes da segunda prorrogação ser registrada, setembro/2025 estava fora do prazo.
    expect(ContractStateResolver.resolve(c, d('2025-09-01'), new Date('2025-01-01T00:00:00Z')).status).toBe('EXPIRADO');
  });

  it('suspensão fechada e suspensão por prazo indeterminado', () => {
    const closed = contract({}, [event('SUSPENSAO', { effectiveFrom: d('2024-04-01'), effectiveTo: d('2024-04-15') })]);
    expect(ContractStateResolver.resolve(closed, d('2024-03-31'), NOW).status).toBe('ATIVO');
    expect(ContractStateResolver.resolve(closed, d('2024-04-01'), NOW).status).toBe('SUSPENSO');
    expect(ContractStateResolver.resolve(closed, d('2024-04-15'), NOW).status).toBe('SUSPENSO');
    expect(ContractStateResolver.resolve(closed, d('2024-04-16'), NOW).status).toBe('ATIVO');

    const open = contract({}, [event('SUSPENSAO', { effectiveFrom: d('2024-09-01'), effectiveTo: null })]);
    expect(ContractStateResolver.resolve(open, d('2024-12-01'), NOW).status).toBe('SUSPENSO');
  });

  it('encerramento antecipado: corte limita a vigência e prevalece sobre prorrogação', () => {
    const c = contract({}, [
      event('PRORROGACAO', { newEndDate: d('2025-12-31') }),
      event('ENCERRAMENTO_ANTECIPADO', { effectiveFrom: d('2024-06-30') }),
    ]);
    expect(ContractStateResolver.resolve(c, d('2024-06-30'), NOW).status).toBe('ATIVO');
    const after = ContractStateResolver.resolve(c, d('2024-07-01'), NOW);
    expect(after.status).toBe('ENCERRADO');
    expect(after.term.effectiveEnd).toBe('2024-06-30');
  });

  it('dois termos de encerramento: vale o corte mais restritivo', () => {
    const c = contract({}, [
      event('ENCERRAMENTO_ANTECIPADO', { effectiveFrom: d('2024-08-31') }),
      event('ENCERRAMENTO_ANTECIPADO', { effectiveFrom: d('2024-06-30') }),
    ]);
    expect(ContractStateResolver.resolve(c, d('2024-07-15'), NOW).term.cutoffDate).toBe('2024-06-30');
  });

  it('aditivo de valor compõe o teto a partir da sua vigência', () => {
    const c = contract({}, [
      event('ADITIVO_VALOR', { amount: '5000', aditivoNumber: 3, effectiveFrom: d('2024-10-01') }),
    ]);
    expect(ContractStateResolver.resolve(c, d('2024-09-30'), NOW).ceiling.atDate).toBe('100000.00');
    expect(ContractStateResolver.resolve(c, d('2024-10-01'), NOW).ceiling.atDate).toBe('105000.00');
  });

  it('ignora eventos ainda não registrados no asOf e eventos substituídos', () => {
    const c = contract({}, [
      event('SUSPENSAO', {
        effectiveFrom: d('2024-04-01'),
        effectiveTo: d('2024-04-30'),
        recordedAt: new Date('2024-06-01T00:00:00Z'),
      }),
      event('ENCERRAMENTO_ANTECIPADO', {
        effectiveFrom: d('2024-03-01'),
        supersededAt: new Date('2024-02-01T00:00:00Z'),
      }),
    ]);
    expect(ContractStateResolver.resolve(c, d('2024-04-10'), new Date('2024-05-01T00:00:00Z')).status).toBe('ATIVO');
    expect(ContractStateResolver.resolve(c, d('2024-04-10'), NOW).status).toBe('SUSPENSO');
    expect(ContractStateResolver.resolve(c, d('2024-05-10'), NOW).status).toBe('ATIVO');
  });
});
