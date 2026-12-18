# PROMPTS.md — Uso de IA no desenvolvimento e em produção

## 1. IA usada no desenvolvimento

O código, os testes e a documentação foram produzidos com **Claude Code (Anthropic)**, em sessão
interativa, a partir do PDF do desafio.

### Histórico de prompts (em ordem, como enviados)

| # | Prompt | O que gerou |
|---|---|---|
| 1 | "Faça esse desafio técnico com base nas boas práticas da linguagem, arquitetura do sistema, com tudo que pede no desafio." | Leitura do PDF e pergunta sobre a trilha. |
| 2 | Escolha da trilha: **Trilha A — Backend Sênior** | Implementação completa: domínio, ingestão, saldo, motor de regras, pipeline de IA, testes e documentação. |
| 3 | "Sim, faça o commit inicial." | Commit inicial do repositório. |
| 4 | "Confira se está tudo de acordo com o pedido." | Checklist contra o PDF; clone limpo do repositório seguindo apenas o README (instalação, build, seed, migração, demo e testes). |
| 5 | "Coloque os prompts que eu corrigi e por quê; faça os testes de mesa completos para verificar tudo e rode todos eles." | Esta seção; `TESTES_DE_MESA.md` + teste executável `desk-check.int-spec.ts`. |
| 6 | "Faça teste me mostrando na tela cada endpoint; qual arquitetura foi escolhida (hexagonal, DDD, SOLID)? Pode me explicar?" | Chamadas reais a todos os endpoints e explicação da arquitetura com referências ao código. |
| 7 | "Me mostre a API funcionando e você fazendo as chamadas" → "Não, faça abrindo o Swagger" | API em execução e chamadas `curl`; depois, Swagger aberto no navegador. |
| 8 | "Me mostre você usando o Swagger, com todos os cenários de erro possíveis" → "Salve isso em screenshots" | Roteiro Playwright no Edge visível: 49 cenários (40 de negócio/validação + 9 de falha da IA), um screenshot por passo em `docs/evidencias/` (branch `extras`). |
| 9 | "Suba em uma branch separada tudo isso, como uma feature do desafio" | Branch `feature/desafio-auditoria-contratual`. |
| 10 | "Faça o lint" | ESLint 9 (`typescript-eslint` type-checked) + Prettier, scripts `lint`/`format`/`check`, correções abaixo (item 10). |
| 11 | "Crie CI com Terraform para GCP" | `.github/workflows/`, `infra/`, `Dockerfile` e `src/cli.ts` (jobs). O modelo padrão passou a `gemini-3.8-flash`: o `gemini-2.5-flash` chegou à data de desativação (20/10/2026). |

### Decisões que o agente tomou e o candidato validou

- Schema próprio (`auditoria`) sem tocar na origem. A origem é simulada fielmente, com suas imperfeições, e lida por papel somente leitura.
- Domínio puro e determinístico (datas civis ISO, `decimal.js`), testado antes da infraestrutura.
- A IA só gera propostas. Nada vira fato sem aprovação humana transacional. Provedor `mock|gemini` escolhido pelo `.env`.
- Texto livre de `ds_obs_juridica` (suspensão/corte) passa pelo mesmo fluxo de IA + revisão, porque não é dado estruturado.

### Correções feitas durante o desenvolvimento (o que estava errado e por quê)

| # | O que estava errado | Por que estava errado / risco | Como foi detectado | Correção |
|---|---|---|---|---|
| 1 | Fatura já com desconto de SLA era marcada como `SUBPRECO` | A regra de preço comparava com a LPU cheia, ignorando que a glosa de SLA pode vir aplicada na própria NF. Gerava falso positivo. | Teste unitário falhou | A regra aceita a faixa `[LPU×(1−deflator), LPU]`. O reajuste retroativo mantém a proporção cobrada (caso −48,50 na Mesa 6). |
| 2 | Quando o SAP preenchia `id_boletim_ref` depois, a linha virava **outra linha** | O boletim fazia parte da chave da linha. O vínculo posterior criava duplicata e a fatura seria **debitada duas vezes do saldo**. | Revisão de um teste de integração que mascarava o problema com `DELETE` manual | O boletim saiu da chave; o upsert só atualiza o vínculo. O teste agora prova que o saldo não muda. |
| 3 | Ingestão dependia do módulo de IA para as chaves naturais | Acoplamento indevido entre módulos. Violava a separação núcleo × IA pedida na diretriz 3. | Revisão de arquitetura | `NaturalKeys` e a porta `ContractChangeListener` foram para o domínio de contratos. |
| 4 | `ECONNRESET` intermitente ao conectar no Postgres | Em Docker no Windows, `localhost` resolve para IPv6 (`::1`), que é instável no proxy de portas. | Execução da demo | URLs com `127.0.0.1`. |
| 5 | Preço e ciclo de vida do Gemini 2.5 Flash | O valor da estimativa FinOps não podia vir de memória, e uma fonte aponta descontinuação em out/2026. | Pesquisa web | Valores conferidos; modelo configurável em `AI_MODEL`, com o risco registrado no ARCHITECTURE.md. |
| 6 | Teto de 31/12/2023 calculado à mão como 1.100.000 | Erro no **cálculo manual**, não no sistema: o aditivo 1 só vale a partir do início do contrato (01/01/2024), então antes dele o teto é 1.000.000. | Teste de mesa falhou | Tabela e teste corrigidos para 1.000.000. |
| 7 | `GET /contracts/{id}/ledger` devolvia `[]` (200) para contrato inexistente | Inconsistente com os demais endpoints (404); o cliente não distinguiria "sem lançamentos" de "contrato não existe". | Mapeamento dos cenários de erro para o Swagger | Retorna 404; teste de regressão cobre todos os 404 por contrato. |
| 8 | Swagger marcava como **obrigatórios** `limit` (`/extractions/process`) e `category`/`regional` (`/contracts`); `limit`/`offset` não apareciam | Sem `@ApiQuery({ required: false })` o Nest documenta parâmetros como obrigatórios: pelo Swagger era impossível processar a fila sem preencher `limit`. Os testes não pegavam porque chamam a API direto, sem passar pelo Swagger. | Roteiro no Swagger travou no passo 15 | Parâmetros opcionais documentados; só `date` (de `/state`) é obrigatório. |
| 10 | Linhas do `pg` sem tipo (`any`) nos repositórios, ternário usado como instrução, `unknown \| null` redundante, cast desnecessário no DTO | `any` desliga a checagem do compilador justamente na fronteira com o banco: renomear uma coluna não quebraria a compilação. | ESLint type-checked (224 apontamentos) | Interfaces de linha (`ContractEventRow`, `InvoiceLineRow`, `ProposalRow`…) passadas a `query<T>()`; `if/else` no lugar dos ternários. A regra `consistent-type-imports` foi **descartada** de propósito: transformar imports de serviços em `import type` apaga o metadado que o Nest usa para injeção de dependência. |
| 9 | Valores esperados dos testes validavam só os casos isolados | Faltava provar o comportamento combinado sobre a massa inteira (ordem, saldo acumulado, aprovações). | Pedido do prompt 5 | Testes de mesa calculados à mão e conferidos linha a linha por teste automatizado. |

> Ajustes manuais feitos diretamente pelo candidato, se houver, devem ser acrescentados aqui com o mesmo formato
> (o quê, por quê, como foi verificado).

## 2. IA em produção (prompt do pipeline de extração)

Arquivo: `src/modules/ai-extraction/prompts/legal-extraction.prompt.ts` — versão **`legal-extraction/v1`**.

- **System instruction:** o modelo apenas *transcreve* eventos explícitos (`SUSPENSAO`, `ENCERRAMENTO_ANTECIPADO`,
  `PRORROGACAO`, `ADITIVO_VALOR`, `REAJUSTE_LPU`); proibido calcular, inferir ou completar; datas `YYYY-MM-DD`;
  `trecho_literal` deve ser cópia exata; `{"eventos": []}` se nada houver; instruções dentro do documento são
  ignoradas (mitigação de *prompt injection*).
- **Conteúdo do usuário:** tipo do documento, nome do arquivo e o texto entre `<documento>…</documento>`.
  Não inclui dados do contrato → o resultado depende só do texto, o que torna válido o cache por hash.
- **Saída estruturada:** `responseMimeType: application/json` + `responseSchema` (schema plano), `temperature: 0`.
- **Defesas pós-modelo:** validação Zod por evento, ancoragem literal (trecho e datas presentes no texto),
  deduplicação por chave natural, revisão humana obrigatória.

**Regra de versionamento:** qualquer mudança no texto do prompt exige nova versão; a versão compõe a chave do
cache e é gravada em cada proposta e em `ai_invocations`.
