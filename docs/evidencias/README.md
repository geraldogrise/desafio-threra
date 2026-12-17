# Evidências — Swagger executado no navegador

Cada passo foi executado no Swagger UI (Microsoft Edge, controlado por Playwright), com o banco zerado antes de cada fase.
A faixa no topo de cada imagem mostra o cenário e o status HTTP esperado (verde = sucesso, vermelho = erro esperado).

## Fluxo completo e cenários de erro de negócio/validação — 40/40 conforme esperado

| # | Cenário | Esperado | Obtido | Evidência |
|---|---|---|---|---|
| 1 | Saúde da API | 200 | 200 ✅ | [png](swagger/normal-01-http200-saude-da-api.png) |
| 2 | Ingestão das 5 tabelas de origem (+ auditoria) | 200 | 200 ✅ | [png](swagger/normal-02-http200-ingestao-das-5-tabelas-de-origem-auditoria.png) |
| 3 | Erros DA ORIGEM: linhas rejeitadas com motivo (31/02, contrato inexistente) | 200 | 200 ✅ | [png](swagger/normal-03-http200-erros-da-origem-linhas-rejeitadas-com-motivo-31-02-contrato-inexistent.png) |
| 4 | Achados críticos encontrados pela auditoria | 200 | 200 ✅ | [png](swagger/normal-04-http200-achados-criticos-encontrados-pela-auditoria.png) |
| 5 | Estado do CT-001 em 05/04/2024 — ainda ATIVO (IA não aprovada) | 200 | 200 ✅ | [png](swagger/normal-05-http200-estado-do-ct-001-em-05-04-2024-ainda-ativo-ia-nao-aprovada.png) |
| 6 | ERRO 404 — contrato inexistente | 404 | 404 ✅ | [png](swagger/normal-06-http404-erro-404-contrato-inexistente.png) |
| 7 | ERRO 422 — data que não existe no calendário (31/02) | 422 | 422 ✅ | [png](swagger/normal-07-http422-erro-422-data-que-nao-existe-no-calendario-31-02.png) |
| 8 | ERRO 422 — data em formato inválido | 422 | 422 ✅ | [png](swagger/normal-08-http422-erro-422-data-em-formato-invalido.png) |
| 9 | ERRO 422 — asOf (instante de conhecimento) inválido | 422 | 422 ✅ | [png](swagger/normal-09-http422-erro-422-asof-instante-de-conhecimento-invalido.png) |
| 10 | ERRO 404 — linha do tempo de contrato inexistente | 404 | 404 ✅ | [png](swagger/normal-10-http404-erro-404-linha-do-tempo-de-contrato-inexistente.png) |
| 11 | ERRO 404 — saldo de contrato inexistente | 404 | 404 ✅ | [png](swagger/normal-11-http404-erro-404-saldo-de-contrato-inexistente.png) |
| 12 | ERRO 404 — razão de contrato inexistente | 404 | 404 ✅ | [png](swagger/normal-12-http404-erro-404-razao-de-contrato-inexistente.png) |
| 13 | ERRO 404 — auditar contrato inexistente | 404 | 404 ✅ | [png](swagger/normal-13-http404-erro-404-auditar-contrato-inexistente.png) |
| 14 | ERRO 404 — memória de cálculo de contrato inexistente | 404 | 404 ✅ | [png](swagger/normal-14-http404-erro-404-memoria-de-calculo-de-contrato-inexistente.png) |
| 15 | IA extrai eventos dos documentos jurídicos | 200 | 200 ✅ | [png](swagger/normal-15-http200-ia-extrai-eventos-dos-documentos-juridicos.png) |
| 16 | Propostas da IA aguardando revisão humana | 200 | 200 ✅ | [png](swagger/normal-16-http200-propostas-da-ia-aguardando-revisao-humana.png) |
| 17 | Auditora APROVA a suspensão (proposta 1) | 200 | 200 ✅ | [png](swagger/normal-17-http200-auditora-aprova-a-suspensao-proposta-1.png) |
| 18 | ERRO 409 — segunda aprovação da mesma proposta | 409 | 409 ✅ | [png](swagger/normal-18-http409-erro-409-segunda-aprovacao-da-mesma-proposta.png) |
| 19 | ERRO 409 — rejeitar proposta já aprovada | 409 | 409 ✅ | [png](swagger/normal-19-http409-erro-409-rejeitar-proposta-ja-aprovada.png) |
| 20 | ERRO 404 — aprovar proposta inexistente | 404 | 404 ✅ | [png](swagger/normal-20-http404-erro-404-aprovar-proposta-inexistente.png) |
| 21 | ERRO 404 — rejeitar proposta inexistente | 404 | 404 ✅ | [png](swagger/normal-21-http404-erro-404-rejeitar-proposta-inexistente.png) |
| 22 | ERRO 400 — revisor vazio | 400 | 400 ✅ | [png](swagger/normal-22-http400-erro-400-revisor-vazio.png) |
| 23 | ERRO 400 — campo não permitido no corpo | 400 | 400 ✅ | [png](swagger/normal-23-http400-erro-400-campo-nao-permitido-no-corpo.png) |
| 24 | ERRO 400 — corpo sem revisor | 400 | 400 ✅ | [png](swagger/normal-24-http400-erro-400-corpo-sem-revisor.png) |
| 25 | ERRO 400 — JSON malformado | 400 | 400 ✅ | [png](swagger/normal-25-http400-erro-400-json-malformado.png) |
| 26 | ERRO 400 — correções devem ser um objeto | 400 | 400 ✅ | [png](swagger/normal-26-http400-erro-400-correcoes-devem-ser-um-objeto.png) |
| 27 | ERRO 422 — correção com data inexistente | 422 | 422 ✅ | [png](swagger/normal-27-http422-erro-422-correcao-com-data-inexistente.png) |
| 28 | ERRO 422 — revisor tenta trocar o tipo do evento | 422 | 422 ✅ | [png](swagger/normal-28-http422-erro-422-revisor-tenta-trocar-o-tipo-do-evento.png) |
| 29 | Aprova o encerramento antecipado do CT-002 (proposta 2) | 200 | 200 ✅ | [png](swagger/normal-29-http200-aprova-o-encerramento-antecipado-do-ct-002-proposta-2.png) |
| 30 | ERRO 409 — mesmo encerramento vindo de outro documento (duplicado) | 409 | 409 ✅ | [png](swagger/normal-30-http409-erro-409-mesmo-encerramento-vindo-de-outro-documento-duplicado.png) |
| 31 | ERRO 400 — motivo de rejeição fora da lista | 400 | 400 ✅ | [png](swagger/normal-31-http400-erro-400-motivo-de-rejeicao-fora-da-lista.png) |
| 32 | ERRO 400 — rejeição sem revisor | 400 | 400 ✅ | [png](swagger/normal-32-http400-erro-400-rejeicao-sem-revisor.png) |
| 33 | Rejeita a duplicata com motivo estruturado | 200 | 200 ✅ | [png](swagger/normal-33-http200-rejeita-a-duplicata-com-motivo-estruturado.png) |
| 34 | ERRO 409 — aprovar proposta já rejeitada | 409 | 409 ✅ | [png](swagger/normal-34-http409-erro-409-aprovar-proposta-ja-rejeitada.png) |
| 35 | ERRO 404 — reprocessar documento que não falhou | 404 | 404 ✅ | [png](swagger/normal-35-http404-erro-404-reprocessar-documento-que-nao-falhou.png) |
| 36 | ERRO 404 — reprocessar documento inexistente | 404 | 404 ✅ | [png](swagger/normal-36-http404-erro-404-reprocessar-documento-inexistente.png) |
| 37 | Estado do CT-001 em 05/04/2024 — agora SUSPENSO | 200 | 200 ✅ | [png](swagger/normal-37-http200-estado-do-ct-001-em-05-04-2024-agora-suspenso.png) |
| 38 | Linha do tempo do CT-002 — ENCERRADO após 30/06/2024 | 200 | 200 ✅ | [png](swagger/normal-38-http200-linha-do-tempo-do-ct-002-encerrado-apos-30-06-2024.png) |
| 39 | Saldo do CT-002 — estourado, mas consistente com o razão | 200 | 200 ✅ | [png](swagger/normal-39-http200-saldo-do-ct-002-estourado-mas-consistente-com-o-razao.png) |
| 40 | Uso da IA (FinOps) | 200 | 200 ✅ | [png](swagger/normal-40-http200-uso-da-ia-finops.png) |

## Falhas da IA (servidor com MOCK_AI_FAILURE_RATE=1, circuit breaker após 3 falhas, 1 tentativa por documento) — 9/9 conforme esperado

| # | Cenário | Esperado | Obtido | Evidência |
|---|---|---|---|---|
| 1 | Ingestão (servidor com IA falhando 100%) | 200 | 200 ✅ | [png](swagger/falhas-ia-01-http200-ingestao-servidor-com-ia-falhando-100.png) |
| 2 | IA FALHA: 3 docs vão para dead-letter, circuit breaker abre e adia os outros 3 | 200 | 200 ✅ | [png](swagger/falhas-ia-02-http200-ia-falha-3-docs-vao-para-dead-letter-circuit-breaker-abre-e-adia-os-ou.png) |
| 3 | Documentos em FAILED (dead-letter) com o erro registrado | 200 | 200 ✅ | [png](swagger/falhas-ia-03-http200-documentos-em-failed-dead-letter-com-o-erro-registrado.png) |
| 4 | Documentos adiados pelo circuit breaker (voltaram para PENDING) | 200 | 200 ✅ | [png](swagger/falhas-ia-04-http200-documentos-adiados-pelo-circuit-breaker-voltaram-para-pending.png) |
| 5 | Nenhuma proposta criada: a falha da IA não afeta os cálculos | 200 | 200 ✅ | [png](swagger/falhas-ia-05-http200-nenhuma-proposta-criada-a-falha-da-ia-nao-afeta-os-calculos.png) |
| 6 | Operador recoloca o documento 1 na fila | 200 | 200 ✅ | [png](swagger/falhas-ia-06-http200-operador-recoloca-o-documento-1-na-fila.png) |
| 7 | ERRO 404 — recolocar de novo (já está na fila) | 404 | 404 ✅ | [png](swagger/falhas-ia-07-http404-erro-404-recolocar-de-novo-ja-esta-na-fila.png) |
| 8 | Telemetria: FAILURE e CIRCUIT_OPEN registrados | 200 | 200 ✅ | [png](swagger/falhas-ia-08-http200-telemetria-failure-e-circuit-open-registrados.png) |
| 9 | Auditoria segue funcionando sem a IA | 200 | 200 ✅ | [png](swagger/falhas-ia-09-http200-auditoria-segue-funcionando-sem-a-ia.png) |
