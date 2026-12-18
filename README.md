# Auditoria Contratual — Núcleo (Trilha A: Backend Sênior)

NestJS + TypeScript + PostgreSQL + Jest. Audita medições e faturas SAP contra contratos vivos (aditivos de LPU,
prorrogações sem verba, suspensões, encerramento antecipado com faturamento residual e estornos), com motor
determinístico, regras por categoria e pipeline de IA (Gemini) com aprovação humana.

- Arquitetura, DER, FinOps e escala: [ARCHITECTURE.md](ARCHITECTURE.md)
- Uso de IA (desenvolvimento e produção): [PROMPTS.md](PROMPTS.md)
- Testes de mesa (cálculos à mão, conferidos por teste automatizado): [TESTES_DE_MESA.md](TESTES_DE_MESA.md)
- Evidências no Swagger (49 cenários, um screenshot por passo): [docs/evidencias](docs/evidencias/README.md)

## Requisitos

Node.js ≥ 20.12, Docker (para o PostgreSQL 16).

## Execução

```bash
npm install
cp .env.example .env            # AI_PROVIDER=mock por padrão (sem custo/rede)
docker compose up -d            # PostgreSQL em 127.0.0.1:5433
npm run db:seed-source          # cria a ORIGEM simulada (schema origem + papel somente leitura)
npm run db:migrate -- --reset   # cria o schema de auditoria
npm run demo                    # roteiro completo: ingestão → auditoria → IA → revisão → reauditoria
npm run start:dev               # API em http://localhost:3000, Swagger em /docs
```

### Usar Gemini de verdade

```dotenv
AI_PROVIDER=gemini
AI_MODEL=gemini-2.5-flash             # confira o modelo vigente
GEMINI_API_KEY=...                    # ou:
GOOGLE_GENAI_USE_VERTEXAI=true
GOOGLE_CLOUD_PROJECT=meu-projeto      # credenciais via `gcloud auth application-default login`
```

Para exercitar a resiliência com o mock: `MOCK_AI_FAILURE_RATE=0.5`.

## Testes

```bash
npm test             # 101 testes unitários (domínio, motor, IA, resiliência) — sem banco
npm run test:int     # 24 testes de integração (inclui os testes de mesa) no PostgreSQL (banco isolado auditoria_test), inclui concorrência
npm run test:cov     # cobertura
```

Qualidade de código (ESLint com regras *type-checked* do `typescript-eslint` + Prettier):

```bash
npm run lint         # ESLint (inclui no-floating-promises, no-misused-promises, no-unsafe-*)
npm run format:check # Prettier
npm run check        # tipos + lint + formatação + testes unitários
```

| Cenário de borda | Onde é testado |
|---|---|
| Datas `DD/MM/YYYY`, datas inexistentes (31/02) | `iso-date.spec`, `pipeline.int-spec` |
| LPU com `dt_fim` NULL sobreposta / reajuste retroativo / lacunas | `price-resolver.spec`, `audit-engine.spec` |
| Suspensão (fechada e indeterminada) | `contract-state.resolver.spec`, `audit-engine.spec`, `pipeline.int-spec` |
| Encerramento antecipado com faturamento residual | idem |
| Prorrogação sem verba (prazo estende, teto não) / sobrescrita na origem | idem + bitemporal `asOf` |
| Estornos absolutos → negativos, estorno excedente, refaturamento | `audit-engine.spec`, `pipeline.int-spec` |
| Várias linhas no mesmo MIRO (inclusive idênticas), boletim NULL e vínculo posterior | `audit-engine.spec`, `pipeline.int-spec` |
| SLA (deflator linear e por faixas), sobrepreço, quantidade, saldo, regra exclusiva de categoria | `audit-engine.spec` |
| IA: JSON inválido, alucinação, cache, retry, dead-letter, circuit breaker | `extraction.spec`, `extraction.service.spec`, `resilience.spec` |
| Aprovação humana: correções, duplicatas, dupla aprovação | `review.service.spec`, `pipeline.int-spec` |
| Testes de mesa: cada linha de fatura dos 3 contratos, estado por data, contagens de IA | `desk-check.int-spec` |
| Concorrência: débitos paralelos, idempotência, auditorias, workers, aprovações, ingestões | `concurrency.int-spec` |

### Evidências visuais no Swagger

```bash
npm run start                                             # API em http://localhost:3000
npm run evidencias:swagger                                # 40 cenários (Edge visível) -> docs/evidencias/swagger
# Falhas da IA: reinicie a API com
#   MOCK_AI_FAILURE_RATE=1 AI_MAX_RETRIES=0 AI_CIRCUIT_FAILURE_THRESHOLD=3 EXTRACTION_MAX_ATTEMPTS=1
npm run evidencias:swagger-falhas-ia
```
Zere o banco antes de cada fase (`npm run db:seed-source && npm run db:migrate -- --reset`).
Também há `npm run api:tour`, que faz as mesmas chamadas e mostra o resultado no terminal.

## Principais endpoints

| Método | Rota | Função |
|---|---|---|
| POST | `/ingestion/run?audit=true` | Ingere a origem (incremental) e reaudita contratos alterados |
| GET | `/ingestion/rejections` | Linhas rejeitadas, com motivo |
| GET | `/contracts/:id/state?date=&asOf=` | Estado vigente na competência (+ preços LPU) |
| GET | `/contracts/:id/timeline` | Linha do tempo jurídica consolidada |
| GET | `/contracts/:id/balance` · `/ledger` | Saldo + verificação de consistência · razão |
| POST | `/audits/contracts/:id` · `/audits/run-all` | Audita (idempotente) |
| GET | `/audits/findings` · `/audits/contracts/:id/preview` | Exceções · memória de cálculo completa |
| POST | `/extractions/process` | Processa a fila de documentos com IA |
| GET | `/extractions/proposals?status=PENDING_REVIEW` | Propostas para revisão |
| POST | `/extractions/proposals/:id/approve` · `/reject` | Decisão humana |
| GET | `/extractions/usage` · `/extractions/documents` | Telemetria FinOps · fila e dead-letter |

## Estrutura

```
src/
  shared/          domínio compartilhado (IsoDate, Decimal, hash), resiliência, HTTP
  infra/database/  pools (domínio RW + origem RO), transações, migrator
  modules/
    contracts/     agregado, ContractStateResolver (bitemporal), PriceResolver, timeline
    ledger/        razão de saldo idempotente com trava pessimista
    ingestion/     origem → modelo de auditoria (hash, snapshots, rejeições)
    audit/         AuditEngine puro, regras core, políticas por categoria
    ai-extraction/ portas, Gemini/mock, prompt versionado, extração, revisão humana
db/source/         simulação da origem + massa de cenários
db/migrations/     schema de auditoria
test/integration/  testes com PostgreSQL real
```
