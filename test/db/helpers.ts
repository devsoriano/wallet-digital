import { readFileSync } from 'fs';
import { join } from 'path';
import { Pool } from 'pg';

/**
 * Pool con el superusuario: los tests necesitan TRUNCATE y crear datos en
 * cualquier schema. El aislamiento por usuario de servicio se prueba aparte,
 * en aislamiento.test.ts, conectando con las credenciales acotadas.
 */
export const pool = new Pool({
  host: 'localhost',
  port: 5432,
  database: 'fintech',
  user: 'postgres',
  password: 'postgres_dev_only',
  max: 20,

  // Una query que se queda esperando un lock muere a los 5s con SQLSTATE 57014
  // en vez de colgarse hasta que Jest corte por timeout. La diferencia importa:
  // un fallo con código es un diagnóstico, un timeout de 30s es una adivinanza.
  statement_timeout: 5000,

  // Sin esto, cuando el pool se agota (justo lo que pasa si las transacciones
  // se abrazan) la petición espera indefinidamente y el síntoma tapa la causa.
  connectionTimeoutMillis: 5000,
});

/** Vacía wallet por completo. Para las suites que crean sus propios datos. */
export async function resetDb(): Promise<void> {
  await pool.query('TRUNCATE wallet.transactions, wallet.wallets RESTART IDENTITY CASCADE');
}

/**
 * Trunca todo y vuelve a correr el seed.
 *
 * La llama en beforeAll la suite que NECESITA el seed, no la que lo rompe.
 * Invertir la responsabilidad es lo que hace que el orden de los archivos deje
 * de importar: quien depende de unos datos se los garantiza él mismo, en vez de
 * confiar en que la suite anterior limpiara bien.
 */
export async function restaurarSeed(): Promise<void> {
  await pool.query(`
    TRUNCATE auth.users, auth.refresh_tokens,
             wallet.wallets, wallet.transactions,
             credit.credit_profiles, credit.credit_applications,
             credit.installments, credit.payments
    RESTART IDENTITY CASCADE
  `);
  await pool.query(readFileSync(join('db', 'init', '09-seed.sql'), 'utf8'));
}



export async function crearWallet(userId: string, balance: string): Promise<number> {
  const { rows } = await pool.query<{ id: number }>(
    'INSERT INTO wallet.wallets (user_id, balance) VALUES ($1, $2) RETURNING id',
    [userId, balance],
  );
  return rows[0].id;
}

export async function saldo(walletId: number): Promise<string> {
  const { rows } = await pool.query<{ balance: string }>(
    'SELECT balance FROM wallet.wallets WHERE id = $1',
    [walletId],
  );
  return rows[0].balance;
}

export const U1 = '11111111-1111-1111-1111-111111111111';
export const U2 = '22222222-2222-2222-2222-222222222222';
