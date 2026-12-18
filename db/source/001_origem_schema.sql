-- =====================================================================
-- SIMULAÇÃO DAS TABELAS DE ORIGEM (ERP/SAP, Medição de Campo e GED)
-- Estruturas reproduzidas fielmente ao enunciado, INCLUSIVE suas
-- imperfeições (datas texto DD/MM/YYYY, aditivos em colunas fixas, etc.).
-- A aplicação acessa este schema por um papel SOMENTE LEITURA.
-- =====================================================================
DROP SCHEMA IF EXISTS origem CASCADE;
CREATE SCHEMA origem;

CREATE TABLE origem.tb_contratos_mestre (
  cd_contrato         varchar(30) PRIMARY KEY,
  cd_categoria        varchar(30) NOT NULL,
  cd_regional         varchar(30) NOT NULL,
  dt_inicio_orig      varchar(10) NOT NULL,      -- 'DD/MM/YYYY'
  dt_fim_orig         varchar(10) NOT NULL,      -- 'DD/MM/YYYY'
  dt_prorrogacao_fim  varchar(10),               -- sobrescrita a cada prorrogação
  vl_teto_inicial     numeric(18,2) NOT NULL,
  vl_aditivo_1        numeric(18,2),
  vl_aditivo_2        numeric(18,2),
  vl_saldo_calculado  numeric(18,2),             -- apenas saldo consolidado inicial
  ds_obs_juridica     text                       -- suspensões / datas de corte em texto livre
);

CREATE TABLE origem.tb_itens_lpu_origem (
  id_seq              bigint PRIMARY KEY,
  cd_contrato         varchar(30) NOT NULL,      -- sem FK formal
  cd_item_servico     varchar(30) NOT NULL,
  vl_unitario         numeric(18,4) NOT NULL,
  dt_inicio_vigencia  date NOT NULL,
  dt_fim_vigencia     date,                      -- pode ficar NULL após novo reajuste
  nr_aditivo_origem   integer NOT NULL DEFAULT 0
);

CREATE TABLE origem.tb_medicoes_campo (
  id_boletim          varchar(30) PRIMARY KEY,
  cd_contrato         varchar(30) NOT NULL,
  cd_item_servico     varchar(30) NOT NULL,
  dt_execucao_servico date NOT NULL,             -- competência
  dt_aprovacao_campo  date,
  qtd_medida          numeric(18,4) NOT NULL,
  pct_sla_atingido    numeric(7,4) NOT NULL      -- bruto, sem deflator (meta padrão 98%)
);

CREATE TABLE origem.tb_faturas_sap (
  nr_doc_miro         varchar(30) NOT NULL,      -- NÃO é único: várias linhas por documento
  cd_contrato         varchar(30) NOT NULL,
  id_boletim_ref      varchar(30),               -- pode chegar NULL
  tp_movimento        varchar(10) NOT NULL CHECK (tp_movimento IN ('FATURA','ESTORNO')),
  dt_emissao_nf       date NOT NULL,
  qtd_faturada        numeric(18,4) NOT NULL,
  vl_unitario_cobrado numeric(18,4) NOT NULL,
  vl_total_movimento  numeric(18,2) NOT NULL     -- ESTORNO em valor absoluto (positivo)
);

CREATE TABLE origem.tb_anexos_ged (
  id_anexo              varchar(30) PRIMARY KEY,
  cd_contrato           varchar(30) NOT NULL,
  tp_documento          varchar(40) NOT NULL,
  nm_arquivo            varchar(200) NOT NULL,
  dt_upload             timestamp NOT NULL,
  conteudo_extraido_txt text
);

-- Papel somente leitura usado pela aplicação para ler a origem (governança).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'origem_leitura') THEN
    CREATE ROLE origem_leitura LOGIN PASSWORD 'origem_leitura';
  END IF;
END$$;
GRANT USAGE ON SCHEMA origem TO origem_leitura;
GRANT SELECT ON ALL TABLES IN SCHEMA origem TO origem_leitura;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA origem FROM origem_leitura;
