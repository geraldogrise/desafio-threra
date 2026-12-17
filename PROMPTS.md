# PROMPTS.md — Uso de IA no desenvolvimento e em produção

## 1. IA usada no desenvolvimento

O código, os testes e a documentação foram produzidos com **Claude Code (Anthropic)**, em sessão
interativa, a partir do PDF do desafio.

### Prompts principais

1. **Prompt inicial (do candidato):**
   > "Faça esse desafio técnico com base nas boas práticas da linguagem, arquitetura do sistema, com tudo que pede no desafio."
2. **Escolha de trilha** (pergunta do agente → resposta): *Trilha A — Backend Sênior* (NestJS + PostgreSQL + Jest).
3. Instruções de trabalho seguidas pelo agente (resumo do plano adotado):
   - Modelar um schema próprio (`auditoria`) sem tocar na origem; simular a origem fielmente, com suas imperfeições.
   - Domínio puro e determinístico (datas civis ISO, `decimal.js`) testado antes da infraestrutura.
   - IA só gera propostas; aprovação humana transacional; provedor `mock|gemini` por `.env`.
   - Testes Jest de todos os cenários de borda + testes de integração com concorrência real no Postgres.

### Ajustes manuais / correções feitas durante a sessão

| # | Problema encontrado | Como apareceu | Correção |
|---|---|---|---|
| 1 | Fatura já deflacionada pelo SLA era marcada como `SUBPRECO` | teste unitário falhou | Regra de preço aceita a faixa `[LPU×(1−deflator), LPU]`; reajuste retroativo mantém a proporção cobrada. |
| 2 | Linha SAP com `id_boletim_ref` preenchido depois virava **linha nova** (débito em dobro) | teste de integração mascarava com `DELETE` manual; revisão do teste | `id_boletim_ref` saiu da chave da linha; o vínculo é atualizado no upsert. Teste agora prova que o saldo não muda. |
| 3 | Dependência cruzada (ingestão → módulo de IA) para chaves naturais | revisão de arquitetura | `NaturalKeys` e a porta `ContractChangeListener` movidas para o domínio de contratos. |
| 4 | `ECONNRESET` intermitente no Docker/Windows | execução da demo | URLs com `127.0.0.1` em vez de `localhost` (IPv6). |
| 5 | Preço do Gemini e ciclo de vida do modelo | pesquisa web | Valores FinOps conferidos; risco de descontinuação do 2.5 Flash registrado → modelo configurável (`AI_MODEL`). |

> Toda decisão de regra de negócio (ex.: "prevalece a LPU com início mais recente", "corte mais restritivo",
> "aditivo sem data vale da data do instrumento") está documentada no código e coberta por teste.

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
