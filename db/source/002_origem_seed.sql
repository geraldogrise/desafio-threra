-- =====================================================================
-- MASSA DE DADOS DE ORIGEM — cada linha exercita um cenário de borda.
-- =====================================================================
TRUNCATE origem.tb_contratos_mestre, origem.tb_itens_lpu_origem, origem.tb_medicoes_campo,
         origem.tb_faturas_sap, origem.tb_anexos_ged;

-- ---------------------------------------------------------------------
-- CONTRATOS
-- CT-001 LIMPEZA      : suspensão (obs), prorrogação sem verba, reajuste retroativo via GED
-- CT-002 MANUTENCAO   : encerramento antecipado c/ faturamento residual, saldo estourado
-- CT-003 LOCACAO_EQUIP: regra específica de categoria (qtd inteira), fim de vigência
-- CT-004              : data inválida (31/02) -> rejeitado na ingestão
-- ---------------------------------------------------------------------
INSERT INTO origem.tb_contratos_mestre VALUES
('CT-001','LIMPEZA','SUL','01/01/2024','31/12/2024','30/06/2025',1000000.00,100000.00,NULL,1100000.00,
 'Contrato suspenso de 01/04/2024 a 15/04/2024 por determinação da fiscalização (Of. 123/2024).'),
('CT-002','MANUTENCAO','NORTE','01/01/2024','31/12/2025',NULL,50000.00,NULL,NULL,50000.00,
 'Termo de encerramento antecipado assinado. Data de corte: 30/06/2024. Serviços executados até a data de corte poderão ser faturados.'),
('CT-003','LOCACAO_EQUIPAMENTOS','CENTRO','01/02/2024','31/01/2025',NULL,200000.00,NULL,NULL,200000.00,NULL),
('CT-004','LIMPEZA','SUL','31/02/2024','31/12/2024',NULL,10000.00,NULL,NULL,10000.00,NULL);

-- ---------------------------------------------------------------------
-- LPU — histórico sem FK; dt_fim_vigencia NULL mesmo após reajuste
-- ---------------------------------------------------------------------
INSERT INTO origem.tb_itens_lpu_origem VALUES
(1,'CT-001','LIMP-01',100.0000,'2024-01-01',NULL,0),           -- versão original, fim NULL
(2,'CT-001','LIMP-01',110.0000,'2024-07-01',NULL,1),           -- reajuste aditivo 1, fim NULL (sobreposição)
(3,'CT-002','MAN-01',1000.0000,'2024-01-01',NULL,0),
(4,'CT-003','EQP-01',2500.0000,'2024-02-01','2024-12-31',0),   -- fim declarado sobreposto pelo aditivo
(5,'CT-003','EQP-01',2600.0000,'2024-09-01',NULL,1),
(6,'CT-999','XXX-01',1.0000,'2024-01-01',NULL,0);              -- órfão: contrato inexistente

-- ---------------------------------------------------------------------
-- MEDIÇÕES — competência (execução) separada da aprovação
-- ---------------------------------------------------------------------
INSERT INTO origem.tb_medicoes_campo VALUES
('BM-001-01','CT-001','LIMP-01','2024-03-10','2024-03-15',100,99.0),
('BM-001-02','CT-001','LIMP-01','2024-04-05','2024-04-20', 50,99.0),  -- durante suspensão
('BM-001-03','CT-001','LIMP-01','2024-08-10','2024-08-15',200,95.0),  -- SLA abaixo da meta
('BM-001-04','CT-001','LIMP-01','2024-11-10','2024-11-12',100,99.0),  -- afetado por reajuste retroativo
('BM-001-05','CT-001','LIMP-01','2025-03-10','2025-03-12', 10,99.0),  -- período prorrogado
('BM-002-01','CT-002','MAN-01','2024-06-20','2024-07-05', 20,100.0),  -- antes do corte, aprovado depois
('BM-002-02','CT-002','MAN-01','2024-07-10','2024-07-12', 10,100.0),  -- após data de corte
('BM-002-03','CT-002','MAN-01','2024-05-10','2024-05-12', 30,100.0),
('BM-002-04','CT-002','MAN-01','2024-02-10','2024-02-12',  5,100.0),
('BM-003-01','CT-003','EQP-01','2024-03-15','2024-03-20',2.5,99.0),   -- fracionado (regra da categoria)
('BM-003-02','CT-003','EQP-01','2024-10-15','2024-10-20',  3,99.0),
('BM-003-03','CT-003','EQP-01','2025-02-10','2025-02-12',  1,99.0),   -- após fim da vigência
('BM-999-01','CT-999','XXX-01','2024-01-10','2024-01-12',  1,99.0);   -- órfão

-- ---------------------------------------------------------------------
-- FATURAS SAP — várias linhas por MIRO, boletim NULL, estornos em valor absoluto
-- ---------------------------------------------------------------------
INSERT INTO origem.tb_faturas_sap VALUES
('MIRO-1001','CT-001','BM-001-01','FATURA','2024-03-20', 50,100.0000, 5000.00),  -- duas linhas idênticas
('MIRO-1001','CT-001','BM-001-01','FATURA','2024-03-20', 50,100.0000, 5000.00),  -- no mesmo documento
('MIRO-1002','CT-001','BM-001-02','FATURA','2024-04-20', 50,100.0000, 5000.00),
('MIRO-1005','CT-001','BM-001-01','ESTORNO','2024-05-05',40,100.0000, 4000.00),
('MIRO-1006','CT-001','BM-001-02','ESTORNO','2024-05-06',60,100.0000, 6000.00),  -- estorno > faturado
('MIRO-1003','CT-001','BM-001-03','FATURA','2024-08-20',200,110.0000,22000.00),  -- sem deflator de SLA
('MIRO-1009','CT-001','BM-001-01','FATURA','2024-09-01', 50,100.0000, 5000.00),  -- excede qtd medida
('MIRO-1004','CT-001','BM-001-04','FATURA','2024-11-20',100,110.0000,11000.00),
('MIRO-1007','CT-001',NULL,       'FATURA','2024-12-01', 10,110.0000, 1100.00),  -- faturamento antes do boletim
('MIRO-1008','CT-001','BM-001-05','FATURA','2025-03-20', 10,110.0000, 1100.00),
('MIRO-2004','CT-002','BM-002-04','FATURA','2024-02-20',  5,1100.0000, 5500.00), -- sobrepreço
('MIRO-2003','CT-002','BM-002-03','FATURA','2024-05-20', 30,1000.0000,30000.00),
('MIRO-2001','CT-002','BM-002-01','FATURA','2024-07-15', 20,1000.0000,20000.00), -- residual pós-corte
('MIRO-2002','CT-002','BM-002-02','FATURA','2024-07-20', 10,1000.0000,10000.00), -- serviço pós-corte / saldo
('MIRO-3001','CT-003','BM-003-01','FATURA','2024-03-25',2.5,2500.0000, 6250.00),
('MIRO-3002','CT-003','BM-003-02','FATURA','2024-10-25',  3,2600.0000, 7900.00), -- total inconsistente
('MIRO-3003','CT-003','BM-003-03','FATURA','2025-02-15',  1,2600.0000, 2600.00),
('MIRO-3004','CT-003','BM-001-05','FATURA','2025-03-25',  1,2600.0000, 2600.00); -- boletim de outro contrato

-- ---------------------------------------------------------------------
-- GED — texto extraído, sem hash nem estruturação
-- ---------------------------------------------------------------------
INSERT INTO origem.tb_anexos_ged VALUES
('GED-001','CT-001','CONTRATO_ORIGINAL','ct001_contrato.pdf','2024-01-02 09:00',
 'CONTRATO DE PRESTAÇÃO DE SERVIÇOS DE LIMPEZA Nº CT-001. Vigência de 01/01/2024 a 31/12/2024. Valor global de R$ 1.000.000,00.'),
('GED-002','CT-001','TERMO_ADITIVO','ct001_aditivo3.pdf','2025-01-15 14:30',
 'TERMO ADITIVO Nº 3 AO CONTRATO CT-001. CLÁUSULA PRIMEIRA: Fica acrescido ao valor contratual o montante de R$ 50.000,00. CLÁUSULA SEGUNDA: Fica reajustado o item LIMP-01 para R$ 115,00 com efeitos retroativos a 01/10/2024.'),
('GED-003','CT-002','TERMO_ENCERRAMENTO','ct002_encerramento.pdf','2024-06-28 10:00',
 'TERMO DE ENCERRAMENTO ANTECIPADO DO CONTRATO CT-002. As partes ajustam o encerramento antecipado com data de corte em 30/06/2024, ressalvado o faturamento dos serviços executados até essa data.'),
('GED-004','CT-001','TERMO_ADITIVO','ct001_aditivo3_copia.pdf','2025-01-16 08:00',
 'TERMO ADITIVO Nº 3 AO CONTRATO CT-001. CLÁUSULA PRIMEIRA: Fica acrescido ao valor contratual o montante de R$ 50.000,00. CLÁUSULA SEGUNDA: Fica reajustado o item LIMP-01 para R$ 115,00 com efeitos retroativos a 01/10/2024.');
