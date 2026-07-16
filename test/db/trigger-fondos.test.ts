import { pool, resetDb, crearWallet, limpiarYCerrar, U1 } from './helpers';

beforeEach(resetDb);
afterAll(limpiarYCerrar);

/**
 * El examen pide la función que verifica balances Y el trigger que impide
 * retiros sin fondos. La redundancia es intencional: la función es la puerta
 * principal, el trigger es la red que atrapa a quien inserta por fuera de ella
 * (un admin con psql, un script de migración, un bug futuro).
 *
 * Estos tests entran por fuera de procesar_transaccion a propósito.
 */
describe('trigger verificar_fondos_suficientes', () => {
  test('bloquea un retiro insertado por fuera de la función', async () => {
    const a = await crearWallet(U1, '50.0000');

    await expect(
      pool.query(
        `INSERT INTO wallet.transactions (wallet_id, type, amount, balance_after)
         VALUES ($1, 'withdrawal', '999.0000', '-949.0000')`,
        [a],
      ),
    ).rejects.toMatchObject({ code: 'WL001' });
  });

  test('bloquea un transfer_out que dejaría el saldo negativo', async () => {
    const a = await crearWallet(U1, '10.0000');

    await expect(
      pool.query(
        `INSERT INTO wallet.transactions (wallet_id, type, amount, balance_after)
         VALUES ($1, 'transfer_out', '500.0000', '-490.0000')`,
        [a],
      ),
    ).rejects.toMatchObject({ code: 'WL001' });
  });

  test('permite un depósito por fuera de la función', async () => {
    const a = await crearWallet(U1, '50.0000');

    await expect(
      pool.query(
        `INSERT INTO wallet.transactions (wallet_id, type, amount, balance_after)
         VALUES ($1, 'deposit', '10.0000', '60.0000')`,
        [a],
      ),
    ).resolves.toBeDefined();
  });

  test('permite un retiro legítimo con fondos suficientes', async () => {
    const a = await crearWallet(U1, '100.0000');
    await pool.query('UPDATE wallet.wallets SET balance = 40 WHERE id = $1', [a]);

    await expect(
      pool.query(
        `INSERT INTO wallet.transactions (wallet_id, type, amount, balance_after)
         VALUES ($1, 'withdrawal', '60.0000', '40.0000')`,
        [a],
      ),
    ).resolves.toBeDefined();
  });

  test('la función sigue operando con el trigger activo', async () => {
    const a = await crearWallet(U1, '200.0000');

    await pool.query('SELECT wallet.procesar_transaccion($1,$2,$3,$4)', [a, null, '50.0000', 'withdrawal']);

    const { rows } = await pool.query('SELECT balance FROM wallet.wallets WHERE id=$1', [a]);
    expect(rows[0].balance).toBe('150.0000');
  });
});
