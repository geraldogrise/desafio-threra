import { regexExtract } from '../infra/regex-legal-extractor';
import { InvalidLlmOutputError, parseExtraction } from './extraction.schema';
import { groundEvents } from './grounding';
import { naturalKeyOf, toFact } from './proposal-mapper';

const ADITIVO =
  'TERMO ADITIVO Nº 3 AO CONTRATO CT-001. CLÁUSULA PRIMEIRA: Fica acrescido ao valor contratual o montante de R$ 50.000,00. CLÁUSULA SEGUNDA: Fica reajustado o item LIMP-01 para R$ 115,00 com efeitos retroativos a 01/10/2024.';

describe('parseExtraction (validação da saída da IA)', () => {
  it('rejeita JSON inválido ou sem raiz "eventos"', () => {
    expect(() => parseExtraction('não é json')).toThrow(InvalidLlmOutputError);
    expect(() => parseExtraction('{"foo": []}')).toThrow(InvalidLlmOutputError);
  });

  it('aceita bloco markdown ```json e valida item a item (um inválido não derruba os demais)', () => {
    const raw =
      '```json\n' +
      JSON.stringify({
        eventos: [
          {
            tipo: 'ENCERRAMENTO_ANTECIPADO',
            data_corte: '2024-06-30',
            trecho_literal: 'data de corte em 30/06/2024',
            confianca: 0.9,
          },
          {
            tipo: 'ENCERRAMENTO_ANTECIPADO',
            data_corte: '2024-02-31',
            trecho_literal: 'data de corte em 31/02/2024',
            confianca: 0.9,
          },
          {
            tipo: 'SUSPENSAO',
            data_inicio: '2024-04-15',
            data_fim: '2024-04-01',
            trecho_literal: 'suspenso de 15/04 a 01/04',
            confianca: 0.9,
          },
          { tipo: 'MULTA', trecho_literal: 'multa de 10% sobre o valor', confianca: 0.5 },
        ],
      }) +
      '\n```';
    const r = parseExtraction(raw);
    expect(r.accepted).toHaveLength(1);
    expect(r.rejected.map((x) => x.reason)).toEqual([
      expect.stringContaining('inexistente'),
      expect.stringContaining('anterior'),
      'tipo desconhecido: MULTA',
    ]);
  });

  it('normaliza valores monetários em formato brasileiro e aceita campos nulos do schema plano', () => {
    const r = parseExtraction(
      JSON.stringify({
        eventos: [
          {
            tipo: 'ADITIVO_VALOR',
            numero_aditivo: 3,
            valor: '50.000,00',
            data_vigencia: null,
            data_corte: null,
            trecho_literal: 'acrescido R$ 50.000,00',
            confianca: 0.8,
          },
        ],
      }),
    );
    expect(r.accepted[0]).toMatchObject({ valor: '50000.00', data_vigencia: null });
  });
});

describe('groundEvents (anti-alucinação)', () => {
  it('descarta trecho inexistente no documento e trecho real com data inventada', () => {
    const doc = 'Contrato suspenso de 01/04/2024 a 15/04/2024 por determinação da fiscalização.';
    const { accepted } = parseExtraction(
      JSON.stringify({
        eventos: [
          {
            tipo: 'SUSPENSAO',
            data_inicio: '2024-04-01',
            data_fim: '2024-04-15',
            trecho_literal: 'Contrato  suspenso de 01/04/2024 a 15/04/2024',
            confianca: 0.9,
          },
          {
            tipo: 'SUSPENSAO',
            data_inicio: '2024-05-01',
            data_fim: null,
            trecho_literal: 'suspenso a partir de 01/05/2024',
            confianca: 0.9,
          },
          {
            tipo: 'SUSPENSAO',
            data_inicio: '2024-04-02',
            data_fim: '2024-04-15',
            trecho_literal: 'suspenso de 01/04/2024 a 15/04/2024',
            confianca: 0.9,
          },
        ],
      }),
    );
    const g = groundEvents(doc, accepted);
    expect(g.grounded).toHaveLength(1);
    expect(g.ungrounded).toHaveLength(2);
  });
});

describe('regexExtract (provedor mock)', () => {
  it('extrai aditivo de valor e reajuste retroativo ancorados', () => {
    const { accepted } = parseExtraction(JSON.stringify(regexExtract(ADITIVO)));
    expect(accepted.map((e) => e.tipo).sort()).toEqual(['ADITIVO_VALOR', 'REAJUSTE_LPU']);
    expect(groundEvents(ADITIVO, accepted).ungrounded).toEqual([]);
    expect(accepted.find((e) => e.tipo === 'REAJUSTE_LPU')).toMatchObject({
      cd_item_servico: 'LIMP-01',
      vl_unitario: '115',
      data_inicio_vigencia: '2024-10-01',
      numero_aditivo: 3,
    });
  });

  it('extrai suspensão, encerramento e prorrogação de observações jurídicas', () => {
    const txt =
      'Contrato suspenso de 01/04/2024 a 15/04/2024 por determinação da fiscalização (Of. 123/2024). Termo de encerramento antecipado assinado. Data de corte: 30/06/2024. Prazo prorrogado até 30/06/2025.';
    const { accepted } = parseExtraction(JSON.stringify(regexExtract(txt)));
    expect(accepted.map((e) => e.tipo)).toEqual(['SUSPENSAO', 'ENCERRAMENTO_ANTECIPADO', 'PRORROGACAO']);
    expect(groundEvents(txt, accepted).ungrounded).toEqual([]);
  });

  it('não extrai nada de um contrato original sem eventos', () => {
    expect(
      regexExtract('CONTRATO DE PRESTAÇÃO DE SERVIÇOS Nº CT-001. Vigência de 01/01/2024 a 31/12/2024.').eventos,
    ).toEqual([]);
  });
});

describe('proposal-mapper', () => {
  it('a mesma suspensão vinda de documentos diferentes gera a mesma chave natural (deduplicação)', () => {
    const e = {
      tipo: 'SUSPENSAO' as const,
      data_inicio: '2024-04-01',
      data_fim: '2024-04-15',
      trecho_literal: 'x'.repeat(10),
      confianca: 1,
    };
    expect(naturalKeyOf('CT-1', e)).toBe(naturalKeyOf('CT-1', { ...e, trecho_literal: 'y'.repeat(12) }));
  });

  it('aditivo sem data de vigência usa a data do instrumento', () => {
    const f = toFact(
      'CT-1',
      {
        tipo: 'ADITIVO_VALOR',
        numero_aditivo: 3,
        valor: '50000',
        data_vigencia: null,
        trecho_literal: 'x'.repeat(10),
        confianca: 1,
      },
      '2025-01-15' as never,
    );
    expect(f).toMatchObject({
      kind: 'EVENT',
      event: { effectiveFrom: '2025-01-15', amount: '50000', naturalKey: 'ADITIVO_VALOR:CT-1:3' },
    });
  });
});
