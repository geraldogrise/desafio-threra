import { Pool } from 'pg';
import { join } from 'node:path';
import { loadConfig, loadDotEnv } from '../src/config/app-config';
import { runSqlFiles } from '../src/infra/database/migrator';

/** Cria/popula a SIMULAÇÃO das tabelas de origem (schema `origem`) e o papel somente leitura. */
async function main() {
  loadDotEnv();
  const pool = new Pool({ connectionString: loadConfig().DATABASE_URL });
  try {
    await runSqlFiles(pool, join(__dirname, '..', 'db', 'source'));
    console.log('origem simulada criada e populada (schema origem, papel origem_leitura)');
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
