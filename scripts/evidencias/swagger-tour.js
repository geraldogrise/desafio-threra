// Dirige o Swagger UI num Microsoft Edge VISÍVEL (Playwright), passo a passo, salvando um screenshot por passo.
// Pré-requisitos: API rodando em http://localhost:3000 com banco recém-criado; Edge instalado.
// uso: node scripts/evidencias/swagger-tour.js <normal|falhas-ia> [pasta-de-screenshots]
// A fase 'falhas-ia' exige a API iniciada com: MOCK_AI_FAILURE_RATE=1 AI_MAX_RETRIES=0 AI_CIRCUIT_FAILURE_THRESHOLD=3 EXTRACTION_MAX_ATTEMPTS=1
const { chromium } = require('playwright-core');
const BASE = 'http://localhost:3000';
const phase = process.argv[2] || 'normal';
const SHOTS = process.argv[3] || null; // pasta de screenshots (opcional)
const fs = require('fs');
const path = require('path');
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const slug = (s) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase()
    .slice(0, 70);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const B = (o) => JSON.stringify(o, null, 2);
const NORMAL = [
  ['Saúde da API', 'health', 'HealthController_check', {}, null, 200],
  [
    'Ingestão das 5 tabelas de origem (+ auditoria)',
    'ingestion',
    'IngestionController_run',
    { audit: 'true' },
    null,
    200,
  ],
  [
    'Erros DA ORIGEM: linhas rejeitadas com motivo (31/02, contrato inexistente)',
    'ingestion',
    'IngestionController_rejections',
    {},
    null,
    200,
  ],
  [
    'Achados críticos encontrados pela auditoria',
    'audit',
    'AuditController_findings',
    { severity: 'CRITICAL' },
    null,
    200,
  ],
  [
    'Estado do CT-001 em 05/04/2024 — ainda ATIVO (IA não aprovada)',
    'contracts',
    'ContractsController_state',
    { id: 'CT-001', date: '2024-04-05' },
    null,
    200,
  ],
  [
    'ERRO 404 — contrato inexistente',
    'contracts',
    'ContractsController_state',
    { id: 'NAO-EXISTE', date: '2024-04-05' },
    null,
    404,
  ],
  [
    'ERRO 422 — data que não existe no calendário (31/02)',
    'contracts',
    'ContractsController_state',
    { id: 'CT-001', date: '31/02/2024' },
    null,
    422,
  ],
  [
    'ERRO 422 — data em formato inválido',
    'contracts',
    'ContractsController_state',
    { id: 'CT-001', date: 'amanha' },
    null,
    422,
  ],
  [
    'ERRO 422 — asOf (instante de conhecimento) inválido',
    'contracts',
    'ContractsController_state',
    { id: 'CT-001', date: '2024-04-05', asOf: 'ontem' },
    null,
    422,
  ],
  [
    'ERRO 404 — linha do tempo de contrato inexistente',
    'contracts',
    'ContractsController_timeline',
    { id: 'NAO-EXISTE' },
    null,
    404,
  ],
  [
    'ERRO 404 — saldo de contrato inexistente',
    'contracts',
    'ContractsController_balance',
    { id: 'NAO-EXISTE' },
    null,
    404,
  ],
  [
    'ERRO 404 — razão de contrato inexistente',
    'contracts',
    'ContractsController_entries',
    { id: 'NAO-EXISTE' },
    null,
    404,
  ],
  ['ERRO 404 — auditar contrato inexistente', 'audit', 'AuditController_run', { id: 'NAO-EXISTE' }, null, 404],
  [
    'ERRO 404 — memória de cálculo de contrato inexistente',
    'audit',
    'AuditController_preview',
    { id: 'NAO-EXISTE' },
    null,
    404,
  ],
  ['IA extrai eventos dos documentos jurídicos', 'ai-extraction', 'ExtractionController_process', {}, null, 200],
  [
    'Propostas da IA aguardando revisão humana',
    'ai-extraction',
    'ExtractionController_proposals',
    { status: 'PENDING_REVIEW' },
    null,
    200,
  ],
  [
    'Auditora APROVA a suspensão (proposta 1)',
    'ai-extraction',
    'ExtractionController_approve',
    { id: '1' },
    B({ reviewer: 'ana.auditora' }),
    200,
  ],
  [
    'ERRO 409 — segunda aprovação da mesma proposta',
    'ai-extraction',
    'ExtractionController_approve',
    { id: '1' },
    B({ reviewer: 'bia.auditora' }),
    409,
  ],
  [
    'ERRO 409 — rejeitar proposta já aprovada',
    'ai-extraction',
    'ExtractionController_reject',
    { id: '1' },
    B({ reviewer: 'bia.auditora', reasonCode: 'OUTRO' }),
    409,
  ],
  [
    'ERRO 404 — aprovar proposta inexistente',
    'ai-extraction',
    'ExtractionController_approve',
    { id: '999' },
    B({ reviewer: 'ana.auditora' }),
    404,
  ],
  [
    'ERRO 404 — rejeitar proposta inexistente',
    'ai-extraction',
    'ExtractionController_reject',
    { id: '999' },
    B({ reviewer: 'ana.auditora', reasonCode: 'OUTRO' }),
    404,
  ],
  ['ERRO 400 — revisor vazio', 'ai-extraction', 'ExtractionController_approve', { id: '4' }, B({ reviewer: '' }), 400],
  [
    'ERRO 400 — campo não permitido no corpo',
    'ai-extraction',
    'ExtractionController_approve',
    { id: '4' },
    B({ reviewer: 'ana.auditora', hack: true }),
    400,
  ],
  ['ERRO 400 — corpo sem revisor', 'ai-extraction', 'ExtractionController_approve', { id: '4' }, B({}), 400],
  [
    'ERRO 400 — JSON malformado',
    'ai-extraction',
    'ExtractionController_approve',
    { id: '4' },
    '{ "reviewer": "ana", ',
    400,
  ],
  [
    'ERRO 400 — correções devem ser um objeto',
    'ai-extraction',
    'ExtractionController_approve',
    { id: '4' },
    B({ reviewer: 'ana.auditora', corrections: 'texto' }),
    400,
  ],
  [
    'ERRO 422 — correção com data inexistente',
    'ai-extraction',
    'ExtractionController_approve',
    { id: '2' },
    B({ reviewer: 'ana.auditora', corrections: { data_corte: '2024-02-31' } }),
    422,
  ],
  [
    'ERRO 422 — revisor tenta trocar o tipo do evento',
    'ai-extraction',
    'ExtractionController_approve',
    { id: '2' },
    B({ reviewer: 'ana.auditora', corrections: { tipo: 'SUSPENSAO' } }),
    422,
  ],
  [
    'Aprova o encerramento antecipado do CT-002 (proposta 2)',
    'ai-extraction',
    'ExtractionController_approve',
    { id: '2' },
    B({ reviewer: 'ana.auditora' }),
    200,
  ],
  [
    'ERRO 409 — mesmo encerramento vindo de outro documento (duplicado)',
    'ai-extraction',
    'ExtractionController_approve',
    { id: '3' },
    B({ reviewer: 'ana.auditora' }),
    409,
  ],
  [
    'ERRO 400 — motivo de rejeição fora da lista',
    'ai-extraction',
    'ExtractionController_reject',
    { id: '3' },
    B({ reviewer: 'ana.auditora', reasonCode: 'INVENTADO' }),
    400,
  ],
  [
    'ERRO 400 — rejeição sem revisor',
    'ai-extraction',
    'ExtractionController_reject',
    { id: '3' },
    B({ reasonCode: 'DUPLICADO' }),
    400,
  ],
  [
    'Rejeita a duplicata com motivo estruturado',
    'ai-extraction',
    'ExtractionController_reject',
    { id: '3' },
    B({ reviewer: 'ana.auditora', reasonCode: 'DUPLICADO' }),
    200,
  ],
  [
    'ERRO 409 — aprovar proposta já rejeitada',
    'ai-extraction',
    'ExtractionController_approve',
    { id: '3' },
    B({ reviewer: 'ana.auditora' }),
    409,
  ],
  [
    'ERRO 404 — reprocessar documento que não falhou',
    'ai-extraction',
    'ExtractionController_requeue',
    { id: '1' },
    null,
    404,
  ],
  [
    'ERRO 404 — reprocessar documento inexistente',
    'ai-extraction',
    'ExtractionController_requeue',
    { id: '999' },
    null,
    404,
  ],
  [
    'Estado do CT-001 em 05/04/2024 — agora SUSPENSO',
    'contracts',
    'ContractsController_state',
    { id: 'CT-001', date: '2024-04-05' },
    null,
    200,
  ],
  [
    'Linha do tempo do CT-002 — ENCERRADO após 30/06/2024',
    'contracts',
    'ContractsController_timeline',
    { id: 'CT-002' },
    null,
    200,
  ],
  [
    'Saldo do CT-002 — estourado, mas consistente com o razão',
    'contracts',
    'ContractsController_balance',
    { id: 'CT-002' },
    null,
    200,
  ],
  ['Uso da IA (FinOps)', 'ai-extraction', 'ExtractionController_usage', {}, null, 200],
];

const FALHAS_IA = [
  ['Ingestão (servidor com IA falhando 100%)', 'ingestion', 'IngestionController_run', { audit: 'true' }, null, 200],
  [
    'IA FALHA: 3 docs vão para dead-letter, circuit breaker abre e adia os outros 3',
    'ai-extraction',
    'ExtractionController_process',
    {},
    null,
    200,
  ],
  [
    'Documentos em FAILED (dead-letter) com o erro registrado',
    'ai-extraction',
    'ExtractionController_documents',
    { status: 'FAILED' },
    null,
    200,
  ],
  [
    'Documentos adiados pelo circuit breaker (voltaram para PENDING)',
    'ai-extraction',
    'ExtractionController_documents',
    { status: 'PENDING' },
    null,
    200,
  ],
  [
    'Nenhuma proposta criada: a falha da IA não afeta os cálculos',
    'ai-extraction',
    'ExtractionController_proposals',
    { status: 'PENDING_REVIEW' },
    null,
    200,
  ],
  ['Operador recoloca o documento 1 na fila', 'ai-extraction', 'ExtractionController_requeue', { id: '1' }, null, 200],
  [
    'ERRO 404 — recolocar de novo (já está na fila)',
    'ai-extraction',
    'ExtractionController_requeue',
    { id: '1' },
    null,
    404,
  ],
  ['Telemetria: FAILURE e CIRCUIT_OPEN registrados', 'ai-extraction', 'ExtractionController_usage', {}, null, 200],
  ['Auditoria segue funcionando sem a IA', 'audit', 'AuditController_findings', { severity: 'CRITICAL' }, null, 200],
];

async function banner(page, n, total, title, expect) {
  await page.evaluate(
    ({ n, total, title, expect }) => {
      let el = document.getElementById('tour-banner');
      if (!el) {
        el = document.createElement('div');
        el.id = 'tour-banner';
        el.style.cssText =
          'position:fixed;top:0;left:0;right:0;z-index:99999;padding:14px 24px;font:600 20px system-ui;color:#fff;box-shadow:0 2px 8px #0005';
        document.body.appendChild(el);
        document.body.style.paddingTop = '64px';
      }
      el.style.background = expect >= 400 ? '#b3261e' : '#1b6e3a';
      el.textContent = `[${n}/${total}] ${title}  —  esperado: HTTP ${expect}`;
    },
    { n, total, title, expect },
  );
}

(async () => {
  const steps = phase === 'falhas-ia' ? FALHAS_IA : NORMAL;
  const browser = await chromium.launch({
    channel: 'msedge',
    headless: false,
    slowMo: 120,
    args: ['--start-maximized'],
  });
  const page = await (await browser.newContext({ viewport: null })).newPage();
  await page.goto(`${BASE}/docs`);
  await page.waitForSelector('.opblock');
  const results = [];

  for (let i = 0; i < steps.length; i++) {
    const [title, tag, opId, params, body, expect] = steps[i];
    await banner(page, i + 1, steps.length, title, expect);
    const op = page.locator(`#operations-${tag}-${opId}`);
    await op.scrollIntoViewIfNeeded();
    if (!(await op.evaluate((e) => e.classList.contains('is-open'))))
      await op.locator('.opblock-summary').first().click();
    const tryBtn = op.locator('button.try-out__btn', { hasText: 'Try it out' });
    if (await tryBtn.count()) await tryBtn.first().click();

    for (const [name, value] of Object.entries(params)) {
      const row = op.locator(`tr[data-param-name="${name}"]`);
      const select = row.locator('select');
      if (await select.count()) await select.selectOption(String(value));
      else await row.locator('input').first().fill(String(value));
    }
    // limpa parâmetros opcionais que não fazem parte deste passo (ex.: asOf de um passo anterior)
    for (const extra of await op.locator('tr[data-param-name] input').all()) {
      const name = await extra.evaluate((e) => e.closest('tr').getAttribute('data-param-name'));
      if (!(name in params)) await extra.fill('');
    }
    if (body !== null) await op.locator('textarea.body-param__text').fill(body);

    await sleep(600);
    const [resp] = await Promise.all([
      page.waitForResponse((r) => r.url().startsWith(BASE) && !r.url().includes('/docs'), { timeout: 30000 }),
      op.locator('button.execute').click(),
    ]);
    const status = resp.status();
    const text = (await resp.text()).replace(/\s+/g, ' ').slice(0, 160);
    const live = op.locator('.live-responses-table');
    await live.waitFor();
    await live.scrollIntoViewIfNeeded();
    const ok = status === expect;
    results.push({
      passo: i + 1,
      cenario: title,
      esperado: expect,
      obtido: status,
      ok: ok ? 'OK' : 'FALHOU',
      resposta: text,
    });
    console.log(`${ok ? 'OK    ' : 'FALHOU'} [${i + 1}] HTTP ${status} (esperado ${expect}) ${title}\n        ${text}`);
    await sleep(SHOTS ? 900 : 2600);
    if (SHOTS) {
      const file = path.join(SHOTS, `${phase}-${String(i + 1).padStart(2, '0')}-http${status}-${slug(title)}.png`);
      // rola para mostrar o resultado logo abaixo da faixa do passo
      await live.evaluate((e) => window.scrollTo(0, e.getBoundingClientRect().top + window.scrollY - 330));
      await sleep(300);
      await page.screenshot({ path: file });
      results[results.length - 1].screenshot = path.basename(file);
      await sleep(1200);
    }
    await op.locator('.opblock-summary').first().click(); // recolhe
  }
  await banner(
    page,
    steps.length,
    steps.length,
    `Fim: ${results.filter((r) => r.ok === 'OK').length}/${steps.length} cenários conforme esperado`,
    200,
  );
  await sleep(5000);
  if (SHOTS) fs.writeFileSync(path.join(SHOTS, `${phase}-resultado.json`), JSON.stringify(results, null, 2));
  await browser.close();
  console.log(`\nRESUMO ${phase}: ${results.filter((r) => r.ok === 'OK').length}/${steps.length} conforme esperado`);
  process.exit(results.every((r) => r.ok === 'OK') ? 0 : 1);
})().catch((e) => {
  console.error('ERRO NO ROTEIRO:', e.message);
  process.exit(2);
});
