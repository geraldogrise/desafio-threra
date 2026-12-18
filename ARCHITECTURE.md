# ARCHITECTURE — Núcleo de Auditoria Contratual (Trilha A)

> Princípio central: **a IA sugere, o humano decide, o motor determinístico calcula.**
> Nenhum valor, saldo ou vigência depende de saída de modelo; a IA apenas transcreve fatos de
> instrumentos jurídicos para propostas que só viram fatos após aprovação humana.

## 1. Topologia GCP

```mermaid
flowchart LR
  subgraph Origem[Origem — somente leitura]
    SAP[(ERP/SAP)]; CAMPO[(Medição)]; GED[(GED)]
  end
  SAP & CAMPO & GED -->|Datastream CDC ou réplica| REP[(Cloud SQL réplica<br/>papel origem_leitura)]
  SCH[Cloud Scheduler] --> JOB[Cloud Run Job<br/>ingestão + auditoria]
  SCH --> WRK[Cloud Run Job<br/>worker de extração IA]
  REP --> JOB
  JOB --> DB[(Cloud SQL PostgreSQL HA<br/>schema auditoria)]
  WRK --> DB
  WRK -->|Private Service Connect| VTX[Vertex AI Gemini Flash]
  API[Cloud Run — API NestJS] --> DB
  USR[Auditores via IAP/IdP] --> API
  SM[Secret Manager] -.-> API & JOB & WRK
  API & JOB & WRK -.-> LOG[Cloud Logging/Monitoring<br/>ai_invocations → BigQuery]
```

* **Cloud Run (API)** sem estado, escala horizontal; **Cloud Run Jobs** para cargas e o worker de IA
  (vários workers em paralelo são seguros: fila em Postgres com `FOR UPDATE SKIP LOCKED` + lease).
* **Cloud SQL PostgreSQL** é a única fonte de verdade do domínio (ACID é requisito do saldo).
  A origem é lida por **papel `origem_leitura`** com `GRANT SELECT` e transações `READ ONLY` —
  a diretriz "origem imutável" é garantida pelo banco, não por convenção (há teste disso).
* **Vertex AI** via Private Service Connect, Service Account dedicada, sem chave em código.
  Localmente, `AI_PROVIDER=mock` (extrator determinístico, sem rede/custo) ou `gemini` (API key ou Vertex).

## 2. Modelo de domínio vs. tabelas de origem (DER)

```mermaid
erDiagram
  contracts ||--o{ contract_source_snapshots : "fotografa linha bruta (hash)"
  contracts ||--o{ contract_events : "fatos jurídicos bitemporais"
  contracts ||--o{ lpu_prices : "versões de preço"
  contracts ||--o{ measurements : ""
  contracts ||--o{ invoice_lines : ""
  contracts ||--|| contract_balances : "projeção travável"
  contracts ||--o{ ledger_entries : "razão append-only"
  contracts ||--o{ legal_documents : "texto + hash"
  legal_documents ||--o{ extraction_proposals : "IA → revisão humana"
  legal_documents ||--o{ ai_invocations : "telemetria/FinOps"
  contracts ||--o{ audit_findings : "achados + memória de cálculo"
  audit_runs ||--o{ audit_findings : ""
  category_policies ||--o{ contracts : "categoria → família de regras"
```

```mermaid
flowchart LR
  subgraph O[Origem — somente leitura]
    M[tb_contratos_mestre]; L[tb_itens_lpu_origem]; C[tb_medicoes_campo]; F[tb_faturas_sap]; G[tb_anexos_ged]
  end
  M --> contracts & contract_source_snapshots & contract_events
  M -- ds_obs_juridica --> legal_documents
  L --> lpu_prices
  C --> measurements
  F --> invoice_lines
  G --> legal_documents --> extraction_proposals -- aprovação humana --> contract_events & lpu_prices
  M & L & C & F & G -. linha inválida .-> ingestion_rejections
```

| Origem (problema) | Modelo próprio (solução) |
|---|---|
| `tb_contratos_mestre`: datas texto `DD/MM/YYYY` | `contracts` com `date` validado (31/02 → `ingestion_rejections`). |
| aditivos em colunas fixas `vl_aditivo_1/2` | `contract_events(ADITIVO_VALOR)` por nº de aditivo; aditivo 3+ vem do GED via IA. |
| `dt_prorrogacao_fim` sobrescrita | snapshot por hash + novo `PRORROGACAO`; o anterior recebe `superseded_at` (consulta `asOf` reconstrói o passado). |
| `vl_saldo_calculado` só o inicial | ignorado no cálculo; saldo = **razão** `ledger_entries` (teto, aditivos, faturas, estornos). |
| suspensão/corte em `ds_obs_juridica` | `legal_documents(OBS_JURIDICA)` → IA → proposta → aprovação → `SUSPENSAO`/`ENCERRAMENTO_ANTECIPADO`. |
| `tb_itens_lpu_origem` sem FK, `dt_fim` NULL sobreposto | `lpu_prices` + `PriceResolver`: na competência, prevalece o maior `valid_from` (desempate aditivo, id). |
| `tb_medicoes_campo` execução ≠ aprovação | regras usam **competência** (`service_date`) para vigência e preço. |
| `tb_faturas_sap` sem chave de linha, boletim NULL, estorno positivo | `invoice_lines.line_key` = hash do conteúdo financeiro + ordinal entre idênticas (boletim fora da chave: vínculo posterior atualiza, não duplica); `signed_total` negativo para estorno. |
| `tb_anexos_ged` sem hash | `content_hash` (SHA-256): só conteúdo novo vai à IA; nova versão substitui a anterior e cancela propostas pendentes. |

**Bitemporalidade:** `effective_from/to` (quando vale) × `recorded_at/superseded_at` (quando o sistema soube).
`GET /contracts/:id/state?date=…&asOf=…` responde "qual era o estado nesta competência, segundo o que sabíamos naquele instante".

## 3. Cálculo determinístico, saldo e concorrência

* `AuditEngine` é **puro** (sem I/O, relógio explícito `asOf`, `decimal.js`, HALF_UP em centavos). Linhas são
  processadas em ordem canônica (emissão, MIRO, ordinal) → mesma entrada, mesma saída, qualquer ordem de chegada.
* Cada achado traz `calculation` (memória de cálculo) e `financial_impact`.
* **Saldo**: razão append-only + projeção `contract_balances`. Lançamento = `SELECT … FOR UPDATE` na projeção
  + `INSERT … ON CONFLICT (idempotency_key) DO NOTHING`. Sem *lost update*, sem débito em dobro; invariante
  "projeção == Σ razão" exposta em `/contracts/:id/balance` (`consistent`).
* Auditorias do mesmo contrato são serializadas por `pg_advisory_xact_lock`; contratos distintos rodam em paralelo.
  Ingestão: um único run por vez (`pg_try_advisory_lock`). Aprovação: proposta travada `FOR UPDATE` + chave natural única.
  Todos esses cenários têm testes de integração com chamadas paralelas reais.

## 4. Pipeline de IA (governança e eficiência)

`documento novo (hash)` → **cache** `(hash, versão do prompt, modelo)` → Gemini (`temperature 0`, JSON schema)
→ **validação Zod** por item → **grounding** (trecho literal precisa existir no texto e conter as datas citadas)
→ `extraction_proposals (PENDING_REVIEW)` → **aprovação/rejeição humana** (correções validadas, motivo
estruturado) → fato com proveniência (`PROPOSAL:id`) → recálculo do teto e reauditoria automática.

Resiliência: timeout com `AbortSignal`, retry exponencial com *full jitter* só para erros transitórios
(429/5xx/rede), **circuit breaker** (lote devolvido à fila sem consumir tentativas), retry por documento com
backoff, **dead-letter** (`FAILED`) com reprocessamento manual. Toda chamada fica em `ai_invocations`.

## 5. Escala multi-categoria

* **Núcleo** (`CORE_RULES`) não conhece categorias. Variações entram por `CategoryPolicy` (Strategy):
  deflator de SLA, tolerância de preço e **regras extras** da categoria.
* `category_policies` mapeia **categoria → família + parâmetros (JSON validado por Zod)**. Centenas de categorias
  viram poucas famílias (`PADRAO` linear, `SLA_FAIXAS`, `LOCACAO` com regra de quantidade inteira).
  Nova categoria de família existente = 1 linha no banco, **sem deploy**; nova família = 1 classe registrada no módulo.
* Categoria sem configuração cai na política `PADRAO` (meta 98%); configuração inválida falha alto (422), nunca em silêncio.
* `RULESET_VERSION` e `prompt_version` são gravados em cada execução para reprodutibilidade.

## 6. Estimativa FinOps (mensal, referência us-central1)

Premissas: 5.000 contratos ativos, ~2.500 instrumentos novos/mês (≈3,6k tokens de entrada, 300 de saída),
Gemini Flash a **US$ 0,30 / 1M entrada** e **US$ 2,50 / 1M saída** (preço público do 2.5 Flash; valide o
modelo vigente — `AI_MODEL` é configurável).

| Item | Estimativa |
|---|---|
| IA recorrente: 9M in + 0,75M out tokens | **≈ US$ 5/mês** (cache por hash elimina reenvios) |
| Carga inicial (20k docs × 10k tokens) via Batch (-50%) | ≈ US$ 45 (uma vez) |
| Cloud SQL PostgreSQL HA 2 vCPU/8 GB + 100 GB SSD | ≈ US$ 250–300 |
| Cloud Run API (min 1 instância) + Jobs | ≈ US$ 40–80 |
| Logging, Secret Manager, Scheduler, rede | ≈ US$ 20–40 |
| **Total** | **≈ US$ 320–430/mês — IA < 2%** |

Alavancas: só documentos novos/alterados (hash), cache por conteúdo idêntico, modelo Flash, texto já extraído
(sem OCR/visão), saída JSON curta, Batch para *backfill*, CUD de 1 ano no Cloud SQL (-25%).
O maior custo é o banco transacional, não a IA.

## 7. Limitações conhecidas / próximos passos

Leitura por *full scan* com hash (adequado a milhares de contratos; para milhões, CDC via Datastream e `COPY`);
linhas SAP removidas na origem não são reconciliadas (origem tratada como append-only, salvo vínculo de boletim);
autenticação/RBAC fora do escopo da Trilha A (revisor informado no corpo; em produção, identidade via IAP/JWT).
