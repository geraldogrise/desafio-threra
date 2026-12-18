-- =====================================================================
-- MODELO DE DOMÍNIO DA AUDITORIA (schema próprio, independente da origem)
-- Princípios: append-only para fatos jurídicos e financeiros, bitemporalidade
-- (tempo de vigência x tempo de registro), idempotência por chave natural.
-- =====================================================================
CREATE SCHEMA IF NOT EXISTS auditoria;

-- ---------- Parametrização multi-categoria ----------
CREATE TABLE auditoria.category_policies (
  category_code text PRIMARY KEY,
  policy_key    text NOT NULL,
  params        jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- ---------- Contrato consolidado ----------
CREATE TABLE auditoria.contracts (
  contract_id      text PRIMARY KEY,
  category_code    text NOT NULL,
  regional_code    text NOT NULL,
  original_start   date NOT NULL,
  original_end     date NOT NULL,
  initial_ceiling  numeric(18,2) NOT NULL CHECK (initial_ceiling >= 0),
  source_hash      text NOT NULL,
  first_seen_at    timestamptz NOT NULL DEFAULT now(),
  last_synced_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (original_end >= original_start)
);
CREATE INDEX ix_contracts_category ON auditoria.contracts(category_code);

-- Fotografias imutáveis da linha de origem: preservam valores sobrescritos (ex.: dt_prorrogacao_fim)
CREATE TABLE auditoria.contract_source_snapshots (
  snapshot_id  bigserial PRIMARY KEY,
  contract_id  text NOT NULL REFERENCES auditoria.contracts(contract_id),
  row_hash     text NOT NULL,
  raw          jsonb NOT NULL,
  captured_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (contract_id, row_hash)
);

-- Eventos jurídicos (bitemporal: effective_* = tempo de vigência; recorded_at/superseded_at = tempo de registro)
CREATE TABLE auditoria.contract_events (
  event_id        bigserial PRIMARY KEY,
  contract_id     text NOT NULL REFERENCES auditoria.contracts(contract_id),
  event_type      text NOT NULL CHECK (event_type IN ('ADITIVO_VALOR','PRORROGACAO','SUSPENSAO','ENCERRAMENTO_ANTECIPADO')),
  effective_from  date NOT NULL,
  effective_to    date,
  amount          numeric(18,2),
  new_end_date    date,
  aditivo_number  integer,
  natural_key     text NOT NULL,
  source_kind     text NOT NULL CHECK (source_kind IN ('SOURCE_COLUMN','APPROVED_EXTRACTION')),
  source_ref      text NOT NULL,
  literal_clause  text,
  recorded_at     timestamptz NOT NULL DEFAULT now(),
  superseded_at   timestamptz,
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  CHECK (event_type <> 'ADITIVO_VALOR' OR (amount IS NOT NULL AND amount > 0)),
  CHECK (event_type <> 'PRORROGACAO'   OR new_end_date IS NOT NULL)
);
CREATE UNIQUE INDEX ux_contract_events_natural_key ON auditoria.contract_events(natural_key) WHERE superseded_at IS NULL;
CREATE UNIQUE INDEX ux_contract_events_aditivo ON auditoria.contract_events(contract_id, aditivo_number)
  WHERE event_type = 'ADITIVO_VALOR' AND superseded_at IS NULL;
CREATE INDEX ix_contract_events_contract ON auditoria.contract_events(contract_id, effective_from);

-- Preços unitários (LPU) versionados
CREATE TABLE auditoria.lpu_prices (
  lpu_price_id       bigserial PRIMARY KEY,
  contract_id        text NOT NULL REFERENCES auditoria.contracts(contract_id),
  item_code          text NOT NULL,
  unit_price         numeric(18,4) NOT NULL CHECK (unit_price >= 0),
  valid_from         date NOT NULL,
  valid_to_declared  date,
  aditivo_number     integer NOT NULL DEFAULT 0,
  source_kind        text NOT NULL CHECK (source_kind IN ('SOURCE_COLUMN','APPROVED_EXTRACTION')),
  source_ref         text NOT NULL UNIQUE,
  recorded_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_to_declared IS NULL OR valid_to_declared >= valid_from)
);
CREATE INDEX ix_lpu_contract_item ON auditoria.lpu_prices(contract_id, item_code, valid_from);

-- Visão analítica com a vigência efetiva (mesma regra do PriceResolver: versão posterior prevalece)
CREATE VIEW auditoria.vw_lpu_vigencia_efetiva AS
SELECT p.*,
       CASE
         WHEN nxt IS NULL THEN p.valid_to_declared
         WHEN p.valid_to_declared IS NULL THEN nxt - 1
         ELSE LEAST(p.valid_to_declared, nxt - 1)
       END AS valid_to_effective
FROM (
  SELECT l.*, LEAD(l.valid_from) OVER (PARTITION BY l.contract_id, l.item_code
                                       ORDER BY l.valid_from, l.aditivo_number, l.lpu_price_id) AS nxt
  FROM auditoria.lpu_prices l
) p;

-- ---------- Operacional / financeiro ----------
CREATE TABLE auditoria.measurements (
  boletim_id     text PRIMARY KEY,
  contract_id    text NOT NULL REFERENCES auditoria.contracts(contract_id),
  item_code      text NOT NULL,
  service_date   date NOT NULL,
  approval_date  date,
  quantity       numeric(18,4) NOT NULL CHECK (quantity >= 0),
  sla_pct        numeric(7,4) NOT NULL,
  source_hash    text NOT NULL,
  synced_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_measurements_contract ON auditoria.measurements(contract_id, service_date);

CREATE TABLE auditoria.invoice_lines (
  line_key        text PRIMARY KEY,
  miro_doc        text NOT NULL,
  contract_id     text NOT NULL REFERENCES auditoria.contracts(contract_id),
  boletim_id      text,                                   -- sem FK: fatura pode preceder o boletim
  movement_type   text NOT NULL CHECK (movement_type IN ('FATURA','ESTORNO')),
  issue_date      date NOT NULL,
  quantity        numeric(18,4) NOT NULL CHECK (quantity >= 0),
  unit_price      numeric(18,4) NOT NULL CHECK (unit_price >= 0),
  total_abs       numeric(18,2) NOT NULL CHECK (total_abs >= 0),
  signed_total    numeric(18,2) NOT NULL,
  signed_quantity numeric(18,4) NOT NULL,
  ordinal         integer NOT NULL,
  synced_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((movement_type = 'FATURA' AND signed_total >= 0) OR (movement_type = 'ESTORNO' AND signed_total <= 0))
);
CREATE INDEX ix_invoice_lines_contract ON auditoria.invoice_lines(contract_id, issue_date, miro_doc, ordinal);
CREATE INDEX ix_invoice_lines_boletim ON auditoria.invoice_lines(boletim_id);

CREATE TABLE auditoria.ingestion_rejections (
  rejection_id  bigserial PRIMARY KEY,
  source_table  text NOT NULL,
  source_key    text NOT NULL,
  reason        text NOT NULL,
  raw           jsonb NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_table, source_key, reason)
);

-- ---------- Controle de saldo (razão append-only + projeção travável) ----------
CREATE TABLE auditoria.contract_balances (
  contract_id  text PRIMARY KEY REFERENCES auditoria.contracts(contract_id),
  ceiling      numeric(18,2) NOT NULL DEFAULT 0,
  consumed     numeric(18,2) NOT NULL DEFAULT 0,
  version      bigint NOT NULL DEFAULT 0,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE auditoria.ledger_entries (
  entry_id         bigserial PRIMARY KEY,
  contract_id      text NOT NULL REFERENCES auditoria.contracts(contract_id),
  entry_type       text NOT NULL CHECK (entry_type IN
                     ('CREDITO_TETO','AJUSTE_TETO','CREDITO_ADITIVO','REVERSAO_ADITIVO','DEBITO_FATURA','CREDITO_ESTORNO')),
  ceiling_delta    numeric(18,2) NOT NULL DEFAULT 0,   -- variação do teto
  consumed_delta   numeric(18,2) NOT NULL DEFAULT 0,   -- variação do consumo (fatura +, estorno -)
  idempotency_key  text NOT NULL UNIQUE,
  source_ref       text NOT NULL,
  available_after  numeric(18,2) NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (ceiling_delta <> 0 OR consumed_delta <> 0 OR entry_type IN ('DEBITO_FATURA','CREDITO_ESTORNO'))
);
CREATE INDEX ix_ledger_contract ON auditoria.ledger_entries(contract_id, entry_id);

-- ---------- Resultado da auditoria ----------
CREATE TABLE auditoria.audit_runs (
  run_id           bigserial PRIMARY KEY,
  contract_id      text NOT NULL REFERENCES auditoria.contracts(contract_id),
  ruleset_version  text NOT NULL,
  triggered_by     text NOT NULL,
  started_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  stats            jsonb
);

CREATE TABLE auditoria.audit_findings (
  finding_id        bigserial PRIMARY KEY,
  contract_id       text NOT NULL REFERENCES auditoria.contracts(contract_id),
  subject_type      text NOT NULL CHECK (subject_type IN ('INVOICE_LINE','MEASUREMENT','CONTRACT')),
  subject_key       text NOT NULL,
  rule_code         text NOT NULL,
  severity          text NOT NULL CHECK (severity IN ('INFO','WARNING','CRITICAL')),
  message           text NOT NULL,
  calculation       jsonb NOT NULL,
  financial_impact  numeric(18,2),
  status            text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','RESOLVED_BY_REAUDIT')),
  first_run_id      bigint NOT NULL REFERENCES auditoria.audit_runs(run_id),
  last_run_id       bigint NOT NULL REFERENCES auditoria.audit_runs(run_id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (subject_key, rule_code)
);
CREATE INDEX ix_findings_contract_status ON auditoria.audit_findings(contract_id, status, severity);

-- ---------- Pipeline de IA ----------
CREATE TABLE auditoria.legal_documents (
  document_id      bigserial PRIMARY KEY,
  contract_id      text NOT NULL REFERENCES auditoria.contracts(contract_id),
  source_kind      text NOT NULL CHECK (source_kind IN ('GED','OBS_JURIDICA')),
  source_ref       text NOT NULL,
  document_type    text NOT NULL,
  file_name        text,
  content          text NOT NULL,
  content_hash     text NOT NULL,
  uploaded_at      timestamptz,
  status           text NOT NULL DEFAULT 'PENDING'
                   CHECK (status IN ('PENDING','PROCESSING','RETRY','EXTRACTED','FAILED','SUPERSEDED')),
  attempts         integer NOT NULL DEFAULT 0,
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  locked_until     timestamptz,
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_kind, source_ref, content_hash)
);
CREATE INDEX ix_legal_documents_queue ON auditoria.legal_documents(status, next_attempt_at);

CREATE TABLE auditoria.extraction_cache (
  content_hash    text NOT NULL,
  prompt_version  text NOT NULL,
  model           text NOT NULL,
  output          jsonb NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (content_hash, prompt_version, model)
);

CREATE TABLE auditoria.ai_invocations (
  invocation_id   bigserial PRIMARY KEY,
  document_id     bigint NOT NULL REFERENCES auditoria.legal_documents(document_id),
  provider        text NOT NULL,
  model           text NOT NULL,
  prompt_version  text NOT NULL,
  outcome         text NOT NULL CHECK (outcome IN ('SUCCESS','CACHE_HIT','FAILURE','INVALID_OUTPUT','CIRCUIT_OPEN')),
  latency_ms      integer,
  input_tokens    integer,
  output_tokens   integer,
  error           text,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE auditoria.extraction_proposals (
  proposal_id       bigserial PRIMARY KEY,
  document_id       bigint NOT NULL REFERENCES auditoria.legal_documents(document_id),
  contract_id       text NOT NULL REFERENCES auditoria.contracts(contract_id),
  event_type        text NOT NULL,
  payload           jsonb NOT NULL,
  literal_excerpt   text NOT NULL,
  confidence        numeric(4,3) NOT NULL,
  status            text NOT NULL DEFAULT 'PENDING_REVIEW'
                    CHECK (status IN ('PENDING_REVIEW','APPROVED','REJECTED')),
  reviewer          text,
  reviewed_at       timestamptz,
  review_reason     text,
  final_payload     jsonb,
  applied_refs      jsonb,
  prompt_version    text NOT NULL,
  model             text NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, event_type, literal_excerpt)
);
CREATE INDEX ix_proposals_status ON auditoria.extraction_proposals(status, contract_id);

-- ---------- Parametrização inicial ----------
INSERT INTO auditoria.category_policies (category_code, policy_key, params) VALUES
 ('LIMPEZA',              'SLA_FAIXAS', '{"slaTarget":98,"bands":[{"minPct":98,"deflator":0},{"minPct":95,"deflator":0.05},{"minPct":90,"deflator":0.10},{"minPct":0,"deflator":0.20}]}'),
 ('MANUTENCAO',           'PADRAO',     '{"slaTarget":98,"deflatorPerPoint":0.01,"maxDeflator":0.10}'),
 ('LOCACAO_EQUIPAMENTOS', 'LOCACAO',    '{"slaTarget":98,"deflatorPerPoint":0.02,"maxDeflator":0.15}');
