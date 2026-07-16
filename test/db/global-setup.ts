import { readFileSync } from 'fs';
import { join } from 'path';
import { Pool } from 'pg';

/**
 * Deja la base en un estado conocido antes de que corra el primer test de db.
 *
 * Hace falta porque los e2e registran usuarios reales por la API y esa basura
 * sobrevive entre corridas: un usuario creado por /auth/register no tiene
 * perfil crediticio (correcto — el registro no lo crea), y el test del seed que
 * exige perfil para todo usuario empezaba a fallar por datos ajenos.
 *
 * Los tests no deben depender de qué corrió antes.
 */
export default async function globalSetup(): Promise<void> {
  const pool = new Pool({
    host: 'localhost',
    port: 5432,
    database: 'fintech',
    user: 'postgres',
    password: 'postgres_dev_only',
  });

  await pool.query(`
    TRUNCATE auth.users, auth.refresh_tokens,
             wallet.wallets, wallet.transactions,
             credit.credit_profiles, credit.credit_applications,
             credit.installments, credit.payments
    RESTART IDENTITY CASCADE
  `);
  await pool.query(readFileSync(join(__dirname, '..', '..', 'db', 'init', '09-seed.sql'), 'utf8'));
  await pool.end();
}
