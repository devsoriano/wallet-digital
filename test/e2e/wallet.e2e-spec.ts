import { randomUUID } from 'crypto';
import Redis from 'ioredis';

/**
 * E2E del dinero contra el stack real. Requiere `npm run stack:up`.
 */
const API = process.env.API_URL ?? 'http://localhost:3000';
const redis = new Redis({ host: 'localhost', port: 6379 });

interface Body {
  id?: string;
  balance?: string;
  balanceAfter?: string;
  amount?: string;
  type?: string;
  error?: string;
  tokens?: { accessToken: string };
  meta?: { total: number; page: number; limit: number; totalPages: number };
  data?: Array<{ id: string; type: string; amount: string }>;
}

const req = (metodo: string, path: string, opts: { token?: string; body?: unknown; key?: string } = {}) =>
  fetch(`${API}${path}`, {
    method: metodo,
    headers: {
      'Content-Type': 'application/json',
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.key ? { 'Idempotency-Key': opts.key } : {}),
    },
    ...(opts.body ? { body: JSON.stringify(opts.body) } : {}),
  });

const json = <T = Body>(r: Response): Promise<T> => r.json() as Promise<T>;

async function crearUsuario(): Promise<string> {
  const n = randomUUID();
  const res = await req('POST', '/auth/register', {
    body: {
      email: `wallet-${n}@fintech.test`,
      password: 'Password123!',
      firstName: 'Usuario',
      lastName: 'Prueba',
      documentType: 'CC',
      documentNumber: n.replace(/\D/g, '').slice(0, 10) || String(Date.now()).slice(-10),
    },
  });
  return (await json(res)).tokens!.accessToken;
}

async function crearWallet(token: string, currency = 'USD'): Promise<string> {
  const res = await req('POST', '/wallets', { token, body: { currency } });
  return (await json(res)).id!;
}

const depositar = (token: string, walletId: string, amount: string) =>
  req('POST', '/transactions/deposit', { token, key: randomUUID(), body: { walletId, amount } });

const saldo = async (token: string, walletId: string): Promise<string> =>
  (await json(await req('GET', `/wallets/${walletId}/balance`, { token }))).balance!;

beforeEach(() => redis.flushall());
afterAll(() => redis.quit());

describe('wallets', () => {
  test('crea una wallet con saldo cero', async () => {
    const token = await crearUsuario();
    const res = await req('POST', '/wallets', { token, body: { currency: 'USD' } });

    expect(res.status).toBe(201);
    const w = await json(res);
    expect(w.balance).toBe('0.0000');
    // El id expuesto es el public_id UUID, nunca el entero interno.
    expect(w.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('rechaza una segunda wallet en la misma moneda', async () => {
    const token = await crearUsuario();
    await crearWallet(token, 'USD');

    const res = await req('POST', '/wallets', { token, body: { currency: 'USD' } });
    expect(res.status).toBe(409);
  });

  test('permite wallets en monedas distintas', async () => {
    const token = await crearUsuario();
    await crearWallet(token, 'USD');

    const res = await req('POST', '/wallets', { token, body: { currency: 'EUR' } });
    expect(res.status).toBe(201);
  });

  /** Wallet ajena y wallet inexistente responden igual: un 403 confirmaría que existe. */
  test('la wallet de otro devuelve 404, no 403', async () => {
    const a = await crearUsuario();
    const b = await crearUsuario();
    const walletDeA = await crearWallet(a);

    const res = await req('GET', `/wallets/${walletDeA}/balance`, { token: b });
    expect(res.status).toBe(404);
  });

  test('exige autenticación', async () => {
    expect((await req('GET', '/wallets')).status).toBe(401);
  });
});

describe('depósitos y retiros', () => {
  test('el depósito acredita el saldo', async () => {
    const token = await crearUsuario();
    const w = await crearWallet(token);

    const res = await depositar(token, w, '500.00');

    expect(res.status).toBe(201);
    expect((await json(res)).balanceAfter).toBe('500.0000');
    expect(await saldo(token, w)).toBe('500.0000');
  });

  test('el retiro descuenta el saldo', async () => {
    const token = await crearUsuario();
    const w = await crearWallet(token);
    await depositar(token, w, '500.00');

    const res = await req('POST', '/transactions/withdraw', {
      token,
      key: randomUUID(),
      body: { walletId: w, amount: '120.00' },
    });

    expect(res.status).toBe(201);
    expect(await saldo(token, w)).toBe('380.0000');
  });

  /**
   * La cadena entera: RAISE EXCEPTION USING ERRCODE='WL001' en PL/pgSQL ->
   * rabbit -> filtro del gateway -> 422.
   *
   * 422 y no 400: la petición se entiende perfectamente, simplemente no
   * procede. Y no 500: esto es el sistema funcionando, no un fallo.
   */
  test('el retiro sin fondos devuelve 422 con el mensaje de la función', async () => {
    const token = await crearUsuario();
    const w = await crearWallet(token);
    await depositar(token, w, '50.00');

    const res = await req('POST', '/transactions/withdraw', {
      token,
      key: randomUUID(),
      body: { walletId: w, amount: '99999.00' },
    });

    expect(res.status).toBe(422);
    expect((await json(res)).error).toContain('Fondos insuficientes');
    expect(await saldo(token, w)).toBe('50.0000');
  });

  test('el historial pagina y ordena del más reciente al más antiguo', async () => {
    const token = await crearUsuario();
    const w = await crearWallet(token);
    for (const monto of ['10.00', '20.00', '30.00']) await depositar(token, w, monto);

    const res = await req('GET', `/wallets/${w}/transactions?page=1&limit=2`, { token });
    const body = await json(res);

    expect(body.meta).toMatchObject({ total: 3, page: 1, limit: 2, totalPages: 2 });
    expect(body.data).toHaveLength(2);
    expect(body.data![0].amount).toBe('30.0000');
  });

  test('el limit se acota a 100 aunque se pida más', async () => {
    const token = await crearUsuario();
    const w = await crearWallet(token);
    await depositar(token, w, '10.00');

    // Sin tope, un ?limit=999999 obliga a postgres a materializar la tabla
    // entera y basta una petición para tumbar el servicio.
    const res = await req('GET', `/wallets/${w}/transactions?limit=999999`, { token });
    expect((await json(res)).meta!.limit).toBe(100);
  });
});

describe('transferencias', () => {
  test('mueve el dinero entre dos usuarios', async () => {
    const a = await crearUsuario();
    const b = await crearUsuario();
    const wa = await crearWallet(a);
    const wb = await crearWallet(b);
    await depositar(a, wa, '1000.00');

    const res = await req('POST', '/transactions/transfer', {
      token: a,
      key: randomUUID(),
      body: { fromWalletId: wa, toWalletId: wb, amount: '250.00' },
    });

    expect(res.status).toBe(201);
    expect(await saldo(a, wa)).toBe('750.0000');
    expect(await saldo(b, wb)).toBe('250.0000');
  });

  test('registra un movimiento en cada wallet', async () => {
    const a = await crearUsuario();
    const b = await crearUsuario();
    const wa = await crearWallet(a);
    const wb = await crearWallet(b);
    await depositar(a, wa, '500.00');
    await req('POST', '/transactions/transfer', {
      token: a,
      key: randomUUID(),
      body: { fromWalletId: wa, toWalletId: wb, amount: '100.00' },
    });

    const deA = await json(await req('GET', `/wallets/${wa}/transactions`, { token: a }));
    const deB = await json(await req('GET', `/wallets/${wb}/transactions`, { token: b }));

    expect(deA.data![0].type).toBe('transfer_out');
    expect(deB.data![0].type).toBe('transfer_in');
  });

  test('rechaza transferir a la misma wallet', async () => {
    const a = await crearUsuario();
    const wa = await crearWallet(a);
    await depositar(a, wa, '100.00');

    const res = await req('POST', '/transactions/transfer', {
      token: a,
      key: randomUUID(),
      body: { fromWalletId: wa, toWalletId: wa, amount: '10.00' },
    });
    expect(res.status).toBe(400);
  });

  test('rechaza transferir entre monedas distintas', async () => {
    const a = await crearUsuario();
    const b = await crearUsuario();
    const wa = await crearWallet(a, 'USD');
    const wb = await crearWallet(b, 'EUR');
    await depositar(a, wa, '100.00');

    // Sin tasas de cambio, mover USD a una wallet EUR sumaría números sin
    // significado. Mejor rechazarlo que inventar una conversión.
    const res = await req('POST', '/transactions/transfer', {
      token: a,
      key: randomUUID(),
      body: { fromWalletId: wa, toWalletId: wb, amount: '10.00' },
    });
    expect(res.status).toBe(409);
  });

  test('rechaza transferir desde una wallet ajena', async () => {
    const a = await crearUsuario();
    const b = await crearUsuario();
    const wa = await crearWallet(a);
    const wb = await crearWallet(b);
    await depositar(a, wa, '500.00');

    const res = await req('POST', '/transactions/transfer', {
      token: b,
      key: randomUUID(),
      body: { fromWalletId: wa, toWalletId: wb, amount: '100.00' },
    });
    expect(res.status).toBe(404);
  });
});

/**
 * El corazón del ejercicio 4: "manejo de estados, idempotencia".
 *
 * RabbitMQ entrega at-least-once y las redes se caen a media petición. Sin
 * llave de idempotencia, un reintento por timeout —del cliente o del broker—
 * duplica dinero. Aquí no es una casilla del checklist: es lo que impide crear
 * dinero de la nada.
 */
describe('idempotencia', () => {
  test('el mismo depósito con la misma llave no duplica el dinero', async () => {
    const token = await crearUsuario();
    const w = await crearWallet(token);
    const key = randomUUID();

    const primera = await req('POST', '/transactions/deposit', {
      token,
      key,
      body: { walletId: w, amount: '500.00' },
    });
    const reintento = await req('POST', '/transactions/deposit', {
      token,
      key,
      body: { walletId: w, amount: '500.00' },
    });

    expect(primera.status).toBe(201);
    expect(reintento.status).toBe(201);

    // Misma transacción devuelta, no una nueva.
    expect((await json(reintento)).id).toBe((await json(primera)).id);
    expect(await saldo(token, w)).toBe('500.0000');

    const hist = await json(await req('GET', `/wallets/${w}/transactions`, { token }));
    expect(hist.meta!.total).toBe(1);
  });

  test('la misma transferencia con la misma llave no se repite', async () => {
    const a = await crearUsuario();
    const b = await crearUsuario();
    const wa = await crearWallet(a);
    const wb = await crearWallet(b);
    await depositar(a, wa, '1000.00');
    const key = randomUUID();
    const body = { fromWalletId: wa, toWalletId: wb, amount: '300.00' };

    await req('POST', '/transactions/transfer', { token: a, key, body });
    await req('POST', '/transactions/transfer', { token: a, key, body });
    await req('POST', '/transactions/transfer', { token: a, key, body });

    // Tres intentos, un solo movimiento de dinero.
    expect(await saldo(a, wa)).toBe('700.0000');
    expect(await saldo(b, wb)).toBe('300.0000');
  });

  test('llaves distintas sí ejecutan operaciones distintas', async () => {
    const token = await crearUsuario();
    const w = await crearWallet(token);

    await req('POST', '/transactions/deposit', {
      token,
      key: randomUUID(),
      body: { walletId: w, amount: '100.00' },
    });
    await req('POST', '/transactions/deposit', {
      token,
      key: randomUUID(),
      body: { walletId: w, amount: '100.00' },
    });

    expect(await saldo(token, w)).toBe('200.0000');
  });

  test('sin la cabecera Idempotency-Key devuelve 400', async () => {
    const token = await crearUsuario();
    const w = await crearWallet(token);

    const res = await req('POST', '/transactions/deposit', {
      token,
      body: { walletId: w, amount: '100.00' },
    });

    expect(res.status).toBe(400);
    expect((await json(res)).error).toContain('Idempotency-Key');
  });

  test('rechaza una llave que no sea UUID v4', async () => {
    const token = await crearUsuario();
    const w = await crearWallet(token);

    // "deposito-1" parece razonable hasta que el cliente la reutiliza sin
    // querer y su segundo depósito legítimo se responde con el primero.
    const res = await fetch(`${API}/transactions/deposit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': 'deposito-1',
      },
      body: JSON.stringify({ walletId: w, amount: '100.00' }),
    });

    expect(res.status).toBe(400);
  });
});

describe('validación de montos', () => {
  test.each([
    ['negativo', '-50.00'],
    ['cero', '0'],
    ['con 6 decimales', '10.123456'],
    ['texto', 'mucho'],
    ['notación científica', '1e5'],
  ])('rechaza un monto %s', async (_caso, amount) => {
    const token = await crearUsuario();
    const w = await crearWallet(token);

    const res = await req('POST', '/transactions/deposit', {
      token,
      key: randomUUID(),
      body: { walletId: w, amount },
    });
    expect(res.status).toBe(400);
  });

  /**
   * El monto viaja como string porque JSON.parse convierte los números a
   * double, y un double no representa 0.1 exactamente. Con `number` el importe
   * llegaría ya corrompido antes de tocar el NUMERIC(19,4).
   */
  test('conserva los 4 decimales sin redondear', async () => {
    const token = await crearUsuario();
    const w = await crearWallet(token);

    await depositar(token, w, '0.1234');
    await depositar(token, w, '0.1234');
    await depositar(token, w, '0.1234');

    expect(await saldo(token, w)).toBe('0.3702');
  });
});
