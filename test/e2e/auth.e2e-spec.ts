import { randomUUID } from 'crypto';
import Redis from 'ioredis';

/**
 * E2E contra el stack real: gateway HTTP -> RabbitMQ -> auth-service ->
 * PostgreSQL. Sin mocks. Requiere `npm run stack:up`.
 *
 * El rate limiting es global y vive en Redis, así que se limpia entre tests:
 * si no, el tercer test heredaría los intentos del segundo y fallaría por un
 * motivo que no tiene nada que ver con lo que prueba.
 */
const API = process.env.API_URL ?? 'http://localhost:3000';
const redis = new Redis({ host: 'localhost', port: 6379 });

const post = (path: string, body: unknown, token?: string) =>
  fetch(`${API}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });

const get = (path: string, token?: string) =>
  fetch(`${API}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });

/** res.json() devuelve unknown con strict. Se tipa aquí y no con any suelto. */
const json = <T = AnyBody>(res: Response): Promise<T> => res.json() as Promise<T>;

interface AnyBody {
  user?: { id: string; email: string };
  tokens?: { accessToken: string; refreshToken: string; expiresIn: number };
  error?: string;
  email?: string;
  accessToken?: string;
}

const nuevoUsuario = () => ({
  email: `test-${randomUUID()}@fintech.test`,
  password: 'Password123!',
  firstName: 'Test',
  lastName: 'Usuario',
  documentType: 'CC',
  documentNumber: String(Date.now()).slice(-10),
});

beforeEach(() => redis.flushall());
afterAll(() => redis.quit());

describe('registro', () => {
  test('registra y devuelve tokens sin filtrar el hash', async () => {
    const res = await post('/auth/register', nuevoUsuario());
    expect(res.status).toBe(201);

    const body = await json(res);
    expect(body.user!.id).toBeDefined();
    expect(body.tokens!.accessToken).toBeDefined();
    expect(body.tokens!.refreshToken).toBeDefined();
    expect(body.tokens!.expiresIn).toBe(900);

    // Lo que NO debe salir nunca por la API.
    expect(JSON.stringify(body)).not.toContain('password');
    expect(JSON.stringify(body)).not.toContain('argon2');
  });

  test('rechaza email duplicado con 409', async () => {
    const user = nuevoUsuario();
    await post('/auth/register', user);

    const res = await post('/auth/register', { ...user, documentNumber: '9999999999' });
    expect(res.status).toBe(409);
  });

  test('rechaza password débil con 400', async () => {
    const res = await post('/auth/register', { ...nuevoUsuario(), password: 'abc' });
    expect(res.status).toBe(400);
  });

  test('rechaza email inválido con 400', async () => {
    const res = await post('/auth/register', { ...nuevoUsuario(), email: 'no-es-un-email' });
    expect(res.status).toBe(400);
  });

  /** forbidNonWhitelisted: colar "role":"admin" en el registro no cuela. */
  test('rechaza un intento de escalada de privilegios', async () => {
    const res = await post('/auth/register', { ...nuevoUsuario(), role: 'admin' });
    expect(res.status).toBe(400);

    const body = await json(res);
    expect(body.error).toContain('role');
  });
});

describe('login', () => {
  test('autentica con credenciales correctas', async () => {
    const user = nuevoUsuario();
    await post('/auth/register', user);
    await redis.flushall();

    const res = await post('/auth/login', { email: user.email, password: user.password });
    expect(res.status).toBe(200);
    expect((await json(res)).tokens!.accessToken).toBeDefined();
  });

  test('rechaza password incorrecta con 401', async () => {
    const user = nuevoUsuario();
    await post('/auth/register', user);
    await redis.flushall();

    const res = await post('/auth/login', { email: user.email, password: 'OtraCosa123' });
    expect(res.status).toBe(401);
  });

  /** El mensaje no debe delatar si el email existe: sería un oráculo de cuentas. */
  test('el error de usuario inexistente es idéntico al de password mala', async () => {
    const user = nuevoUsuario();
    await post('/auth/register', user);
    await redis.flushall();

    const passwordMala = await post('/auth/login', { email: user.email, password: 'OtraCosa123' });
    await redis.flushall();
    const noExiste = await post('/auth/login', {
      email: 'fantasma@fintech.test',
      password: 'OtraCosa123',
    });

    expect(passwordMala.status).toBe(noExiste.status);
    expect((await json(passwordMala)).error).toBe((await json(noExiste)).error);
  });
});

describe('rutas protegidas', () => {
  test('/auth/me devuelve el usuario del token', async () => {
    const user = nuevoUsuario();
    const { tokens } = await json(await post('/auth/register', user));

    const res = await get('/auth/me', tokens!.accessToken);
    expect(res.status).toBe(200);
    expect((await json(res)).email).toBe(user.email.toLowerCase());
  });

  test('/auth/me sin token devuelve 401', async () => {
    expect((await get('/auth/me')).status).toBe(401);
  });

  test('/auth/me con token falsificado devuelve 401', async () => {
    const falso = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWxzbyJ9.firmainventada';
    expect((await get('/auth/me', falso)).status).toBe(401);
  });
});

describe('refresh token', () => {
  test('rota el token: el nuevo sirve y el viejo deja de servir', async () => {
    const { tokens } = await json(await post('/auth/register', nuevoUsuario()));

    const res = await post('/auth/refresh', { refreshToken: tokens!.refreshToken });
    expect(res.status).toBe(200);
    const nuevos = await json(res);
    expect(nuevos.accessToken).toBeDefined();

    // La rotación es lo que hace visible un robo: si alguien usa el refresh
    // robado, el legítimo deja de funcionar.
    const reuso = await post('/auth/refresh', { refreshToken: tokens!.refreshToken });
    expect(reuso.status).toBe(401);
  });

  test('rechaza un refresh token inventado', async () => {
    const res = await post('/auth/refresh', { refreshToken: 'a'.repeat(96) });
    expect(res.status).toBe(401);
  });
});

describe('rate limiting', () => {
  test('corta el login por fuerza bruta con 429', async () => {
    const email = `brute-${randomUUID()}@fintech.test`;
    const codes: number[] = [];

    for (let i = 0; i < 7; i++) {
      codes.push((await post('/auth/login', { email, password: 'Mala1234' })).status);
    }

    expect(codes.filter((c) => c === 429).length).toBeGreaterThan(0);
    expect(codes[codes.length - 1]).toBe(429);
  });
});

/**
 * Regresión de un bug real: con noAck:false, NestJS sólo hace ack en el camino
 * feliz. Cada login rechazado dejaba el mensaje sin acknowledge y, al llegar a
 * prefetchCount (10), RabbitMQ dejaba de entregar al consumidor: el
 * auth-service se quedaba mudo para siempre.
 *
 * Diez contraseñas equivocadas tumbaban el servicio. Este test lo reproduce.
 */
describe('regresión: mensajes sin ack bloquean el consumidor', () => {
  test('el servicio sigue respondiendo tras 12 errores seguidos', async () => {
    for (let i = 0; i < 12; i++) {
      await redis.flushall();
      const res = await post('/auth/login', {
        email: `ack-${i}-${randomUUID()}@fintech.test`,
        password: 'Mala1234',
      });
      expect(res.status).toBe(401);
    }

    // Si el consumidor se hubiera bloqueado, esto se colgaría hasta el timeout.
    await redis.flushall();
    const user = nuevoUsuario();
    const res = await post('/auth/register', user);
    expect(res.status).toBe(201);
  }, 60000);
});
