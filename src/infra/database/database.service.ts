import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient, QueryResult, QueryResultRow, types } from 'pg';
import { APP_CONFIG } from '../../config/app-config';
import type { AppConfig } from '../../config/app-config';

// DATE como string 'YYYY-MM-DD' (sem conversão de fuso). NUMERIC e INT8 já chegam como string (sem perda).
types.setTypeParser(types.builtins.DATE, (v: string) => v);

export type Queryable = Pick<PoolClient, 'query'>;
export type IsolationLevel = 'READ COMMITTED' | 'REPEATABLE READ' | 'SERIALIZABLE';

/**
 * Dois pools: domínio de auditoria (leitura/escrita) e origem (papel somente leitura).
 * A separação torna a diretriz de governança "a origem não é alterada" verificável no banco.
 */
@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
  readonly pool: Pool;
  readonly sourcePool: Pool;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.pool = new Pool({ connectionString: config.DATABASE_URL, max: 20, application_name: 'auditoria-core' });
    this.sourcePool = new Pool({
      connectionString: config.SOURCE_DATABASE_URL ?? config.DATABASE_URL,
      max: 5,
      application_name: 'auditoria-ingestion-readonly',
    });
    for (const p of [this.pool, this.sourcePool])
      p.on('error', (err) => this.logger.error(`Erro no pool: ${err.message}`));
  }

  query<T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    return this.pool.query<T>(sql, params);
  }

  /** Leitura da origem sempre em transação READ ONLY (defesa em profundidade além do GRANT). */
  async sourceQuery<T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
    const client = await this.sourcePool.connect();
    try {
      await client.query('BEGIN TRANSACTION READ ONLY');
      const res = await client.query<T>(sql, params);
      await client.query('COMMIT');
      return res.rows;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async transaction<T>(
    fn: (client: PoolClient) => Promise<T>,
    isolation: IsolationLevel = 'READ COMMITTED',
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query(`BEGIN ISOLATION LEVEL ${isolation}`);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([this.pool.end(), this.sourcePool.end()]);
  }
}
