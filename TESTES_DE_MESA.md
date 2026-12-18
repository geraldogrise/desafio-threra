# Testes de mesa

Cálculos feitos **à mão** sobre a massa de origem (`db/source/002_origem_seed.sql`), no estado após
a revisão humana (suspensão, encerramento, aditivo 3 e reajuste LPU aprovados; duplicatas rejeitadas).

Cada tabela é conferida, valor a valor, pelo teste executável `test/integration/desk-check.int-spec.ts`
(`npm run test:int`). Se o sistema divergir de um único número, o teste falha.

**Convenções**
- **Competência** = `dt_execucao_servico` do boletim. **Emissão** = `dt_emissao_nf`.
- Linhas processadas em ordem canônica: emissão → MIRO → ordinal.
- **Consumo** = Σ faturas − Σ estornos (o estorno vem positivo da origem e vira negativo).
- **Impacto** positivo = valor a glosar/recuperar; negativo = valor devido ao fornecedor.

---

## Mesa 1 — CT-001 · LIMPEZA · política `SLA_FAIXAS`

**Dados:** vigência 01/01/2024–31/12/2024, prorrogado até 30/06/2025 (sem verba). Suspensão de 01/04 a 15/04/2024.
**Teto:** 1.000.000 + aditivo 1 (100.000) = **1.100.000**. Aditivo 3 (+50.000, vigente a partir de 15/01/2025, data do documento) → **1.150.000**.
**LPU LIMP-01:** 100,00 desde 01/01/2024 (fim NULL); 110,00 desde 01/07/2024 (fim NULL); 115,00 retroativo a 01/10/2024 (aditivo 3).
**SLA por faixas:** ≥98 → 0%; ≥95 → 5%; ≥90 → 10%; abaixo → 20%.

| # | MIRO | Boletim / competência | Status | LPU | Cálculo à mão | Consumo após | Achados |
|---|---|---|---|---|---|---|---|
| 1 | 1001 | BM-001-01 / 10/03/24 | ATIVO | 100 | 50×100 = 5.000; líquido do boletim 0+50=50 ≤ 100 | 5.000 | OK |
| 2 | 1001 | BM-001-01 / 10/03/24 | ATIVO | 100 | linha idêntica (ordinal 2): 50+50=100 ≤ 100 | 10.000 | OK |
| 3 | 1002 | BM-001-02 / 05/04/24 | SUSPENSO | 100 | 05/04 ∈ [01/04, 15/04] → glosa integral 50×100 | 15.000 | SERVICO_EM_SUSPENSAO = 5.000 |
| 4 | 1005 | estorno BM-001-01 | — | 100 | −40×100 = −4.000; líquido 100−40=60 ≥ 0 | 11.000 | OK |
| 5 | 1006 | estorno BM-001-02 | — | 100 | líquido 50−60 = −10 → excede 10×100 | 5.000 | ESTORNO_EXCEDENTE = −1.000 |
| 6 | 1003 | BM-001-03 / 10/08/24 | ATIVO | 110 | SLA 95 → 5%; devido 110×0,95=104,50; (110−104,50)×200 | 27.000 | GLOSA_SLA_NAO_APLICADA = 1.100 |
| 7 | 1009 | BM-001-01 / 10/03/24 | ATIVO | 100 | líquido 60+50=110 > 100 → excede 10×100 | 32.000 | QUANTIDADE_EXCEDENTE = 1.000 |
| 8 | 1004 | BM-001-04 / 10/11/24 | ATIVO | 115 | cobrou 110 (preço anterior); (110−115)×100 | 43.000 | REAJUSTE_RETROATIVO_PENDENTE = −500 |
| 9 | 1007 | (NULL) | — | — | sem boletim: não valida preço nem vigência | 44.100 | FATURA_SEM_BOLETIM |
| 10 | 1008 | BM-001-05 / 10/03/25 | ATIVO | 115 | 10/03/25 > 31/12/24 e ≤ 30/06/25 (prorrogado); (110−115)×10 | 45.200 | SERVICO_EM_PRORROGACAO; REAJUSTE_RETROATIVO_PENDENTE = −50 |

**Saldo:** 1.150.000 − 45.200 = **1.104.800**. O razão tem 13 lançamentos (teto + aditivo 1 + aditivo 3 + 10 linhas), e a projeção bate com a soma.

## Mesa 2 — CT-002 · MANUTENCAO · política `PADRAO`

**Dados:** vigência 01/01/2024–31/12/2025, encerramento antecipado com **corte em 30/06/2024**. Teto **50.000**. LPU MAN-01 = 1.000. SLA 100% em todas as medições (deflator 0).

| # | MIRO | Competência | Emissão | Status | Cálculo à mão | Consumo após | Achados |
|---|---|---|---|---|---|---|---|
| 1 | 2004 | 10/02/24 | 20/02/24 | ATIVO | cobrou 1.100 > 1.000 → (1.100−1.000)×5 | 5.500 | SOBREPRECO = 500 |
| 2 | 2003 | 10/05/24 | 20/05/24 | ATIVO | 30×1.000 | 35.500 | OK |
| 3 | 2001 | 20/06/24 | 15/07/24 | ATIVO | competência ≤ corte, emissão > corte → residual permitido; 55.500 − 50.000 = 5.500 | 55.500 | FATURAMENTO_RESIDUAL; SALDO_EXCEDIDO = 5.500 |
| 4 | 2002 | 10/07/24 | 20/07/24 | ENCERRADO | competência > corte; excedente min(65.500−50.000; 10.000) | 65.500 | SERVICO_APOS_ENCERRAMENTO = 10.000; SALDO_EXCEDIDO = 10.000 |

**Saldo:** 50.000 − 65.500 = **−15.500**.

## Mesa 3 — CT-003 · LOCACAO_EQUIPAMENTOS · política `LOCACAO`

**Dados:** vigência 01/02/2024–31/01/2025. Teto **200.000**.
**LPU EQP-01:** 2.500 de 01/02/2024 a 31/12/2024 (fim declarado); 2.600 desde 01/09/2024. Na sobreposição, vale a versão mais nova.

| # | MIRO | Competência | Status | LPU | Cálculo à mão | Consumo após | Achados |
|---|---|---|---|---|---|---|---|
| 1 | 3001 | 15/03/24 | ATIVO | 2.500 | 2,5 un. → locação exige quantidade inteira (regra da categoria) | 6.250 | QUANTIDADE_FRACIONADA |
| 2 | 3002 | 15/10/24 | ATIVO | 2.600 | 3×2.600 = 7.800, mas o total informado é 7.900 → +100 | 14.150 | TOTAL_INCONSISTENTE = 100 |
| 3 | 3003 | 10/02/25 | EXPIRADO | 2.600 | 10/02/25 > 31/01/25 → glosa integral | 16.750 | SERVICO_FORA_DA_VIGENCIA = 2.600 |
| 4 | 3004 | — | — | — | boletim BM-001-05 pertence ao CT-001 | 19.350 | BOLETIM_DE_OUTRO_CONTRATO = 2.600 |

**Saldo:** 200.000 − 19.350 = **180.650**.

## Mesa 4 — estado e preço por data de competência (limites de intervalo)

| Contrato | Data | Status esperado | Preço | Teto na data | Por quê |
|---|---|---|---|---|---|
| CT-001 | 31/12/2023 | NAO_INICIADO | — | 1.000.000 | antes do início; aditivo 1 só vale a partir de 01/01/2024 |
| CT-001 | 31/03/2024 | ATIVO | 100 | 1.100.000 | véspera da suspensão |
| CT-001 | 01/04/2024 | SUSPENSO | 100 | 1.100.000 | 1º dia (intervalo fechado) |
| CT-001 | 15/04/2024 | SUSPENSO | 100 | 1.100.000 | último dia |
| CT-001 | 16/04/2024 | ATIVO | 100 | 1.100.000 | retomada |
| CT-001 | 30/06/2024 | ATIVO | 100 | 1.100.000 | véspera do reajuste |
| CT-001 | 01/07/2024 | ATIVO | 110 | 1.100.000 | reajuste 1 sobrepõe versão com fim NULL |
| CT-001 | 30/09/2024 | ATIVO | 110 | 1.100.000 | véspera do retroativo |
| CT-001 | 01/10/2024 | ATIVO | 115 | 1.100.000 | reajuste retroativo (aditivo 3) |
| CT-001 | 30/06/2025 | ATIVO | 115 | 1.150.000 | último dia prorrogado; aditivo 3 vigente desde 15/01/2025 |
| CT-001 | 01/07/2025 | EXPIRADO | 115 | 1.150.000 | após a prorrogação |
| CT-002 | 30/06/2024 | ATIVO | 1.000 | 50.000 | data de corte |
| CT-002 | 01/07/2024 | ENCERRADO | 1.000 | 50.000 | após o corte |
| CT-003 | 31/08/2024 | ATIVO | 2.500 | 200.000 | antes da nova LPU |
| CT-003 | 01/09/2024 | ATIVO | 2.600 | 200.000 | nova LPU prevalece na sobreposição |
| CT-003 | 31/01/2025 | ATIVO | 2.600 | 200.000 | último dia |
| CT-003 | 01/02/2025 | EXPIRADO | 2.600 | 200.000 | após o fim |

## Mesa 5 — ingestão, IA e revisão humana

| Etapa | Esperado | Por quê |
|---|---|---|
| Rejeições | CT-004 (data 31/02/2024), LPU id 6 (CT-999), boletim BM-999-01 (CT-999) | data inexistente; contrato inexistente (a origem não tem FK) |
| Faturas | 18 linhas; MIRO-1001 gera 2 linhas distintas (#1, #2) | linhas idênticas recebem ordinal |
| Chamadas de IA | 5 SUCCESS + 1 CACHE_HIT | GED-004 tem texto idêntico ao GED-002 (mesmo hash) |
| Propostas | suspensão (1); encerramento (2: observação + GED-003); aditivo 3 (2); reajuste (2) | GED-001 (contrato original) não gera evento |
| Revisão | 4 aprovadas, 3 rejeitadas como DUPLICADO | mesma chave natural |

## Mesa 6 — tabelas de SLA (unitário, `audit-engine.spec.ts`)

| Política | SLA | Cálculo | Deflator |
|---|---|---|---|
| PADRAO (1%/ponto, máx. 10%) | 98 | max(0, 98−98)×1% | 0% |
| PADRAO | 95 | (98−95)×1% | 3% → 10×100×3% = **30,00** |
| SLA_FAIXAS | 95 | faixa ≥95 | 5% → 200×110×5% = **1.100,00** |
| SLA_FAIXAS | 80 | faixa ≥0 | 20% → 10×110×20% = **220,00** |
| PADRAO, já deflacionado (cobrou 97) | 95 | piso 100×0,97 = 97 | sem achado |
| Retroativo sobre valor deflacionado | 95 | cobrou 106,70 (=110×0,97); devido 115×0,97 = 111,55 | (106,70−111,55)×10 = **−48,50** |
