/**
 * Tour pela API: faz chamadas HTTP reais e imprime comando + resposta.
 * Pré-requisito: API rodando (npm run start:dev) com o banco recém-criado:
 *   npm run db:seed-source && npm run db:migrate -- --reset
 * Uso: npm run api:tour   (API_URL=http://localhost:3000 por padrão)
 */
const BASE = process.env.API_URL ?? 'http://localhost:3000';
const C = {
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  bold: '\x1b[1m',
  off: '\x1b[0m',
};

async function call(title: string, method: string, path: string, body?: unknown, pick?: (d: any) => unknown) {
  console.log(`\n${C.bold}${C.yellow}■ ${title}${C.off}`);
  console.log(
    `${C.cyan}$ curl -X ${method} ${BASE}${path}${body ? ` -H "Content-Type: application/json" -d '${JSON.stringify(body)}'` : ''}${C.off}`,
  );
  const res = await fetch(BASE + path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  const color = res.status < 300 ? C.green : res.status < 500 ? C.yellow : C.red;
  console.log(`${color}HTTP ${res.status}${C.off}`);
  console.log(JSON.stringify(pick ? pick(data) : data, null, 2));
  return data;
}

async function main() {
  await call('1. Saúde da API', 'GET', '/health');
  await call('2. Ingestão das 5 tabelas de origem', 'POST', '/ingestion/run?audit=true', undefined, (d) => ({
    contratos: d.report.contracts,
    faturas: d.report.invoices,
    documentos: d.report.documents,
  }));
  await call('3. Linhas rejeitadas na origem (com motivo)', 'GET', '/ingestion/rejections', undefined, (d) =>
    d.map((r: any) => `${r.source_table}[${r.source_key}]: ${r.reason}`),
  );
  await call('4. Achados críticos da auditoria inicial', 'GET', '/audits/findings?severity=CRITICAL', undefined, (d) =>
    d.map((f: any) => `${f.contract_id} ${f.rule_code} impacto=${f.financial_impact}`),
  );
  await call(
    '5. Estado do CT-001 em 05/04/2024 (suspensão AINDA não aprovada)',
    'GET',
    '/contracts/CT-001/state?date=2024-04-05',
    undefined,
    (d) => ({ status: d.status }),
  );
  await call('6. IA extrai eventos dos documentos jurídicos', 'POST', '/extractions/process');
  const props = await call(
    '7. Propostas aguardando revisão humana',
    'GET',
    '/extractions/proposals?status=PENDING_REVIEW',
    undefined,
    (d) =>
      d.map((p: any) => `#${p.proposal_id} ${p.contract_id} ${p.event_type} | "${p.literal_excerpt.slice(0, 60)}"`),
  );
  void props;
  await call('8. Auditora aprova a suspensão', 'POST', '/extractions/proposals/1/approve', {
    reviewer: 'ana.auditora',
  });
  await call('9. Segunda aprovação da mesma proposta → conflito', 'POST', '/extractions/proposals/1/approve', {
    reviewer: 'bia.auditora',
  });
  await call('10. Aprova o encerramento antecipado do CT-002', 'POST', '/extractions/proposals/2/approve', {
    reviewer: 'ana.auditora',
  });
  await call('11. Aprova o reajuste retroativo da LPU', 'POST', '/extractions/proposals/5/approve', {
    reviewer: 'ana.auditora',
  });
  await call('12. Proposta duplicada é barrada', 'POST', '/extractions/proposals/3/approve', {
    reviewer: 'ana.auditora',
  });
  await call('13. Rejeição com motivo estruturado', 'POST', '/extractions/proposals/3/reject', {
    reviewer: 'ana.auditora',
    reasonCode: 'DUPLICADO',
  });
  await call(
    '14. Estado do CT-001 em 05/04/2024 (agora SUSPENSO)',
    'GET',
    '/contracts/CT-001/state?date=2024-04-05',
    undefined,
    (d) => ({ status: d.status, suspensao: d.activeSuspension }),
  );
  await call(
    '15. Preço vigente em 10/11/2024 (reajuste retroativo)',
    'GET',
    '/contracts/CT-001/state?date=10/11/2024',
    undefined,
    (d) => d.prices,
  );
  await call('16. Data inválida → 422', 'GET', '/contracts/CT-001/state?date=31/02/2024');
  await call('17. Linha do tempo jurídica do CT-002', 'GET', '/contracts/CT-002/timeline', undefined, (d) => d.periods);
  await call('18. Saldo do CT-002 (consistência com o razão)', 'GET', '/contracts/CT-002/balance');
  await call(
    '19. Reauditoria (idempotente: nada é debitado de novo)',
    'POST',
    '/audits/contracts/CT-001',
    undefined,
    (d) => ({ achados: d.findings, razao: d.ledger }),
  );
  await call('20. Memória de cálculo do desconto de SLA', 'GET', '/audits/contracts/CT-001/preview', undefined, (d) =>
    d.lines
      .flatMap((l: any) => l.findings)
      .filter((f: any) => f.ruleCode === 'GLOSA_SLA_NAO_APLICADA')
      .map((f: any) => f.calculation),
  );
  await call('21. Uso da IA (FinOps)', 'GET', '/extractions/usage');
  await call('22. Contrato inexistente → 404', 'GET', '/contracts/NAO-EXISTE/timeline');
  console.log(`\n${C.green}Tour concluído. Swagger: ${BASE}/docs${C.off}`);
}

main().catch((err) => {
  console.error(`Falha: ${err.message}. A API está rodando em ${BASE}?`);
  process.exit(1);
});
