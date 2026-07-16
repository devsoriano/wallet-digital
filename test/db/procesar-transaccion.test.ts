import { pool, resetDb, crearWallet, saldo, limpiarYCerrar, U1, U2 } from './helpers';

beforeEach(resetDb);
afterAll(limpiarYCerrar);

const procesar = (origen: number | null, destino: number | null, monto: string, tipo: string) =>
  pool.query('SELECT wallet.procesar_transaccion($1,$2,$3,$4)', [origen, destino, monto, tipo]);

describe('procesar_transaccion', () => {
  test('transfiere y deja ambos saldos correctos', async () => {
    const a = await crearWallet(U1, '1000.0000');
    const b = await crearWallet(U2, '0.0000');

    await procesar(a, b, '250.0000', 'transfer');

    expect(await saldo(a)).toBe('750.0000');
    expect(await saldo(b)).toBe('250.0000');
  });

  test('registra un movimiento por cada lado de la transferencia', async () => {
    const a = await crearWallet(U1, '500.0000');
    const b = await crearWallet(U2, '0.0000');

    await procesar(a, b, '100.0000', 'transfer');

    const { rows } = await pool.query(
      'SELECT wallet_id, type, amount, balance_after FROM wallet.transactions ORDER BY id',
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ wallet_id: a, type: 'transfer_out', balance_after: '400.0000' });
    expect(rows[1]).toMatchObject({ wallet_id: b, type: 'transfer_in', balance_after: '100.0000' });
  });

  test('acredita un depósito cuando no hay wallet origen', async () => {
    const a = await crearWallet(U1, '0.0000');

    await procesar(null, a, '300.0000', 'deposit');

    expect(await saldo(a)).toBe('300.0000');
  });

  test('descuenta un retiro cuando no hay wallet destino', async () => {
    const a = await crearWallet(U1, '300.0000');

    await procesar(a, null, '120.0000', 'withdrawal');

    expect(await saldo(a)).toBe('180.0000');
  });

  test('rechaza transferencia sin fondos con SQLSTATE WL001', async () => {
    const a = await crearWallet(U1, '10.0000');
    const b = await crearWallet(U2, '0.0000');

    await expect(procesar(a, b, '999.0000', 'transfer')).rejects.toMatchObject({ code: 'WL001' });

    // Y el rechazo no deja rastro: la transacción entera se revierte.
    expect(await saldo(a)).toBe('10.0000');
    expect(await saldo(b)).toBe('0.0000');
    const { rows } = await pool.query('SELECT COUNT(*)::INT AS n FROM wallet.transactions');
    expect(rows[0].n).toBe(0);
  });

  test('rechaza monto no positivo con SQLSTATE WL002', async () => {
    const a = await crearWallet(U1, '100.0000');
    const b = await crearWallet(U2, '0.0000');

    await expect(procesar(a, b, '-5.0000', 'transfer')).rejects.toMatchObject({ code: 'WL002' });
    await expect(procesar(a, b, '0.0000', 'transfer')).rejects.toMatchObject({ code: 'WL002' });
  });

  test('rechaza wallet origen inexistente con SQLSTATE WL003', async () => {
    const b = await crearWallet(U2, '0.0000');

    await expect(procesar(999999, b, '10.0000', 'transfer')).rejects.toMatchObject({ code: 'WL003' });
  });

  /**
   * El test que justifica el orden determinista de bloqueo.
   *
   * Con FOR UPDATE en el orden de los argumentos, T1 (A->B) bloquea A y pide B
   * mientras T2 (B->A) bloquea B y pide A: se abrazan y PostgreSQL mata una.
   * Bloqueando siempre por id ascendente, T2 espera en vez de abrazarse.
   *
   * Si alguien "simplifica" la función a un solo FOR UPDATE con IN (...),
   * este test empieza a fallar con deadlock detected (SQLSTATE 40P01).
   */
  test('100 transferencias cruzadas en paralelo: sin deadlock y el dinero cuadra', async () => {
    const a = await crearWallet(U1, '10000.0000');
    const b = await crearWallet(U2, '10000.0000');

    const ops = Array.from({ length: 100 }, (_, i) =>
      i % 2 === 0 ? procesar(a, b, '10.0000', 'transfer') : procesar(b, a, '10.0000', 'transfer'),
    );
    const resultados = await Promise.allSettled(ops);

    // Se asierta sobre los SQLSTATE, no sobre el conteo: cuando esto falla, el
    // mensaje dice "40P01 deadlock detected" y el diagnóstico es inmediato. Un
    // toHaveLength(0) sólo diría "esperaba 0, recibí 100" y a investigar.
    const errores = resultados.flatMap((r) =>
      r.status === 'rejected' ? [{ code: r.reason.code, message: r.reason.message }] : [],
    );
    expect(errores).toEqual([]);

    const { rows } = await pool.query('SELECT SUM(balance) AS total FROM wallet.wallets');
    expect(rows[0].total).toBe('20000.0000');
  });
});
