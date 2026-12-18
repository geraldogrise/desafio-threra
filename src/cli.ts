import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { join } from 'node:path';
import { Pool } from 'pg';
import { AppModule } from './app.module';
import { loadConfig, loadDotEnv } from './config/app-config';
import { runMigrations } from './infra/database/migrator';
import { ExtractionService } from './modules/ai-extraction/application/extraction.service';
import { AuditService } from './modules/audit/application/audit.service';
import { IngestionService } from './modules/ingestion/ingestion.service';

/**
 * Entrada dos jobs em lote (Cloud Run Jobs), com a mesma imagem da API:
 *   node dist/cli.js migrate | ingest | extract
 * Qualquer erro encerra com código != 0, para o job ser marcado como falho.
 */
const logger = new Logger('Cli');
const EXTRACT_BATCH = 50;

async function migrate(): Promise<void> {
  const pool = new Pool({ connectionString: loadConfig().DATABASE_URL });
  try {
    const applied = await runMigrations(pool, join(process.cwd(), 'db', 'migrations'), (m) => logger.log(m));
    logger.log(applied.length ? `${applied.length} migração(ões) aplicada(s)` : 'banco já atualizado');
  } finally {
    await pool.end();
  }
}

async function ingest(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule);
  try {
    const report = await app.get(IngestionService).run();
    const audit = app.get(AuditService);
    for (const id of report.changedContracts) await audit.auditContract(id, 'ingestion');
    logger.log(`ingestão concluída; ${report.changedContracts.length} contrato(s) reauditado(s)`);
  } finally {
    await app.close();
  }
}

async function extract(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule);
  try {
    const extraction = app.get(ExtractionService);
    for (;;) {
      const r = await extraction.processPending(EXTRACT_BATCH);
      logger.log(`lote de extração: ${JSON.stringify(r)}`);
      // Circuito aberto devolve documentos à fila: para aqui e a próxima execução agendada retoma.
      if (r.claimed < EXTRACT_BATCH || r.deferredCircuitOpen > 0) break;
    }
  } finally {
    await app.close();
  }
}

const commands = new Map([
  ['migrate', migrate],
  ['ingest', ingest],
  ['extract', extract],
]);

async function main(): Promise<void> {
  loadDotEnv();
  const name = process.argv[2] ?? '';
  const command = commands.get(name);
  if (!command) throw new Error(`Comando inválido: "${name}". Use: ${[...commands.keys()].join(' | ')}`);
  await command();
}

main().catch((err: unknown) => {
  logger.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exitCode = 1;
});
