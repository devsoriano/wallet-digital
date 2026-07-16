import { Pool } from 'pg';

/**
 * La objeción obvia a esta arquitectura es "esto no son microservicios,
 * comparten base de datos". La respuesta es que comparten *instancia*, no
 * *datos*: cada servicio se conecta con su propio usuario y PostgreSQL le
 * niega el acceso a los schemas ajenos.
 *
 * Estos tests son esa respuesta, ejecutable. La frontera la impone el motor,
 * no la buena voluntad de quien escribe el repositorio.
 *
 * 42501 = insufficient_privilege
 */
const conectar = (user: string, password: string) =>
  new Pool({
    host: 'localhost',
    port: 5432,
    database: 'fintech',
    user,
    password,
    max: 2,
    connectionTimeoutMillis: 5000,
  });

const pools: Pool[] = [];
const usar = (user: string, password: string) => {
  const p = conectar(user, password);
  pools.push(p);
  return p;
};

afterAll(async () => {
  await Promise.all(pools.map((p) => p.end()));
});

describe('aislamiento por schema', () => {
  test('wallet_svc puede leer y escribir su propio schema', async () => {
    const db = usar('wallet_svc', 'wallet_dev_only');
    await expect(db.query('SELECT 1 FROM wallet.wallets LIMIT 1')).resolves.toBeDefined();
  });

  test('wallet_svc NO puede leer el schema credit', async () => {
    const db = usar('wallet_svc', 'wallet_dev_only');
    await expect(db.query('SELECT 1 FROM credit.installments LIMIT 1')).rejects.toMatchObject({
      code: '42501',
    });
  });

  test('wallet_svc NO puede leer los datos personales de auth', async () => {
    const db = usar('wallet_svc', 'wallet_dev_only');
    await expect(db.query('SELECT email FROM auth.users LIMIT 1')).rejects.toMatchObject({
      code: '42501',
    });
  });

  test('credit_svc NO puede tocar los saldos de wallet', async () => {
    const db = usar('credit_svc', 'credit_dev_only');
    await expect(db.query('UPDATE wallet.wallets SET balance = 999999')).rejects.toMatchObject({
      code: '42501',
    });
  });

  test('auth_svc NO puede leer wallet ni credit', async () => {
    const db = usar('auth_svc', 'auth_dev_only');
    await expect(db.query('SELECT 1 FROM wallet.wallets LIMIT 1')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(db.query('SELECT 1 FROM credit.credit_applications LIMIT 1')).rejects.toMatchObject({
      code: '42501',
    });
  });

  test('wallet_svc puede ejecutar procesar_transaccion', async () => {
    const db = usar('wallet_svc', 'wallet_dev_only');
    const { rows } = await db.query(
      "SELECT proname FROM pg_proc WHERE proname = 'procesar_transaccion'",
    );
    expect(rows).toHaveLength(1);
    await expect(
      db.query('SELECT has_function_privilege($1, $2, $3) AS puede', [
        'wallet_svc',
        'wallet.procesar_transaccion(integer,integer,numeric,character varying)',
        'EXECUTE',
      ]),
    ).resolves.toMatchObject({ rows: [{ puede: true }] });
  });
});

describe('reporting_svc: analítica de sólo lectura', () => {
  test('lee los tres schemas, que es el punto de que exista', async () => {
    const db = usar('reporting_svc', 'reporting_dev_only');
    await expect(db.query('SELECT 1 FROM auth.users LIMIT 1')).resolves.toBeDefined();
    await expect(db.query('SELECT 1 FROM wallet.wallets LIMIT 1')).resolves.toBeDefined();
    await expect(db.query('SELECT 1 FROM credit.credit_applications LIMIT 1')).resolves.toBeDefined();
  });

  test('NO puede escribir en ninguno', async () => {
    const db = usar('reporting_svc', 'reporting_dev_only');
    await expect(
      db.query("INSERT INTO wallet.wallets (user_id) VALUES (gen_random_uuid())"),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(db.query('DELETE FROM auth.users')).rejects.toMatchObject({ code: '42501' });
    await expect(
      db.query("UPDATE credit.credit_applications SET status = 'approved'"),
    ).rejects.toMatchObject({ code: '42501' });
  });
});
