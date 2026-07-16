import { readFileSync } from 'fs';
import { join } from 'path';
import { Pool } from 'pg';

/**
 * Los reportes corren como reporting_svc, no como postgres: es el rol que los
 * ejecutará de verdad. Si un reporte necesitara un permiso que ese rol no
 * tiene, estos tests fallan aquí y no en producción.
 */
import { restaurarSeed } from './helpers';

const pool = new Pool({
  host: 'localhost',
  port: 5432,
  database: 'fintech',
  user: 'reporting_svc',
  password: 'reporting_dev_only',
  max: 4,
  connectionTimeoutMillis: 5000,
  statement_timeout: 10000,
});

beforeAll(restaurarSeed);
afterAll(() => pool.end());

const sql = (archivo: string) => readFileSync(join('db', 'queries', archivo), 'utf8');

describe('Ejercicio 2.1 — balance por usuario', () => {
  test('devuelve una fila por usuario con su balance agregado', async () => {
    const { rows } = await pool.query(sql('01-balance-por-usuario.sql'));

    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]).toHaveProperty('balance_total');
    expect(rows[0]).toHaveProperty('total_wallets');
    expect(rows[0]).toHaveProperty('balance_usd');
  });

  test('está ordenado por balance descendente', async () => {
    const { rows } = await pool.query(sql('01-balance-por-usuario.sql'));
    const balances = rows.map((r) => Number(r.balance_total));

    expect(balances).toEqual([...balances].sort((a, b) => b - a));
  });

  test('el total del reporte cuadra con la suma real de las wallets', async () => {
    const { rows } = await pool.query(sql('01-balance-por-usuario.sql'));
    const totalReporte = rows.reduce((acc, r) => acc + Number(r.balance_total), 0);

    const { rows: real } = await pool.query('SELECT COALESCE(SUM(balance),0) AS t FROM wallet.wallets');

    expect(totalReporte).toBeCloseTo(Number(real[0].t), 2);
  });
});

describe('Ejercicio 2.2 — transacciones mensuales y crecimiento', () => {
  test('devuelve volumen y operaciones por mes y tipo', async () => {
    const { rows } = await pool.query(sql('02-transacciones-mensuales.sql'));

    expect(rows.length).toBeGreaterThan(1);
    expect(rows[0]).toHaveProperty('volumen');
    expect(rows[0]).toHaveProperty('tipo');
    expect(rows[0]).toHaveProperty('crecimiento_pct');
  });

  /** Lo que el ejercicio realmente pide: comparación contra el mes anterior. */
  test('calcula crecimiento real contra el mes anterior', async () => {
    const { rows } = await pool.query(sql('02-transacciones-mensuales.sql'));
    const conCrecimiento = rows.filter((r) => r.crecimiento_pct !== null);

    expect(conCrecimiento.length).toBeGreaterThan(0);
  });

  test('el mes más antiguo de cada tipo no tiene con qué compararse', async () => {
    const { rows } = await pool.query(sql('02-transacciones-mensuales.sql'));

    // Ordenado por mes DESC, así que el último de cada tipo es el más antiguo.
    const porTipo = new Map<string, any[]>();
    for (const r of rows) {
      if (!porTipo.has(r.tipo)) porTipo.set(r.tipo, []);
      porTipo.get(r.tipo)!.push(r);
    }
    for (const filas of porTipo.values()) {
      expect(filas[filas.length - 1].volumen_mes_anterior).toBeNull();
    }
  });

  test('el LAG compara dentro del mismo tipo, no entre tipos', async () => {
    const { rows } = await pool.query(sql('02-transacciones-mensuales.sql'));

    const porTipo = new Map<string, any[]>();
    for (const r of rows) {
      if (!porTipo.has(r.tipo)) porTipo.set(r.tipo, []);
      porTipo.get(r.tipo)!.push(r);
    }

    for (const filas of porTipo.values()) {
      // rows viene DESC: filas[i] es más reciente que filas[i+1].
      for (let i = 0; i < filas.length - 1; i++) {
        expect(filas[i].volumen_mes_anterior).toBe(filas[i + 1].volumen);
      }
    }
  });
});

describe('Ejercicio 2.3 — dashboard de créditos', () => {
  test('reporta montos y morosidad por estado', async () => {
    const { rows } = await pool.query(sql('03-dashboard-creditos.sql'));

    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]).toHaveProperty('monto_total');
    expect(rows[0]).toHaveProperty('pct_morosidad');
    expect(rows[0]).toHaveProperty('saldo_por_cobrar');
  });

  test('cubre todos los estados que existen en la tabla', async () => {
    const { rows } = await pool.query(sql('03-dashboard-creditos.sql'));
    const { rows: reales } = await pool.query(
      'SELECT DISTINCT status FROM credit.credit_applications',
    );

    expect(rows.length).toBe(reales.length);
  });

  test('detecta morosidad en los créditos incumplidos', async () => {
    const { rows } = await pool.query(sql('03-dashboard-creditos.sql'));
    const defaulted = rows.find((r) => r.estado === 'defaulted');

    expect(defaulted).toBeDefined();
    expect(Number(defaulted.pct_morosidad)).toBeGreaterThan(0);
  });

  test('la participación del portafolio suma 100%', async () => {
    const { rows } = await pool.query(sql('03-dashboard-creditos.sql'));
    const total = rows.reduce((acc, r) => acc + Number(r.pct_del_portafolio), 0);

    expect(total).toBeCloseTo(100, 1);
  });
});

describe('Ejercicio 2.4 — comportamiento crediticio', () => {
  test('devuelve un ranking encabezado por el puesto 1', async () => {
    const { rows } = await pool.query(sql('04-comportamiento-crediticio.sql'));

    expect(rows.length).toBeGreaterThan(0);
    expect(Number(rows[0].ranking)).toBe(1);
  });

  test('reporta puntualidad, créditos y calificación', async () => {
    const { rows } = await pool.query(sql('04-comportamiento-crediticio.sql'));

    expect(rows[0]).toHaveProperty('pct_puntualidad');
    expect(rows[0]).toHaveProperty('creditos_aprobados');
    expect(rows[0]).toHaveProperty('cuotas_a_tiempo');
    expect(rows[0]).toHaveProperty('calificacion');
  });

  test('el ranking premia la puntualidad: el primero paga mejor que el último', async () => {
    const { rows } = await pool.query(sql('04-comportamiento-crediticio.sql'));
    const primero = rows[0];
    const ultimo = rows[rows.length - 1];

    expect(Number(primero.pct_puntualidad ?? 0)).toBeGreaterThanOrEqual(
      Number(ultimo.pct_puntualidad ?? 0),
    );
  });

  test('sólo incluye usuarios con crédito aprobado', async () => {
    const { rows } = await pool.query(sql('04-comportamiento-crediticio.sql'));

    for (const r of rows) {
      expect(Number(r.creditos_aprobados)).toBeGreaterThan(0);
    }
  });

  test('los cuartiles reparten la población en 4 grupos', async () => {
    const { rows } = await pool.query(sql('04-comportamiento-crediticio.sql'));
    const cuartiles = new Set(rows.map((r) => Number(r.cuartil_comportamiento)));

    expect([...cuartiles].sort()).toEqual([1, 2, 3, 4]);
  });
});
