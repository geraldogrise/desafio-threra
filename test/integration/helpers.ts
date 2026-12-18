import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { join } from 'node:path';
import { Pool } from 'pg';
import { AppModule } from '../../src/app.module';
import { APP_CONFIG, loadConfig, loadDotEnv } from '../../src/config/app-config';
import { runMigrations, runSqlFiles } from '../../src/infra/database/migrator';
import { DomainExceptionFilter } from '../../src/shared/http/domain-exception.filter';

loadDotEnv();

const ADMIN_URL =
  process.env.TEST_ADMIN_URL ?? process.env.DATABASE_URL ?? 'postgres://auditoria:auditoria@127.0.0.1:5433/auditoria';
const TEST_DB = process.env.TEST_DB_NAME ?? 'auditoria_test';

const withDb = (url: string, db: string, user?: string) => {
  const u = new URL(url);
  u.pathname = `/${db}`;
  if (user) {
    u.username = user;
    u.password = user;
  }
  return u.toString();
};

export const TEST_URL = withDb(ADMIN_URL, TEST_DB);
export const TEST_SOURCE_URL = withDb(ADMIN_URL, TEST_DB, 'origem_leitura');

/** Banco de teste isolado: recria origem simulada + schema de auditoria do zero. */
export async function resetDatabase(): Promise<Pool> {
  const admin = new Pool({ connectionString: ADMIN_URL });
  const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [TEST_DB]);
  if (!exists.rowCount) await admin.query(`CREATE DATABASE ${TEST_DB}`);
  await admin.end();

  const pool = new Pool({ connectionString: TEST_URL });
  await pool.query('DROP SCHEMA IF EXISTS auditoria CASCADE; DROP TABLE IF EXISTS public.schema_migrations;');
  await runSqlFiles(pool, join(__dirname, '..', '..', 'db', 'source'));
  await runMigrations(pool, join(__dirname, '..', '..', 'db', 'migrations'));
  return pool;
}

export async function createApp(): Promise<INestApplication> {
  const config = loadConfig({
    ...process.env,
    DATABASE_URL: TEST_URL,
    SOURCE_DATABASE_URL: TEST_SOURCE_URL,
    AI_PROVIDER: 'mock',
    MOCK_AI_FAILURE_RATE: '0',
  });
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG)
    .useValue(config)
    .compile();
  const app = moduleRef.createNestApplication({ logger: ['error'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new DomainExceptionFilter());
  await app.init();
  await app.listen(0);
  return app;
}

export async function http(app: INestApplication, method: string, path: string, body?: unknown) {
  const url = `${await app.getUrl()}${path}`.replace('[::1]', '127.0.0.1');
  const res = await fetch(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
