import { pool, restaurarSeed } from './helpers';

beforeAll(restaurarSeed);
afterAll(() => pool.end());

/**
 * El seed es parte del entregable, no un accesorio: los reportes del ejercicio
 * 2 no se pueden verificar sin datos con la forma correcta.
 *
 * Estos tests existen porque la primera versión del seed generaba sólo 2 de los
 * 8 estados de crédito y ningún pago, y todo "funcionaba" igual: las tablas
 * tenían filas, nada fallaba, y el dashboard salía mutilado sin avisar.
 *
 * El beforeAll restaura el seed en vez de confiar en cómo lo dejó la suite
 * anterior: otras suites truncan wallet, y los e2e registran usuarios reales
 * por la API.
 */
describe('seed', () => {
  test('hay usuarios con los tres roles', async () => {
    const { rows } = await pool.query(
      'SELECT role, COUNT(*)::INT AS n FROM auth.users GROUP BY role ORDER BY role',
    );
    const roles = Object.fromEntries(rows.map((r) => [r.role, r.n]));
    expect(roles.admin).toBeGreaterThan(0);
    expect(roles.analyst).toBeGreaterThan(0);
    expect(roles.user).toBeGreaterThan(0);
  });

  test('todo usuario tiene perfil crediticio', async () => {
    const { rows } = await pool.query(`
      SELECT COUNT(*)::INT AS huerfanos
        FROM auth.users u
        LEFT JOIN credit.credit_profiles p ON p.user_id = u.id
       WHERE p.user_id IS NULL
    `);
    expect(rows[0].huerfanos).toBe(0);
  });

  test('los scores están dispersos, para que el ranking tenga qué ordenar', async () => {
    const { rows } = await pool.query(
      'SELECT COUNT(DISTINCT score)::INT AS distintos FROM credit.credit_profiles',
    );
    expect(rows[0].distintos).toBeGreaterThan(5);
  });

  /** El LAG() del reporte 2 necesita más de un mes o devuelve NULL siempre. */
  test('hay al menos 6 meses de historia de transacciones', async () => {
    const { rows } = await pool.query(`
      SELECT COUNT(DISTINCT date_trunc('month', created_at))::INT AS meses
        FROM wallet.transactions
    `);
    expect(rows[0].meses).toBeGreaterThanOrEqual(6);
  });

  /** El bug original: sólo salían 2 de 8 estados y el dashboard quedaba cojo. */
  test('los 8 estados de crédito están representados', async () => {
    const { rows } = await pool.query(
      'SELECT DISTINCT status FROM credit.credit_applications ORDER BY status',
    );
    const estados = rows.map((r) => r.status);
    expect(estados).toEqual(
      expect.arrayContaining([
        'pending',
        'under_review',
        'approved',
        'rejected',
        'disbursed',
        'active',
        'paid',
        'defaulted',
      ]),
    );
  });

  test('hay créditos morosos con cuotas vencidas, para el % de morosidad', async () => {
    const { rows } = await pool.query(`
      SELECT COUNT(*)::INT AS n
        FROM credit.installments
       WHERE status = 'overdue' AND due_date < CURRENT_DATE
    `);
    expect(rows[0].n).toBeGreaterThan(0);
  });

  test('hay cuotas pagadas y sus pagos registrados', async () => {
    const { rows } = await pool.query(`
      SELECT
        (SELECT COUNT(*)::INT FROM credit.installments WHERE status = 'paid') AS cuotas_pagadas,
        (SELECT COUNT(*)::INT FROM credit.payments) AS pagos
    `);
    expect(rows[0].cuotas_pagadas).toBeGreaterThan(0);
    expect(rows[0].pagos).toBeGreaterThan(0);
  });

  /**
   * El seed sirve para entrar, no sólo para llenar tablas.
   *
   * La primera versión llevaba un password_hash inventado: tenía el formato
   * exacto de Argon2id, el INSERT no se quejaba, los reportes salían preciosos
   * y los 20 usuarios eran incapaces de autenticarse. Nadie se enteraba hasta
   * intentar el login.
   */
  test('el hash de los usuarios es un Argon2id real que verifica Password123!', async () => {
    const argon2 = await import('argon2');
    const { rows } = await pool.query<{ password_hash: string }>(
      "SELECT password_hash FROM auth.users WHERE email = 'user5@fintech.test'",
    );

    expect(rows).toHaveLength(1);
    expect(await argon2.verify(rows[0].password_hash, 'Password123!')).toBe(true);
    expect(await argon2.verify(rows[0].password_hash, 'OtraCosa123')).toBe(false);
  });

  test('todo crédito con plan tiene sus cuotas completas', async () => {
    const { rows } = await pool.query(`
      SELECT COUNT(*)::INT AS incompletos
        FROM credit.credit_applications ca
        JOIN (
          SELECT credit_id, COUNT(*)::INT AS n FROM credit.installments GROUP BY credit_id
        ) i ON i.credit_id = ca.id
       WHERE i.n <> ca.term_months
    `);
    expect(rows[0].incompletos).toBe(0);
  });
});
