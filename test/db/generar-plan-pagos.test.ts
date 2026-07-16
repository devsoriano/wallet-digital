import { pool, limpiarYCerrar, U1 } from './helpers';

beforeEach(() => pool.query('TRUNCATE credit.credit_applications RESTART IDENTITY CASCADE'));
afterAll(limpiarYCerrar);

async function crearCredito(
  monto: string,
  plazo: number,
  tasa: string,
  status = 'approved',
): Promise<number> {
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO credit.credit_applications
       (user_id, requested_amount, approved_amount, term_months, interest_rate, status)
     VALUES ($1, $2, $2, $3, $4, $5::credit.application_status)
     RETURNING id`,
    [U1, monto, plazo, tasa, status],
  );
  return rows[0].id;
}

const generar = (id: number) => pool.query('SELECT credit.generar_plan_pagos($1)', [id]);

describe('generar_plan_pagos', () => {
  test('genera exactamente N cuotas', async () => {
    const id = await crearCredito('1000.0000', 12, '0.0200');
    await generar(id);

    const { rows } = await pool.query(
      'SELECT COUNT(*)::INT AS n FROM credit.installments WHERE credit_id = $1',
      [id],
    );
    expect(rows[0].n).toBe(12);
  });

  /**
   * El centavo que se pierde.
   *
   * $1000 a 3 meses sin interés da $333.333... por cuota. Redondeado son
   * $333.33, y tres de esas suman $999.99: falta un centavo, y ese centavo es
   * un descuadre contable real.
   *
   * La última cuota liquida el saldo exacto en lugar de repetir la cuota
   * redondeada. Es lo que hace un banco.
   */
  test('la suma del capital es exactamente el principal, sin perder el centavo', async () => {
    const id = await crearCredito('1000.0000', 3, '0.0000');
    await generar(id);

    const { rows } = await pool.query(
      'SELECT SUM(principal) AS capital FROM credit.installments WHERE credit_id = $1',
      [id],
    );
    expect(rows[0].capital).toBe('1000.0000');
  });

  test('la última cuota absorbe el residuo de redondeo', async () => {
    const id = await crearCredito('1000.0000', 3, '0.0000');
    await generar(id);

    const { rows } = await pool.query(
      `SELECT total_amount FROM credit.installments
        WHERE credit_id = $1 ORDER BY installment_number`,
      [id],
    );
    expect(rows.map((r) => r.total_amount)).toEqual(['333.3300', '333.3300', '333.3400']);
  });

  test('con interés, el capital sigue sumando el principal exacto', async () => {
    const id = await crearCredito('5000.0000', 24, '0.0175');
    await generar(id);

    const { rows } = await pool.query(
      'SELECT SUM(principal) AS capital FROM credit.installments WHERE credit_id = $1',
      [id],
    );
    expect(rows[0].capital).toBe('5000.0000');
  });

  test('el interés decrece y el capital crece a lo largo del plan', async () => {
    const id = await crearCredito('5000.0000', 12, '0.0200');
    await generar(id);

    const { rows } = await pool.query(
      `SELECT interest, principal FROM credit.installments
        WHERE credit_id = $1 ORDER BY installment_number`,
      [id],
    );
    expect(Number(rows[0].interest)).toBeGreaterThan(Number(rows[11].interest));
    expect(Number(rows[0].principal)).toBeLessThan(Number(rows[11].principal));
  });

  test('las cuotas vencen en meses consecutivos', async () => {
    const id = await crearCredito('1000.0000', 3, '0.0100');
    await generar(id);

    const { rows } = await pool.query(
      `SELECT due_date FROM credit.installments WHERE credit_id = $1 ORDER BY installment_number`,
      [id],
    );
    expect(rows).toHaveLength(3);
    expect(new Date(rows[1].due_date).getTime()).toBeGreaterThan(new Date(rows[0].due_date).getTime());
    expect(new Date(rows[2].due_date).getTime()).toBeGreaterThan(new Date(rows[1].due_date).getTime());
  });

  test('rechaza generar plan sobre un crédito no aprobado (CR001)', async () => {
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO credit.credit_applications (user_id, requested_amount, term_months, status)
       VALUES ($1, '500.0000', 6, 'pending') RETURNING id`,
      [U1],
    );
    await expect(generar(rows[0].id)).rejects.toMatchObject({ code: 'CR001' });
  });

  test('rechaza generar dos veces el mismo plan (CR002)', async () => {
    const id = await crearCredito('1000.0000', 6, '0.0200');
    await generar(id);

    await expect(generar(id)).rejects.toMatchObject({ code: 'CR002' });
  });

  test('rechaza un crédito inexistente (CR003)', async () => {
    await expect(generar(999999)).rejects.toMatchObject({ code: 'CR003' });
  });
});
