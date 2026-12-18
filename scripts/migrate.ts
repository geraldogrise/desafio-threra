import { Pool } from 'pg';
import { join } from 'node:path';
import { loadConfig, loadDotEnv } from '../src/config/app-config';
import { runMigrations } from '../src/infra/database/migrator';

/** npm run db:migrate [-- --reset]   (--reset apaga o schema de auditoria antes) */
async function main() {
  loadDotEnv();
  const cfg = loadConfig();
  const pool = new Pool({ connectionString: cfg.DATABASE_URL });
  try {
    if (process.argv.includes('--reset')) {
      await pool.query('DROP SCHEMA IF EXISTS auditoria CASCADE; DROP TABLE IF EXISTS public.schema_migrations;');
      console.log('schema auditoria removido');
    }
    const applied = await runMigrations(pool, join(__dirname, '..', 'db', 'migrations'), console.log);
    console.log(applied.length ? `${applied.length} migração(ões) aplicada(s)` : 'banco já atualizado');
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
