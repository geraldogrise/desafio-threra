import { Dec } from '../../../../shared/domain/money';
import { AuditRule, Finding, LineAuditContext } from '../audit.types';
import { lineFinding } from '../rules/finding.factory';
import { LinearSlaPolicy } from './linear-sla.policy';

/** Regra exclusiva de locação: equipamento é locado em unidades inteiras. */
export class QuantidadeFracionadaRule implements AuditRule {
  readonly code = 'QUANTIDADE_FRACIONADA';
  readonly requires = ['measurement', 'fatura'] as const;

  evaluate(ctx: LineAuditContext): Finding[] {
    const qty = Dec.of(ctx.line.quantity);
    if (qty.isInteger()) return [];
    return [
      lineFinding(
        ctx,
        this.code,
        'WARNING',
        `Locação de equipamentos exige quantidade inteira; faturado ${qty.toString()}.`,
        { quantidadeFaturada: qty.toString(), regra: 'categoria LOCACAO: unidades inteiras' },
        null,
      ),
    ];
  }
}

/** Família LOCACAO: SLA linear (herdado) + regra adicional da categoria. */
export class LocacaoPolicy extends LinearSlaPolicy {
  override readonly key = 'LOCACAO';

  override extraRules(): AuditRule[] {
    return [new QuantidadeFracionadaRule()];
  }
}
