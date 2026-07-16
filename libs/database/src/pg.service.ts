import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient, QueryResultRow } from 'pg';

export const PG_POOL = 'PG_POOL';

/**
 * Acceso a PostgreSQL con SQL a la vista.
 *
 * No hay ORM a propósito: el examen califica el SQL, y db/init/*.sql es la
 * única fuente de verdad del esquema. Un ORM querría gestionar sus propias
 * migraciones y habría dos fuentes peleándose por el mismo esquema.
 */
@Injectable()
export class PgService implements OnModuleDestroy {
  private readonly logger = new Logger(PgService.name);

  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T[]> {
    const { rows } = await this.pool.query<T>(sql, params);
    return rows;
  }

  async queryOne<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T | null> {
    const rows = await this.query<T>(sql, params);
    return rows[0] ?? null;
  }

  /**
   * Ejecuta fn dentro de una transacción, con la MISMA conexión.
   *
   * Tomar el cliente del pool y pasarlo es el punto: si fn usara this.query()
   * cada sentencia saldría por una conexión distinta del pool y el BEGIN no
   * cubriría nada. Es un error silencioso — todo "funciona" hasta que algo
   * falla a medias y no se revierte.
   */
  async transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
    this.logger.log('pool de postgres cerrado');
  }
}
