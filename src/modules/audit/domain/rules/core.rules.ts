import { CENT_TOLERANCE, Dec } from '../../../../shared/domain/money';
import { AuditRule, Finding, LineAuditContext } from '../audit.types';
import { lineFinding } from './finding.factory';

/**
 * REGRAS GERAIS (núcleo). Valem para qualquer categoria; parâmetros que variam por
 * categoria (tolerância, deflator de SLA) são obtidos da CategoryPolicy do contexto.
 */

/** Fatura sem boletim: não é erro, é pendência de conciliação (o boletim pode chegar depois). */
export class FaturaSemBoletimRule implements AuditRule {
  readonly code = 'FATURA_SEM_BOLETIM';
  readonly requires = [] as const;

  evaluate(ctx: LineAuditContext): Finding[] {
    if (ctx.line.boletimId) {
      if (ctx.measurement) return [];
      return [
        lineFinding(
          ctx,
          'BOLETIM_NAO_ENCONTRADO',
          'WARNING',
          `Boletim ${ctx.line.boletimId} referenciado pela fatura ainda não existe na medição de campo.`,
          {},
          null,
        ),
      ];
    }
    return [
      lineFinding(
        ctx,
        this.code,
        'WARNING',
        'Faturamento precede o boletim de campo: competência, preço e quantidade não podem ser validados. A linha será reauditada quando o boletim for vinculado.',
        { valorMovimento: ctx.line.signedTotal },
        null,
      ),
    ];
  }
}

export class ContratoDivergenteRule implements AuditRule {
  readonly code = 'BOLETIM_DE_OUTRO_CONTRATO';
  readonly requires = [] as const;

  evaluate(ctx: LineAuditContext): Finding[] {
    const m = ctx.measurement;
    if (!m || m.contractId === ctx.line.contractId) return [];
    return [
      lineFinding(
        ctx,
        this.code,
        'CRITICAL',
        `Fatura do contrato ${ctx.line.contractId} referencia o boletim ${m.boletimId}, que pertence ao contrato ${m.contractId}.`,
        { contratoFatura: ctx.line.contractId, contratoBoletim: m.contractId },
        Dec.of(ctx.line.signedTotal),
      ),
    ];
  }
}

export class TotalMovimentoRule implements AuditRule {
  readonly code = 'TOTAL_INCONSISTENTE';
  readonly requires = [] as const;

  evaluate(ctx: LineAuditContext): Finding[] {
    const expected = Dec.money(Dec.of(ctx.line.quantity).times(ctx.line.unitPrice));
    const diff = Dec.of(ctx.line.totalAbs).minus(expected);
    if (diff.abs().lte(CENT_TOLERANCE)) return [];
    return [
      lineFinding(
        ctx,
        this.code,
        'WARNING',
        `Total do movimento (${Dec.toMoneyString(ctx.line.totalAbs)}) difere de quantidade x preço unitário (${Dec.toMoneyString(expected)}).`,
        {
          quantidade: ctx.line.quantity,
          precoUnitario: ctx.line.unitPrice,
          totalInformado: ctx.line.totalAbs,
          totalCalculado: Dec.toMoneyString(expected),
          formula: 'qtd_faturada x vl_unitario_cobrado',
        },
        ctx.line.movementType === 'FATURA' ? diff : diff.negated(),
      ),
    ];
  }
}

/** Vigência avaliada pela data de COMPETÊNCIA (execução), não pela emissão da NF. */
export class VigenciaRule implements AuditRule {
  readonly code = 'VIGENCIA';
  readonly requires = ['measurement', 'fatura'] as const;

  evaluate(ctx: LineAuditContext): Finding[] {
    const s = ctx.state!;
    const m = ctx.measurement!;
    const base = { competencia: m.serviceDate, statusNaCompetencia: s.status, vigencia: s.term };
    const total = Dec.of(ctx.line.totalAbs);

    switch (s.status) {
      case 'SUSPENSO':
        return [
          lineFinding(
            ctx,
            'SERVICO_EM_SUSPENSAO',
            'CRITICAL',
            `Serviço executado em ${m.serviceDate}, durante suspensão contratual (${s.activeSuspension!.from} a ${s.activeSuspension!.to ?? 'indeterminado'}).`,
            { ...base, suspensao: s.activeSuspension },
            total,
          ),
        ];
      case 'ENCERRADO':
        return [
          lineFinding(
            ctx,
            'SERVICO_APOS_ENCERRAMENTO',
            'CRITICAL',
            `Serviço executado em ${m.serviceDate}, após a data de corte do encerramento antecipado (${s.term.cutoffDate}).`,
            base,
            total,
          ),
        ];
      case 'EXPIRADO':
      case 'NAO_INICIADO':
        return [
          lineFinding(
            ctx,
            'SERVICO_FORA_DA_VIGENCIA',
            'CRITICAL',
            `Serviço executado em ${m.serviceDate}, fora da vigência (${s.term.start} a ${s.term.currentEnd}).`,
            base,
            total,
          ),
        ];
      case 'ATIVO': {
        const out: Finding[] = [];
        if (s.term.cutoffDate && ctx.line.issueDate > s.term.cutoffDate) {
          out.push(
            lineFinding(
              ctx,
              'FATURAMENTO_RESIDUAL',
              'INFO',
              `Faturamento residual permitido: NF emitida em ${ctx.line.issueDate}, após o corte (${s.term.cutoffDate}), por serviço executado antes do corte.`,
              base,
              null,
            ),
          );
        }
        if (m.serviceDate > s.term.originalEnd) {
          out.push(
            lineFinding(
              ctx,
              'SERVICO_EM_PRORROGACAO',
              'INFO',
              `Serviço executado no período prorrogado (fim original ${s.term.originalEnd}, fim atual ${s.term.currentEnd}). Prorrogação não acrescenta verba ao teto.`,
              base,
              null,
            ),
          );
        }
        return out;
      }
    }
  }
}

/** Preço cobrado x LPU vigente na competência (com tratamento de reajuste retroativo). */
export class PrecoUnitarioRule implements AuditRule {
  readonly code = 'PRECO_UNITARIO';
  readonly requires = ['measurement', 'fatura'] as const;

  evaluate(ctx: LineAuditContext): Finding[] {
    const m = ctx.measurement!;
    if (!ctx.price) {
      return [
        lineFinding(
          ctx,
          'ITEM_SEM_PRECO_VIGENTE',
          'CRITICAL',
          `Não há preço LPU vigente para o item ${m.itemCode} na competência ${m.serviceDate}.`,
          { item: m.itemCode, competencia: m.serviceDate },
          Dec.of(ctx.line.totalAbs),
        ),
      ];
    }
    const lpu = Dec.of(ctx.price.version.unitPrice);
    const charged = Dec.of(ctx.line.unitPrice);
    const qty = Dec.of(ctx.line.quantity);
    const tolerance = ctx.policy.priceTolerance(ctx.params);
    const memo = {
      item: m.itemCode,
      competencia: m.serviceDate,
      precoLpuVigente: lpu.toFixed(4),
      versaoLpu: ctx.price.version.sourceRef,
      aditivoLpu: ctx.price.version.aditivoNumber,
      precoCobrado: charged.toFixed(4),
      quantidade: qty.toString(),
      tolerancia: tolerance.toString(),
      versoesSobrepostas: ctx.price.overridden.map((v) => ({
        ref: v.sourceRef,
        preco: v.unitPrice,
        inicio: v.validFrom,
      })),
    };

    if (charged.gt(lpu.plus(tolerance))) {
      return [
        lineFinding(
          ctx,
          'SOBREPRECO',
          'CRITICAL',
          `Preço cobrado (${charged.toFixed(2)}) acima da LPU vigente na competência (${lpu.toFixed(2)}).`,
          { ...memo, formula: '(preco_cobrado - preco_lpu) x quantidade' },
          charged.minus(lpu).times(qty),
        ),
      ];
    }
    // Piso aceitável: LPU já deflacionada pelo SLA da competência (glosa aplicada na própria NF).
    const deflator = ctx.policy.slaDeflator(Dec.of(m.slaPct), ctx.params);
    const floor = lpu.times(Dec.of(1).minus(deflator));
    if (charged.lt(floor.minus(tolerance))) {
      const matchesOverridden = ctx.price.overridden.find((v) => {
        const old = Dec.of(v.unitPrice);
        return charged.lte(old.plus(tolerance)) && charged.gte(old.times(Dec.of(1).minus(deflator)).minus(tolerance));
      });
      if (matchesOverridden) {
        // Preserva a proporção efetivamente aplicada (ex.: deflator) sobre o novo preço.
        const ratio = charged.div(matchesOverridden.unitPrice);
        const owedUnit = lpu.times(ratio);
        return [
          lineFinding(
            ctx,
            'REAJUSTE_RETROATIVO_PENDENTE',
            'INFO',
            `Faturado pelo preço anterior (${charged.toFixed(2)}); reajuste retroativo (${ctx.price.version.sourceRef}) fixa ${lpu.toFixed(2)} para esta competência. Diferença devida ao fornecedor.`,
            {
              ...memo,
              versaoCobrada: matchesOverridden.sourceRef,
              precoDevido: owedUnit.toFixed(4),
              formula: '(preco_cobrado - preco_lpu x preco_cobrado/preco_anterior) x quantidade',
            },
            charged.minus(owedUnit).times(qty),
          ),
        ];
      }
      return [
        lineFinding(
          ctx,
          'SUBPRECO',
          'INFO',
          `Preço cobrado (${charged.toFixed(2)}) abaixo da LPU vigente (${lpu.toFixed(2)}), mesmo considerando o deflator de SLA.`,
          { ...memo, deflatorSla: deflator.toString(), pisoAceitavel: floor.toFixed(4) },
          charged.minus(floor).times(qty),
        ),
      ];
    }
    return [];
  }
}

/** Quantidade líquida acumulada (faturas - estornos) por boletim não pode exceder o medido. */
export class QuantidadeRule implements AuditRule {
  readonly code = 'QUANTIDADE_EXCEDENTE';
  readonly requires = ['measurement', 'fatura'] as const;

  evaluate(ctx: LineAuditContext): Finding[] {
    const measured = Dec.of(ctx.measurement!.quantity);
    const prior = ctx.priorBoletimPosition.quantity;
    const after = prior.plus(ctx.line.quantity);
    if (after.lte(measured)) return [];
    const excess = Dec.min(after.minus(measured), ctx.line.quantity);
    return [
      lineFinding(
        ctx,
        this.code,
        'CRITICAL',
        `Quantidade faturada acumulada (${after.toString()}) excede a medida no boletim (${measured.toString()}).`,
        {
          quantidadeMedida: measured.toString(),
          liquidoAnterior: prior.toString(),
          quantidadeLinha: ctx.line.quantity,
          liquidoAposLinha: after.toString(),
          excedente: excess.toString(),
          formula: 'excedente x preco_cobrado',
        },
        excess.times(ctx.line.unitPrice),
      ),
    ];
  }
}

/** Estorno não pode reverter mais do que o líquido faturado para o boletim. */
export class EstornoRule implements AuditRule {
  readonly code = 'ESTORNO_EXCEDENTE';
  readonly requires = [] as const;

  evaluate(ctx: LineAuditContext): Finding[] {
    if (ctx.line.movementType !== 'ESTORNO' || !ctx.line.boletimId) return [];
    const prior = ctx.priorBoletimPosition.quantity;
    const after = prior.minus(ctx.line.quantity);
    if (after.gte(0)) return [];
    const excess = Dec.min(after.negated(), ctx.line.quantity);
    return [
      lineFinding(
        ctx,
        this.code,
        'CRITICAL',
        `Estorno de ${ctx.line.quantity} unidades supera o líquido faturado do boletim (${prior.toString()}).`,
        {
          liquidoFaturadoAntes: prior.toString(),
          quantidadeEstornada: ctx.line.quantity,
          excedente: excess.toString(),
          observacao: 'Na origem o ESTORNO vem em valor absoluto; normalizado com sinal negativo.',
        },
        excess.times(ctx.line.unitPrice).negated(),
      ),
    ];
  }
}

/** Deflator de SLA (meta padrão 98%) deve ser aplicado sobre o preço da LPU. */
export class SlaRule implements AuditRule {
  readonly code = 'GLOSA_SLA_NAO_APLICADA';
  readonly requires = ['measurement', 'price', 'fatura'] as const;

  evaluate(ctx: LineAuditContext): Finding[] {
    const sla = Dec.of(ctx.measurement!.slaPct);
    const deflator = ctx.policy.slaDeflator(sla, ctx.params);
    if (deflator.lte(0)) return [];
    const lpu = Dec.of(ctx.price!.version.unitPrice);
    const expectedUnit = lpu.times(Dec.of(1).minus(deflator));
    const charged = Dec.of(ctx.line.unitPrice);
    const tolerance = ctx.policy.priceTolerance(ctx.params);
    // Sobrepreço é tratado pela regra de preço; aqui só a parcela relativa ao SLA.
    const basis = Dec.min(charged, lpu);
    if (basis.lte(expectedUnit.plus(tolerance))) return [];
    const qty = Dec.of(ctx.line.quantity);
    return [
      lineFinding(
        ctx,
        this.code,
        'CRITICAL',
        `SLA atingido ${sla.toString()}% exige deflator de ${deflator.times(100).toString()}%; valor unitário devido ${expectedUnit.toFixed(4)}, cobrado ${charged.toFixed(4)}.`,
        {
          politica: ctx.policy.key,
          parametros: ctx.params,
          slaAtingido: sla.toString(),
          deflator: deflator.toString(),
          precoLpu: lpu.toFixed(4),
          precoDevido: expectedUnit.toFixed(4),
          quantidade: qty.toString(),
          formula: '(min(preco_cobrado, preco_lpu) - preco_lpu x (1 - deflator)) x quantidade',
        },
        basis.minus(expectedUnit).times(qty),
      ),
    ];
  }
}

/** Teto (inicial + aditivos vigentes na emissão) x consumo líquido acumulado. */
export class SaldoRule implements AuditRule {
  readonly code = 'SALDO_EXCEDIDO';
  readonly requires = ['fatura'] as const;

  evaluate(ctx: LineAuditContext): Finding[] {
    if (ctx.consumedAfter.lte(ctx.ceilingAtIssue)) return [];
    const overflow = Dec.min(ctx.consumedAfter.minus(ctx.ceilingAtIssue), ctx.line.totalAbs);
    return [
      lineFinding(
        ctx,
        this.code,
        'CRITICAL',
        `Consumo acumulado (${Dec.toMoneyString(ctx.consumedAfter)}) ultrapassa o teto contratual vigente na emissão (${Dec.toMoneyString(ctx.ceilingAtIssue)}).`,
        {
          tetoNaEmissao: Dec.toMoneyString(ctx.ceilingAtIssue),
          consumoAposLinha: Dec.toMoneyString(ctx.consumedAfter),
          excedente: Dec.toMoneyString(overflow),
          formula: 'teto_inicial + aditivos(vigentes) - (faturas - estornos)',
        },
        overflow,
      ),
    ];
  }
}

export const CORE_RULES: readonly AuditRule[] = [
  new FaturaSemBoletimRule(),
  new ContratoDivergenteRule(),
  new TotalMovimentoRule(),
  new VigenciaRule(),
  new PrecoUnitarioRule(),
  new QuantidadeRule(),
  new EstornoRule(),
  new SlaRule(),
  new SaldoRule(),
];
