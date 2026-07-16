import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import Redis from 'ioredis';

/**
 * E2E del crédito contra el stack real: gateway -> credit-service -> rabbit ->
 * wallet-service -> postgres. Requiere `npm run stack:up`.
 */
const API = process.env.API_URL ?? 'http://localhost:3000';
const redis = new Redis({ host: 'localhost', port: 6379 });
const db = new Pool({
  host: 'localhost',
  port: 5432,
  database: 'fintech',
  user: 'postgres',
  password: 'postgres_dev_only',
});

interface Body {
  id?: string;
  status?: string;
  balance?: string;
  approvedAmount?: string;
  rejectionReason?: string;
  number?: number;
  paidAmount?: string;
  totalAmount?: string;
  error?: string;
  user?: { id: string };
  tokens?: { accessToken: string };
}

const req = (metodo: string, path: string, o: { token?: string; body?: unknown; key?: string } = {}) =>
  fetch(`${API}${path}`, {
    method: metodo,
    headers: {
      'Content-Type': 'application/json',
      ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}),
      ...(o.key ? { 'Idempotency-Key': o.key } : {}),
    },
    ...(o.body ? { body: JSON.stringify(o.body) } : {}),
  });

const json = <T = Body>(r: Response): Promise<T> => r.json() as Promise<T>;

async function registrar(): Promise<{ token: string; id: string }> {
  const n = randomUUID();
  const body = await json(
    await req('POST', '/auth/register', {
      body: {
        email: `credit-${n}@fintech.test`,
        password: 'Password123!',
        firstName: 'Cliente',
        lastName: 'Prueba',
        documentType: 'CC',
        documentNumber: String(Date.now()).slice(-8) + Math.floor(Math.random() * 99),
      },
    }),
  );
  return { token: body.tokens!.accessToken, id: body.user!.id };
}

/**
 * Un analista no se puede crear por la API: el registro siempre da rol 'user' y
 * mandar "role":"admin" lo rechaza el ValidationPipe. Eso es justamente lo que
 * se quiere, así que aquí se promueve por SQL y se reloguea —el rol viaja en el
 * JWT, y el token viejo seguiría diciendo 'user'—.
 */
async function crearAnalista(): Promise<string> {
  const n = randomUUID();
  const email = `analista-${n}@fintech.test`;
  const alta = await json(
    await req('POST', '/auth/register', {
      body: {
        email,
        password: 'Password123!',
        firstName: 'Ana',
        lastName: 'Lista',
        documentType: 'CC',
        documentNumber: String(Date.now()).slice(-8) + Math.floor(Math.random() * 99),
      },
    }),
  );
  await db.query(`UPDATE auth.users SET role = 'analyst' WHERE id = $1`, [alta.user!.id]);
  await redis.flushall();

  const login = await json(await req('POST', '/auth/login', { body: { email, password: 'Password123!' } }));
  return login.tokens!.accessToken;
}

const crearWallet = async (token: string): Promise<string> =>
  (await json(await req('POST', '/wallets', { token, body: { currency: 'USD' } }))).id!;

const solicitar = async (token: string, amount = '5000.00', termMonths = 12): Promise<string> =>
  (await json(await req('POST', '/credits/applications', { token, body: { amount, termMonths } }))).id!;

const saldo = async (token: string, w: string): Promise<string> =>
  (await json(await req('GET', `/wallets/${w}/balance`, { token }))).balance!;

beforeEach(() => redis.flushall());
afterAll(async () => {
  await redis.quit();
  await db.end();
});

describe('solicitud de crédito', () => {
  test('crea la solicitud en estado pending', async () => {
    const { token } = await registrar();
    const res = await req('POST', '/credits/applications', {
      token,
      body: { amount: '3000.00', termMonths: 6, purpose: 'vivienda' },
    });

    expect(res.status).toBe(201);
    expect((await json(res)).status).toBe('pending');
  });

  test.each([
    ['plazo de 0 meses', { amount: '1000.00', termMonths: 0 }],
    ['plazo de 200 meses', { amount: '1000.00', termMonths: 200 }],
    ['monto negativo', { amount: '-1000.00', termMonths: 12 }],
    ['monto no numérico', { amount: 'mucho', termMonths: 12 }],
  ])('rechaza %s', async (_caso, body) => {
    const { token } = await registrar();
    expect((await req('POST', '/credits/applications', { token, body })).status).toBe(400);
  });

  test('un usuario no ve las solicitudes de otro', async () => {
    const a = await registrar();
    const b = await registrar();
    const credito = await solicitar(a.token);

    expect((await req('GET', `/credits/applications/${credito}`, { token: b.token })).status).toBe(404);
  });
});

describe('aprobación', () => {
  test('un usuario no puede aprobar su propio crédito', async () => {
    const { token } = await registrar();
    const credito = await solicitar(token);

    const res = await req('PATCH', `/credits/applications/${credito}/approve`, {
      token,
      body: { interestRate: '0.0250' },
    });
    expect(res.status).toBe(403);
  });

  test('el analista aprueba y genera el plan de cuotas', async () => {
    const { token } = await registrar();
    await crearWallet(token);
    const analista = await crearAnalista();
    const credito = await solicitar(token, '5000.00', 12);

    const res = await req('PATCH', `/credits/applications/${credito}/approve`, {
      token: analista,
      body: { interestRate: '0.0250' },
    });

    expect(res.status).toBe(200);
    expect((await json(res)).approvedAmount).toBe('5000.0000');

    const cuotas = await json<Array<{ number: number; principal: string; totalAmount: string }>>(
      await req('GET', `/credits/${credito}/installments`, { token }),
    );
    expect(cuotas).toHaveLength(12);

    // El residuo de redondeo va en la última cuota: la suma del capital tiene
    // que ser el principal exacto, sin centavos huérfanos.
    const capital = cuotas.reduce((acc, c) => acc + Number(c.principal), 0);
    expect(capital).toBeCloseTo(5000, 2);
  });

  test('no se puede aprobar por más de lo solicitado', async () => {
    const { token } = await registrar();
    const analista = await crearAnalista();
    const credito = await solicitar(token, '1000.00');

    const res = await req('PATCH', `/credits/applications/${credito}/approve`, {
      token: analista,
      body: { approvedAmount: '99999.00', interestRate: '0.0250' },
    });
    expect(res.status).toBe(400);
  });

  test('no se puede aprobar dos veces', async () => {
    const { token } = await registrar();
    await crearWallet(token);
    const analista = await crearAnalista();
    const credito = await solicitar(token);

    await req('PATCH', `/credits/applications/${credito}/approve`, {
      token: analista,
      body: { interestRate: '0.0250' },
    });
    const segunda = await req('PATCH', `/credits/applications/${credito}/approve`, {
      token: analista,
      body: { interestRate: '0.0250' },
    });

    expect(segunda.status).toBe(409);
  });

  test('el rechazo guarda el motivo', async () => {
    const { token } = await registrar();
    const analista = await crearAnalista();
    const credito = await solicitar(token);

    const res = await req('PATCH', `/credits/applications/${credito}/reject`, {
      token: analista,
      body: { reason: 'Score crediticio insuficiente' },
    });

    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.status).toBe('rejected');
    expect(body.rejectionReason).toBe('Score crediticio insuficiente');
  });
});

/**
 * La saga: aprobar vive en credit-service y desembolsar en wallet-service, con
 * conexiones distintas a postgres. No hay un BEGIN que cubra a los dos, así que
 * es una saga con compensación, no una transacción distribuida.
 */
describe('saga de desembolso', () => {
  test('aprobar acredita el dinero en la wallet del usuario', async () => {
    const { token } = await registrar();
    const w = await crearWallet(token);
    const analista = await crearAnalista();
    const credito = await solicitar(token, '5000.00');

    expect(await saldo(token, w)).toBe('0.0000');

    const res = await req('PATCH', `/credits/applications/${credito}/approve`, {
      token: analista,
      body: { interestRate: '0.0250' },
    });

    expect((await json(res)).status).toBe('disbursed');
    expect(await saldo(token, w)).toBe('5000.0000');
  });

  /**
   * Sin wallet no hay dónde desembolsar. La aprobación NO se revierte: es una
   * decisión de negocio ya tomada, y deshacerla porque falta la mecánica sería
   * tirar el trabajo del analista. Queda lista para reintentar.
   */
  test('sin wallet queda pendiente de desembolso, no rechazado', async () => {
    const { token } = await registrar();
    const analista = await crearAnalista();
    const credito = await solicitar(token);

    const res = await req('PATCH', `/credits/applications/${credito}/approve`, {
      token: analista,
      body: { interestRate: '0.0250' },
    });

    expect((await json(res)).status).toBe('approved_pending_disbursement');

    // Y las cuotas ya existen: la aprobación se completó.
    const cuotas = await json<unknown[]>(await req('GET', `/credits/${credito}/installments`, { token }));
    expect(cuotas.length).toBeGreaterThan(0);
  });

  /**
   * Cierra la saga. Antes este endpoint no existía: el método estaba escrito, el
   * estado documentado como "punto de reintento"... y ninguna ruta lo invocaba.
   * Un crédito que cayera en approved_pending_disbursement se quedaba ahí para
   * siempre. Había un test que verificaba que se llegaba a ese estado, pero
   * ninguno que saliera de él.
   */
  test('el reintento rescata un crédito que quedó pendiente de desembolso', async () => {
    const { token } = await registrar();
    const analista = await crearAnalista();
    const credito = await solicitar(token, '2000.00');

    // Sin wallet: el desembolso no tiene destino.
    const aprobado = await json(
      await req('PATCH', `/credits/applications/${credito}/approve`, {
        token: analista,
        body: { interestRate: '0.0200' },
      }),
    );
    expect(aprobado.status).toBe('approved_pending_disbursement');

    // El usuario crea la wallet que le faltaba.
    const w = await crearWallet(token);
    expect(await saldo(token, w)).toBe('0.0000');

    const res = await req('PATCH', `/credits/applications/${credito}/retry-disbursement`, {
      token: analista,
    });

    expect(res.status).toBe(200);
    expect((await json(res)).status).toBe('disbursed');
    expect(await saldo(token, w)).toBe('2000.0000');
  });

  test('reintentar un crédito ya desembolsado devuelve 409 y no duplica', async () => {
    const { token } = await registrar();
    const w = await crearWallet(token);
    const analista = await crearAnalista();
    const credito = await solicitar(token, '1500.00');

    await req('PATCH', `/credits/applications/${credito}/approve`, {
      token: analista,
      body: { interestRate: '0.0200' },
    });
    expect(await saldo(token, w)).toBe('1500.0000');

    const res = await req('PATCH', `/credits/applications/${credito}/retry-disbursement`, {
      token: analista,
    });

    expect(res.status).toBe(409);
    expect(await saldo(token, w)).toBe('1500.0000');
  });

  test('un usuario normal no puede forzar un reintento', async () => {
    const { token } = await registrar();
    const analista = await crearAnalista();
    const credito = await solicitar(token);
    await req('PATCH', `/credits/applications/${credito}/approve`, {
      token: analista,
      body: { interestRate: '0.0200' },
    });

    const res = await req('PATCH', `/credits/applications/${credito}/retry-disbursement`, { token });
    expect(res.status).toBe(403);
  });

  /**
   * La llave de idempotencia del desembolso es el public_id del crédito:
   * determinista. Si el primer intento movió el dinero y se perdió la
   * respuesta, el segundo devuelve aquella transacción en vez de desembolsar
   * otra vez.
   */
  test('el desembolso no duplica el dinero al reintentarse', async () => {
    const { token } = await registrar();
    const w = await crearWallet(token);
    const analista = await crearAnalista();
    const credito = await solicitar(token, '2000.00');

    await req('PATCH', `/credits/applications/${credito}/approve`, {
      token: analista,
      body: { interestRate: '0.0250' },
    });
    expect(await saldo(token, w)).toBe('2000.0000');

    // Un segundo approve se rechaza por estado, así que el dinero no se toca.
    await req('PATCH', `/credits/applications/${credito}/approve`, {
      token: analista,
      body: { interestRate: '0.0250' },
    });
    expect(await saldo(token, w)).toBe('2000.0000');
  });
});

describe('pago de cuotas', () => {
  async function creditoDesembolsado(amount = '5000.00', term = 12) {
    const { token } = await registrar();
    const w = await crearWallet(token);
    const analista = await crearAnalista();
    const credito = await solicitar(token, amount, term);
    await req('PATCH', `/credits/applications/${credito}/approve`, {
      token: analista,
      body: { interestRate: '0.0250' },
    });
    return { token, w, credito };
  }

  test('pagar cobra de la wallet y marca la cuota', async () => {
    const { token, w, credito } = await creditoDesembolsado();

    const res = await req('POST', `/credits/${credito}/payments`, {
      token,
      key: randomUUID(),
      body: { walletId: w },
    });

    expect(res.status).toBe(201);
    const cuota = await json(res);
    expect(cuota.number).toBe(1);
    expect(cuota.status).toBe('paid');
    expect(cuota.paidAmount).toBe(cuota.totalAmount);

    expect(Number(await saldo(token, w))).toBeCloseTo(5000 - Number(cuota.totalAmount), 2);
  });

  test('el crédito pasa de disbursed a active al primer pago', async () => {
    const { token, w, credito } = await creditoDesembolsado();

    await req('POST', `/credits/${credito}/payments`, { token, key: randomUUID(), body: { walletId: w } });

    const estado = (await json(await req('GET', `/credits/applications/${credito}`, { token }))).status;
    expect(estado).toBe('active');
  });

  test('el reintento con la misma llave no cobra dos veces', async () => {
    const { token, w, credito } = await creditoDesembolsado();
    const key = randomUUID();

    await req('POST', `/credits/${credito}/payments`, { token, key, body: { walletId: w } });
    const saldoTrasPagar = await saldo(token, w);

    await req('POST', `/credits/${credito}/payments`, { token, key, body: { walletId: w } });

    expect(await saldo(token, w)).toBe(saldoTrasPagar);
  });

  test('paga las cuotas en orden, de la más antigua a la más nueva', async () => {
    const { token, w, credito } = await creditoDesembolsado();

    const a = await json(await req('POST', `/credits/${credito}/payments`, { token, key: randomUUID(), body: { walletId: w } }));
    const b = await json(await req('POST', `/credits/${credito}/payments`, { token, key: randomUUID(), body: { walletId: w } }));

    expect(a.number).toBe(1);
    expect(b.number).toBe(2);
  });

  test('sin fondos devuelve 422 y la cuota sigue pendiente', async () => {
    const { token, w, credito } = await creditoDesembolsado();

    // Se vacía la wallet: el crédito se desembolsó, pero el usuario se lo gastó.
    const s = await saldo(token, w);
    await req('POST', '/transactions/withdraw', {
      token,
      key: randomUUID(),
      body: { walletId: w, amount: s },
    });

    const res = await req('POST', `/credits/${credito}/payments`, {
      token,
      key: randomUUID(),
      body: { walletId: w },
    });

    expect(res.status).toBe(422);
    expect((await json(res)).error).toContain('Fondos insuficientes');

    const cuotas = await json<Array<{ status: string }>>(
      await req('GET', `/credits/${credito}/installments`, { token }),
    );
    expect(cuotas[0].status).toBe('pending');
  });

  test('liquidar la última cuota cierra el crédito', async () => {
    // Plazo de 1 mes: una sola cuota y el crédito queda saldado.
    const { token, w, credito } = await creditoDesembolsado('1000.00', 1);

    // Hace falta dinero propio: la cuota es 1025 (1000 + 2.5% de interés) y el
    // desembolso fue de 1000. Nadie paga los intereses con lo que le prestaron.
    await req('POST', '/transactions/deposit', {
      token,
      key: randomUUID(),
      body: { walletId: w, amount: '100.00' },
    });

    await req('POST', `/credits/${credito}/payments`, { token, key: randomUUID(), body: { walletId: w } });

    const estado = (await json(await req('GET', `/credits/applications/${credito}`, { token }))).status;
    expect(estado).toBe('paid');
  });

  test('exige la cabecera Idempotency-Key', async () => {
    const { token, w, credito } = await creditoDesembolsado();

    const res = await req('POST', `/credits/${credito}/payments`, { token, body: { walletId: w } });
    expect(res.status).toBe(400);
  });
});

describe('reportes del ejercicio 2', () => {
  test.each([
    'balance-por-usuario',
    'transacciones-mensuales',
    'dashboard-creditos',
    'comportamiento-crediticio',
  ])('/reports/%s responde para un analista', async (nombre) => {
    const analista = await crearAnalista();

    const res = await req('GET', `/reports/${nombre}`, { token: analista });
    expect(res.status).toBe(200);
    // Array.isArray y no toBeInstanceOf: el array que devuelve fetch nativo
    // viene de otro realm y no comparte el constructor Array de esta suite.
    expect(Array.isArray(await json<unknown[]>(res))).toBe(true);
  });

  /** Los reportes cruzan datos de todos: un usuario normal vería saldos ajenos. */
  test('un usuario normal no puede leerlos', async () => {
    const { token } = await registrar();

    const res = await req('GET', '/reports/balance-por-usuario', { token });
    expect(res.status).toBe(403);
  });

  test('sin token devuelve 401', async () => {
    expect((await req('GET', '/reports/dashboard-creditos')).status).toBe(401);
  });
});

/**
 * Regresión: los throttlers de 5 intentos/15min declarados en forRoot se
 * aplicaban a TODAS las rutas, no sólo al login. El registro quedaba capado a 5
 * usuarios cada cuarto de hora por IP.
 *
 * No lo detectó ningún test porque todos hacen flushall en beforeEach: el
 * propio arnés borraba la evidencia. Por eso este test NO limpia redis.
 */
describe('regresión: el rate limit del login no debe estrangular el resto', () => {
  test('permite más de 5 registros seguidos sin limpiar redis', async () => {
    const codigos: number[] = [];

    for (let i = 0; i < 7; i++) {
      const n = randomUUID();
      const res = await req('POST', '/auth/register', {
        body: {
          email: `throttle-${n}@fintech.test`,
          password: 'Password123!',
          firstName: 'Reg',
          lastName: 'Test',
          documentType: 'CC',
          documentNumber: String(Date.now()).slice(-8) + i,
        },
      });
      codigos.push(res.status);
    }

    expect(codigos.every((c) => c === 201)).toBe(true);
  });

  test('pero el login sigue cortando a los 5 intentos', async () => {
    await redis.flushall();
    const codigos: number[] = [];

    for (let i = 0; i < 7; i++) {
      const res = await req('POST', '/auth/login', {
        body: { email: 'fuerza-bruta@fintech.test', password: 'Mala1234' },
      });
      codigos.push(res.status);
    }

    expect(codigos).toContain(429);
  });
});
