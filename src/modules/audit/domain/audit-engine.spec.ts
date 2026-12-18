import { contract, d, event, invoice, lpu, measurement } from '../../../../test/support/fixtures';
import { ContractAggregate } from '../../contracts/domain/contract.types';
import { AuditEngine } from './audit-engine';
import { Finding, InvoiceLine, Measurement } from './audit.types';
import { BandedSlaPolicy } from './categories/banded-sla.policy';
import { CategoryPolicyConfig, CategoryPolicyRegistry } from './categories/category-policy.registry';
import { LinearSlaPolicy } from './categories/linear-sla.policy';
import { LocacaoPolicy } from './categories/locacao.policy';

const NOW = new Date('2030-01-01T00:00:00Z');
const registry = new CategoryPolicyRegistry([new LinearSlaPolicy(), new BandedSlaPolicy(), new LocacaoPolicy()]);
const engine = new AuditEngine();

function run(c: ContractAggregate, lines: InvoiceLine[], ms: Measurement[], cfg: CategoryPolicyConfig | null = null) {
  return engine.audit({
    contract: c,
    invoiceLines: lines,
    measurements: new Map(ms.map((m) => [m.boletimId, m])),
    policy: registry.resolve(cfg),
    asOf: NOW,
  });
}
const codes = (fs: Finding[]) => fs.map((f) => f.ruleCode).sort();
const byLine = (r: ReturnType<typeof run>, key: string) => r.lines.find((l) => l.lineKey === key)!.findings;

const baseLpu = [lpu('IT-1', '100.0000', '2024-01-01', null, 0), lpu('IT-1', '110.0000', '2024-07-01', null, 1)];

describe('AuditEngine — cenários de borda', () => {
  it('fatura regular não gera achados', () => {
    const r = run(
      contract({}, [], baseLpu),
      [invoice('M1', 'B1', 'FATURA', '2024-03-20', '10', '100')],
      [measurement('B1', '2024-03-10', '10')],
    );
    expect(r.findings).toEqual([]);
    expect(r.totals).toMatchObject({ invoiced: '1000.00', netConsumed: '1000.00', available: '99000.00' });
  });

  it('várias linhas sob o mesmo MIRO (inclusive idênticas) são tratadas individualmente', () => {
    const lines = [
      invoice('M1', 'B1', 'FATURA', '2024-03-20', '5', '100'),
      invoice('M1', 'B1', 'FATURA', '2024-03-20', '5', '100'),
    ];
    const r = run(contract({}, [], baseLpu), lines, [measurement('B1', '2024-03-10', '10')]);
    expect(r.findings).toEqual([]);
    expect(r.lines).toHaveLength(2);
    expect(r.totals.invoiced).toBe('1000.00');
  });

  it('competência x emissão: preço resolvido pela data de EXECUÇÃO, não pela da NF', () => {
    // Serviço em junho (100), NF em agosto (já vigente 110): cobrar 100 está correto.
    const r = run(
      contract({}, [], baseLpu),
      [invoice('M1', 'B1', 'FATURA', '2024-08-05', '10', '100')],
      [measurement('B1', '2024-06-28', '10')],
    );
    expect(r.findings).toEqual([]);
  });

  describe('estornos', () => {
    it('ESTORNO em valor absoluto é normalizado com sinal negativo e devolve saldo', () => {
      const lines = [
        invoice('M1', 'B1', 'FATURA', '2024-03-20', '10', '100'),
        invoice('M2', 'B1', 'ESTORNO', '2024-03-25', '4', '100'),
      ];
      const r = run(contract({}, [], baseLpu), lines, [measurement('B1', '2024-03-10', '10')]);
      expect(r.findings).toEqual([]);
      expect(r.totals).toMatchObject({
        invoiced: '1000.00',
        reversed: '400.00',
        netConsumed: '600.00',
        available: '99400.00',
      });
    });

    it('estorno acima do líquido faturado do boletim é sinalizado', () => {
      const lines = [
        invoice('M1', 'B1', 'FATURA', '2024-03-20', '5', '100'),
        invoice('M2', 'B1', 'ESTORNO', '2024-03-25', '6', '100'),
      ];
      const r = run(contract({}, [], baseLpu), lines, [measurement('B1', '2024-03-10', '5')]);
      const f = byLine(r, lines[1].lineKey);
      expect(codes(f)).toEqual(['ESTORNO_EXCEDENTE']);
      expect(f[0].financialImpact).toBe('-100.00');
    });

    it('estorno seguido de refaturamento dentro da quantidade medida é válido; acima dela não', () => {
      const lines = [
        invoice('M1', 'B1', 'FATURA', '2024-03-20', '10', '100'),
        invoice('M2', 'B1', 'ESTORNO', '2024-03-21', '4', '100'),
        invoice('M3', 'B1', 'FATURA', '2024-03-22', '4', '100'),
        invoice('M4', 'B1', 'FATURA', '2024-03-23', '3', '100'),
      ];
      const r = run(contract({}, [], baseLpu), lines, [measurement('B1', '2024-03-10', '10')]);
      expect(byLine(r, lines[2].lineKey)).toEqual([]);
      const f = byLine(r, lines[3].lineKey);
      expect(codes(f)).toEqual(['QUANTIDADE_EXCEDENTE']);
      expect(f[0].financialImpact).toBe('300.00');
    });
  });

  it('resultado independe da ordem de chegada das linhas (ordem canônica)', () => {
    const lines = [
      invoice('M1', 'B1', 'FATURA', '2024-03-20', '10', '100'),
      invoice('M2', 'B1', 'ESTORNO', '2024-03-25', '4', '100'),
      invoice('M3', 'B1', 'FATURA', '2024-04-01', '6', '100'),
    ];
    const ms = [measurement('B1', '2024-03-10', '12')];
    const a = run(contract({}, [], baseLpu), lines, ms);
    const b = run(contract({}, [], baseLpu), [...lines].reverse(), ms);
    expect(b.findings).toEqual(a.findings);
    expect(b.totals).toEqual(a.totals);
  });

  it('fatura sem boletim gera pendência de conciliação (e não valida preço/vigência)', () => {
    const r = run(contract({}, [], baseLpu), [invoice('M1', null, 'FATURA', '2024-03-20', '10', '999')], []);
    expect(codes(r.findings)).toEqual(['FATURA_SEM_BOLETIM']);
    expect(r.totals.netConsumed).toBe('9990.00'); // consome saldo mesmo assim
  });

  it('boletim referenciado ainda inexistente', () => {
    const r = run(contract({}, [], baseLpu), [invoice('M1', 'B-404', 'FATURA', '2024-03-20', '1', '100')], []);
    expect(codes(r.findings)).toEqual(['BOLETIM_NAO_ENCONTRADO']);
  });

  it('boletim de outro contrato', () => {
    const r = run(
      contract({}, [], baseLpu),
      [invoice('M1', 'B1', 'FATURA', '2024-03-20', '1', '100')],
      [measurement('B1', '2024-03-10', '1', '99', { contractId: 'OUTRO' })],
    );
    expect(codes(r.findings)).toEqual(['BOLETIM_DE_OUTRO_CONTRATO']);
  });

  it('total do movimento inconsistente com qtd x preço', () => {
    const r = run(
      contract({}, [], baseLpu),
      [invoice('M1', 'B1', 'FATURA', '2024-03-20', '3', '100', '310.00')],
      [measurement('B1', '2024-03-10', '3')],
    );
    expect(codes(r.findings)).toEqual(['TOTAL_INCONSISTENTE']);
    expect(r.findings[0].financialImpact).toBe('10.00');
  });

  it('serviço executado durante suspensão', () => {
    const c = contract(
      {},
      [event('SUSPENSAO', { effectiveFrom: d('2024-04-01'), effectiveTo: d('2024-04-15') })],
      baseLpu,
    );
    const r = run(c, [invoice('M1', 'B1', 'FATURA', '2024-04-20', '5', '100')], [measurement('B1', '2024-04-05', '5')]);
    expect(codes(r.findings)).toEqual(['SERVICO_EM_SUSPENSAO']);
    expect(r.findings[0].financialImpact).toBe('500.00');
  });

  describe('encerramento antecipado com faturamento residual', () => {
    const c = contract(
      { originalEnd: d('2025-12-31') },
      [event('ENCERRAMENTO_ANTECIPADO', { effectiveFrom: d('2024-06-30') })],
      baseLpu,
    );

    it('serviço antes do corte, NF depois do corte: permitido (INFO)', () => {
      const r = run(
        c,
        [invoice('M1', 'B1', 'FATURA', '2024-07-15', '2', '100')],
        [measurement('B1', '2024-06-20', '2')],
      );
      expect(codes(r.findings)).toEqual(['FATURAMENTO_RESIDUAL']);
      expect(r.findings[0].severity).toBe('INFO');
    });

    it('serviço executado após o corte: crítico', () => {
      const r = run(
        c,
        [invoice('M1', 'B1', 'FATURA', '2024-07-20', '2', '110')],
        [measurement('B1', '2024-07-10', '2')],
      );
      expect(codes(r.findings)).toEqual(['SERVICO_APOS_ENCERRAMENTO']);
    });
  });

  describe('prorrogação sem verba', () => {
    const c = contract({ initialCeiling: '1000.00' }, [event('PRORROGACAO', { newEndDate: d('2025-06-30') })], baseLpu);

    it('serviço no período prorrogado é válido e informado', () => {
      const r = run(
        c,
        [invoice('M1', 'B1', 'FATURA', '2025-03-20', '1', '110')],
        [measurement('B1', '2025-03-10', '1')],
      );
      expect(codes(r.findings)).toEqual(['SERVICO_EM_PRORROGACAO']);
    });

    it('prorrogação não amplia o teto: consumo no período prorrogado estoura o saldo', () => {
      const lines = [
        invoice('M1', 'B1', 'FATURA', '2024-11-20', '9', '100'),
        invoice('M2', 'B2', 'FATURA', '2025-03-20', '2', '110'),
      ];
      const r = run(c, lines, [measurement('B1', '2024-03-10', '9'), measurement('B2', '2025-03-10', '2')]);
      const f = byLine(r, lines[1].lineKey);
      expect(codes(f)).toEqual(['SALDO_EXCEDIDO', 'SERVICO_EM_PRORROGACAO']);
      expect(f.find((x) => x.ruleCode === 'SALDO_EXCEDIDO')!.financialImpact).toBe('120.00');
    });

    it('serviço após o fim prorrogado: fora da vigência', () => {
      const r = run(
        c,
        [invoice('M1', 'B1', 'FATURA', '2025-07-20', '1', '110')],
        [measurement('B1', '2025-07-10', '1')],
      );
      expect(codes(r.findings)).toEqual(['SERVICO_FORA_DA_VIGENCIA']);
    });
  });

  describe('preço unitário', () => {
    it('sobrepreço em relação à LPU vigente na competência', () => {
      const r = run(
        contract({}, [], baseLpu),
        [invoice('M1', 'B1', 'FATURA', '2024-03-20', '5', '110')],
        [measurement('B1', '2024-03-10', '5')],
      );
      expect(codes(r.findings)).toEqual(['SOBREPRECO']);
      expect(r.findings[0].financialImpact).toBe('50.00');
      expect(r.findings[0].calculation).toMatchObject({ precoLpuVigente: '100.0000', precoCobrado: '110.0000' });
    });

    it('reajuste retroativo: NF emitida pelo preço antigo gera diferença devida ao fornecedor', () => {
      const retro = lpu('IT-1', '115.0000', '2024-10-01', null, 3, { recordedAt: new Date('2025-01-20T00:00:00Z') });
      const r = run(
        contract({}, [], [...baseLpu, retro]),
        [invoice('M1', 'B1', 'FATURA', '2024-11-20', '100', '110')],
        [measurement('B1', '2024-11-10', '100')],
      );
      expect(codes(r.findings)).toEqual(['REAJUSTE_RETROATIVO_PENDENTE']);
      expect(r.findings[0].financialImpact).toBe('-500.00');
    });

    it('reajuste retroativo sobre fatura já deflacionada mantém a proporção do deflator', () => {
      const retro = lpu('IT-1', '115.0000', '2024-10-01', null, 3);
      // SLA 95 (PADRAO => 3%): cobrou 110 x 0,97 = 106,70; devido 115 x 0,97 = 111,55
      const r = run(
        contract({}, [], [...baseLpu, retro]),
        [invoice('M1', 'B1', 'FATURA', '2024-11-20', '10', '106.70')],
        [measurement('B1', '2024-11-10', '10', '95')],
      );
      expect(codes(r.findings)).toEqual(['REAJUSTE_RETROATIVO_PENDENTE']);
      expect(r.findings[0].financialImpact).toBe('-48.50');
    });

    it('item sem preço vigente na competência', () => {
      const r = run(
        contract({}, [], [lpu('IT-1', '100', '2024-05-01', null)]),
        [invoice('M1', 'B1', 'FATURA', '2024-03-20', '1', '100')],
        [measurement('B1', '2024-03-10', '1')],
      );
      expect(codes(r.findings)).toEqual(['ITEM_SEM_PRECO_VIGENTE']);
    });
  });

  describe('SLA e políticas por categoria', () => {
    it('política PADRAO (sem configuração): 1% por ponto abaixo de 98%', () => {
      const r = run(
        contract({}, [], baseLpu),
        [invoice('M1', 'B1', 'FATURA', '2024-03-20', '10', '100')],
        [measurement('B1', '2024-03-10', '10', '95')],
      );
      expect(codes(r.findings)).toEqual(['GLOSA_SLA_NAO_APLICADA']);
      expect(r.findings[0].financialImpact).toBe('30.00');
    });

    it('SLA na meta ou acima não gera glosa; fatura já deflacionada também não', () => {
      const ok = run(
        contract({}, [], baseLpu),
        [invoice('M1', 'B1', 'FATURA', '2024-03-20', '10', '100')],
        [measurement('B1', '2024-03-10', '10', '98')],
      );
      expect(ok.findings).toEqual([]);
      const deflated = run(
        contract({}, [], baseLpu),
        [invoice('M1', 'B1', 'FATURA', '2024-03-20', '10', '97')],
        [measurement('B1', '2024-03-10', '10', '95')],
      );
      expect(codes(deflated.findings)).toEqual([]);
    });

    it('política SLA_FAIXAS parametrizada por categoria', () => {
      const cfg = {
        categoryCode: 'LIMPEZA',
        policyKey: 'SLA_FAIXAS',
        params: {
          bands: [
            { minPct: 98, deflator: 0 },
            { minPct: 95, deflator: 0.05 },
            { minPct: 0, deflator: 0.2 },
          ],
        },
      };
      const r = run(
        contract({}, [], baseLpu),
        [invoice('M1', 'B1', 'FATURA', '2024-08-20', '200', '110')],
        [measurement('B1', '2024-08-10', '200', '95')],
        cfg,
      );
      expect(codes(r.findings)).toEqual(['GLOSA_SLA_NAO_APLICADA']);
      expect(r.findings[0].financialImpact).toBe('1100.00');
      const r2 = run(
        contract({}, [], baseLpu),
        [invoice('M1', 'B1', 'FATURA', '2024-08-20', '10', '110')],
        [measurement('B1', '2024-08-10', '10', '80')],
        cfg,
      );
      expect(r2.findings[0].financialImpact).toBe('220.00');
    });

    it('sobrepreço + SLA não aplicado: impactos não se sobrepõem', () => {
      const r = run(
        contract({}, [], baseLpu),
        [invoice('M1', 'B1', 'FATURA', '2024-03-20', '10', '120')],
        [measurement('B1', '2024-03-10', '10', '95')],
      );
      const impact = Object.fromEntries(r.findings.map((f) => [f.ruleCode, f.financialImpact]));
      expect(impact).toEqual({ SOBREPRECO: '200.00', GLOSA_SLA_NAO_APLICADA: '30.00' });
    });

    it('regra exclusiva da categoria LOCACAO só roda para ela', () => {
      const lines = [invoice('M1', 'B1', 'FATURA', '2024-03-20', '2.5', '100')];
      const ms = [measurement('B1', '2024-03-10', '2.5')];
      expect(codes(run(contract({}, [], baseLpu), lines, ms).findings)).toEqual([]);
      const loc = run(contract({}, [], baseLpu), lines, ms, {
        categoryCode: 'LOCACAO_EQUIPAMENTOS',
        policyKey: 'LOCACAO',
        params: {},
      });
      expect(codes(loc.findings)).toEqual(['QUANTIDADE_FRACIONADA']);
    });
  });

  describe('saldo', () => {
    it('aditivo de valor amplia o teto apenas a partir da sua vigência', () => {
      const c = contract(
        { initialCeiling: '1000.00' },
        [event('ADITIVO_VALOR', { amount: '500', aditivoNumber: 1, effectiveFrom: d('2024-06-01') })],
        baseLpu,
      );
      const lines = [
        invoice('M1', 'B1', 'FATURA', '2024-05-20', '12', '100'),
        invoice('M2', 'B2', 'FATURA', '2024-06-20', '2', '100'),
      ];
      const r = run(c, lines, [measurement('B1', '2024-05-10', '12'), measurement('B2', '2024-05-11', '2')]);
      expect(codes(byLine(r, lines[0].lineKey))).toEqual(['SALDO_EXCEDIDO']);
      expect(byLine(r, lines[1].lineKey)).toEqual([]);
      expect(r.totals.available).toBe('100.00');
    });
  });
});

describe('CategoryPolicyRegistry', () => {
  it('rejeita política inexistente e parâmetros inválidos', () => {
    expect(() => registry.resolve({ categoryCode: 'X', policyKey: 'NAO_EXISTE', params: {} })).toThrow(/inexistente/);
    expect(() => registry.resolve({ categoryCode: 'X', policyKey: 'SLA_FAIXAS', params: { bands: [] } })).toThrow(
      /inválidos/,
    );
  });

  it('exige a política PADRAO e proíbe chaves duplicadas', () => {
    expect(() => new CategoryPolicyRegistry([new BandedSlaPolicy()])).toThrow(/PADRAO/);
    expect(() => new CategoryPolicyRegistry([new LinearSlaPolicy(), new LinearSlaPolicy()])).toThrow(/duplicada/);
  });
});
