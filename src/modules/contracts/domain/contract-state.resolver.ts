import { Dec } from '../../../shared/domain/money';
import { IsoDate, IsoDates } from '../../../shared/domain/iso-date';
import { ContractAggregate, ContractEvent, ContractState, ContractStatus } from './contract.types';

/**
 * Resolve, de forma 100% determinística, o estado vigente do contrato em uma data
 * de competência, considerando somente os fatos conhecidos até `asOf`.
 *
 * Regras:
 *  - Prorrogação altera apenas o fim do prazo (NUNCA o teto: "prorrogação sem verba").
 *    Várias prorrogações: prevalece a mais recentemente registrada (a origem sobrescreve).
 *  - Encerramento antecipado define uma data de corte; serviços executados até o corte
 *    continuam faturáveis (faturamento residual), mesmo com NF emitida depois.
 *  - Suspensão: intervalo fechado [de, até]; `até` nulo = suspensão por prazo indeterminado.
 *  - Aditivo de valor: soma ao teto a partir da sua vigência.
 */
export class ContractStateResolver {
  static knownEvents(events: ContractEvent[], asOf: Date): ContractEvent[] {
    const t = asOf.getTime();
    return events.filter(
      (e) => e.recordedAt.getTime() <= t && (e.supersededAt === null || e.supersededAt.getTime() > t),
    );
  }

  static resolve(contract: ContractAggregate, date: IsoDate, asOf: Date = new Date()): ContractState {
    const { base } = contract;
    const events = ContractStateResolver.knownEvents(contract.events, asOf);
    const byRecording = (a: ContractEvent, b: ContractEvent) =>
      a.recordedAt.getTime() - b.recordedAt.getTime() ||
      IsoDates.compare(a.effectiveFrom, b.effectiveFrom) ||
      Number(a.eventId) - Number(b.eventId);

    const lastProrrogacao =
      events
        .filter((e) => e.type === 'PRORROGACAO')
        .sort(byRecording)
        .pop() ?? null;
    const currentEnd = lastProrrogacao?.newEndDate ?? base.originalEnd;

    const cutoffEvents = events.filter((e) => e.type === 'ENCERRAMENTO_ANTECIPADO');
    // Havendo mais de um termo de encerramento, vale o corte mais cedo (mais restritivo).
    const cutoffDate = cutoffEvents.length
      ? cutoffEvents.map((e) => e.effectiveFrom).reduce((a, b) => IsoDates.min(a, b))
      : null;
    const effectiveEnd = cutoffDate ? IsoDates.min(currentEnd, cutoffDate) : currentEnd;

    const suspension =
      events
        .filter((e) => e.type === 'SUSPENSAO' && IsoDates.within(date, e.effectiveFrom, e.effectiveTo))
        .sort(byRecording)
        .pop() ?? null;

    const additions = events
      .filter((e) => e.type === 'ADITIVO_VALOR')
      .sort(
        (a, b) => IsoDates.compare(a.effectiveFrom, b.effectiveFrom) || (a.aditivoNumber ?? 0) - (b.aditivoNumber ?? 0),
      );
    const ceilingAtDate = Dec.sum([
      base.initialCeiling,
      ...additions.filter((a) => a.effectiveFrom <= date).map((a) => a.amount!),
    ]);
    const ceilingTotal = Dec.sum([base.initialCeiling, ...additions.map((a) => a.amount!)]);

    let status: ContractStatus;
    if (date < base.originalStart) status = 'NAO_INICIADO';
    else if (cutoffDate && date > cutoffDate) status = 'ENCERRADO';
    else if (date > currentEnd) status = 'EXPIRADO';
    else if (suspension) status = 'SUSPENSO';
    else status = 'ATIVO';

    return {
      contractId: base.contractId,
      date,
      asOf: asOf.toISOString(),
      status,
      term: {
        start: base.originalStart,
        originalEnd: base.originalEnd,
        currentEnd,
        cutoffDate,
        effectiveEnd,
        extendedBy: lastProrrogacao?.eventId ?? null,
      },
      ceiling: {
        initial: Dec.toMoneyString(base.initialCeiling),
        additions: additions.map((a) => ({
          eventId: a.eventId,
          aditivoNumber: a.aditivoNumber,
          amount: Dec.toMoneyString(a.amount!),
          effectiveFrom: a.effectiveFrom,
        })),
        atDate: Dec.toMoneyString(ceilingAtDate),
        total: Dec.toMoneyString(ceilingTotal),
      },
      activeSuspension: suspension
        ? {
            eventId: suspension.eventId,
            from: suspension.effectiveFrom,
            to: suspension.effectiveTo,
            literalClause: suspension.literalClause,
          }
        : null,
      appliedEventIds: events.map((e) => e.eventId),
    };
  }
}
