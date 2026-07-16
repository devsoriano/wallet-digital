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
});

export async function resetDb(): Promise<void> {
  await pool.query('TRUNCATE wallet.transactions, wallet.wallets RESTART IDENTITY CASCADE');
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
