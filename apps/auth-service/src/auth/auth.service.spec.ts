import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { RpcException } from '@nestjs/microservices';
import * as argon2 from 'argon2';
import { AuthService } from './auth.service';
import { UsersRepository, UserRow } from './users.repository';

/**
 * Unitarios de auth-service. Aquí vive la seguridad, así que se prueba lo que
 * un atacante intentaría, no sólo el camino feliz.
 *
 * argon2 NO se mockea: hashear de verdad es lo único que demuestra que el hash
 * guardado verifica la contraseña. Un mock de argon2 probaría que sabemos
 * llamar a una función, que no es el punto.
 */
describe('AuthService', () => {
  let service: AuthService;
  let users: jest.Mocked<UsersRepository>;
  let jwt: { signAsync: jest.Mock };

  const USER_ID = '11111111-1111-4111-8111-111111111111';
  let hashReal: string;

  const usuario = (over: Partial<UserRow> = {}): UserRow => ({
    id: USER_ID,
    email: 'rafael@fintech.test',
    password_hash: hashReal,
    first_name: 'Rafael',
    last_name: 'Soriano',
    role: 'user',
    status: 'active',
    created_at: new Date('2026-01-01'),
    ...over,
  });

  beforeAll(async () => {
    hashReal = await argon2.hash('Password123!', {
      type: argon2.argon2id,
      memoryCost: 65536,
      timeCost: 3,
      parallelism: 4,
    });
  });

  beforeEach(async () => {
    users = {
      findByEmail: jest.fn(),
      findById: jest.fn(),
      create: jest.fn(),
      saveRefreshToken: jest.fn(),
      findValidRefreshToken: jest.fn(),
      revokeRefreshToken: jest.fn(),
      revokeAllForUser: jest.fn(),
    } as unknown as jest.Mocked<UsersRepository>;

    jwt = { signAsync: jest.fn().mockResolvedValue('jwt-firmado') };

    const mod = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: UsersRepository, useValue: users },
        { provide: JwtService, useValue: jwt },
        { provide: ConfigService, useValue: { getOrThrow: () => 'secreto-de-test' } },
      ],
    }).compile();

    service = mod.get(AuthService);
  });

  describe('registro', () => {
    test('guarda un hash Argon2id, nunca la contraseña', async () => {
      users.create.mockImplementation(async (data) => usuario({ password_hash: data.passwordHash }));

      await service.register({
        email: 'nuevo@fintech.test',
        password: 'Password123!',
        firstName: 'Nuevo',
        lastName: 'Usuario',
        documentType: 'CC' as never,
        documentNumber: '123456',
      });

      const guardado = users.create.mock.calls[0][0].passwordHash;
      expect(guardado).toMatch(/^\$argon2id\$/);
      expect(guardado).not.toContain('Password123!');
      // Y el hash verifica de verdad: no es una cadena decorativa.
      expect(await argon2.verify(guardado, 'Password123!')).toBe(true);
    });

    test('la respuesta no filtra el hash', async () => {
      users.create.mockResolvedValue(usuario());

      const res = await service.register({
        email: 'nuevo@fintech.test',
        password: 'Password123!',
        firstName: 'Nuevo',
        lastName: 'Usuario',
        documentType: 'CC' as never,
        documentNumber: '123456',
      });

      expect(JSON.stringify(res)).not.toContain('argon2');
      expect(res.user).not.toHaveProperty('password_hash');
    });

    /**
     * Se deja que el UNIQUE de la base decida en vez de consultar antes: un
     * SELECT previo tiene una ventana de carrera entre la comprobación y el
     * INSERT. El constraint no la tiene.
     */
    test('traduce el UNIQUE a 409 sin consultar antes', async () => {
      users.create.mockRejectedValue({ code: '23505' });

      await expect(
        service.register({
          email: 'repe@fintech.test',
          password: 'Password123!',
          firstName: 'Repe',
          lastName: 'Tido',
          documentType: 'CC' as never,
          documentNumber: '123456',
        }),
      ).rejects.toMatchObject({ error: expect.objectContaining({ status: 409 }) });

      expect(users.findByEmail).not.toHaveBeenCalled();
    });
  });

  describe('login', () => {
    test('autentica con la contraseña correcta', async () => {
      users.findByEmail.mockResolvedValue(usuario());

      const res = await service.login({ email: 'rafael@fintech.test', password: 'Password123!' });

      expect(res.tokens.accessToken).toBe('jwt-firmado');
      expect(res.user.id).toBe(USER_ID);
    });

    test('rechaza la contraseña incorrecta', async () => {
      users.findByEmail.mockResolvedValue(usuario());

      await expect(
        service.login({ email: 'rafael@fintech.test', password: 'NoEsLaMia1' }),
      ).rejects.toBeInstanceOf(RpcException);
    });

    /**
     * Distinguir "no existe" de "contraseña mala" convierte el login en un
     * oráculo que confirma qué cuentas existen. El mensaje debe ser idéntico.
     */
    test('el mensaje es idéntico para email inexistente y contraseña mala', async () => {
      users.findByEmail.mockResolvedValue(usuario());
      const passwordMala = await service
        .login({ email: 'rafael@fintech.test', password: 'Mala1234' })
        .catch((e) => e);

      users.findByEmail.mockResolvedValue(null);
      const noExiste = await service
        .login({ email: 'fantasma@fintech.test', password: 'Mala1234' })
        .catch((e) => e);

      expect(noExiste.error).toEqual(passwordMala.error);
    });

    test('rechaza a un usuario suspendido, aunque la contraseña sea correcta', async () => {
      users.findByEmail.mockResolvedValue(usuario({ status: 'suspended' }));

      await expect(
        service.login({ email: 'rafael@fintech.test', password: 'Password123!' }),
      ).rejects.toMatchObject({ error: expect.objectContaining({ status: 403 }) });
    });

    test('el JWT lleva rol pero no datos personales', async () => {
      users.findByEmail.mockResolvedValue(usuario({ role: 'analyst' }));

      await service.login({ email: 'rafael@fintech.test', password: 'Password123!' });

      const payload = jwt.signAsync.mock.calls[0][0];
      expect(payload).toEqual({ sub: USER_ID, email: 'rafael@fintech.test', role: 'analyst' });
      expect(payload).not.toHaveProperty('first_name');
      expect(payload).not.toHaveProperty('password_hash');
    });

    test('guarda el refresh token hasheado, no en claro', async () => {
      users.findByEmail.mockResolvedValue(usuario());

      const res = await service.login({ email: 'rafael@fintech.test', password: 'Password123!' });

      const guardado = users.saveRefreshToken.mock.calls[0][1];
      // Si la tabla se filtra, los tokens guardados no son utilizables.
      expect(guardado).not.toBe(res.tokens.refreshToken);
      expect(guardado).toMatch(/^[a-f0-9]{64}$/);
    });
  });

  describe('refresh', () => {
    /** Rotativo: usar el token lo revoca. Si alguien lo robó, el legítimo se entera. */
    test('revoca el token usado y emite uno nuevo', async () => {
      users.findValidRefreshToken.mockResolvedValue({ id: 'rt-1', user_id: USER_ID });
      users.findById.mockResolvedValue(usuario());

      const res = await service.refresh('un-token-cualquiera');

      expect(users.revokeRefreshToken).toHaveBeenCalledWith('rt-1');
      expect(res.accessToken).toBe('jwt-firmado');
      expect(users.saveRefreshToken).toHaveBeenCalled();
    });

    test('rechaza un token que no existe o ya se usó', async () => {
      users.findValidRefreshToken.mockResolvedValue(null);

      await expect(service.refresh('inventado')).rejects.toMatchObject({
        error: expect.objectContaining({ status: 401 }),
      });
    });

    test('un token válido de un usuario suspendido no sirve', async () => {
      users.findValidRefreshToken.mockResolvedValue({ id: 'rt-1', user_id: USER_ID });
      users.findById.mockResolvedValue(usuario({ status: 'suspended' }));

      await expect(service.refresh('token')).rejects.toMatchObject({
        error: expect.objectContaining({ status: 401 }),
      });
      expect(users.revokeRefreshToken).not.toHaveBeenCalled();
    });
  });

  describe('logout', () => {
    test('revoca todas las sesiones del usuario', async () => {
      await service.logout(USER_ID);

      expect(users.revokeAllForUser).toHaveBeenCalledWith(USER_ID);
    });
  });

  describe('findById', () => {
    test('devuelve el usuario sin el hash', async () => {
      users.findById.mockResolvedValue(usuario());

      const res = await service.findById(USER_ID);

      expect(res.email).toBe('rafael@fintech.test');
      expect(res).not.toHaveProperty('password_hash');
    });

    test('un usuario inexistente da 404', async () => {
      users.findById.mockResolvedValue(null);

      await expect(service.findById('no-existe')).rejects.toMatchObject({
        error: expect.objectContaining({ status: 404 }),
      });
    });
  });
});
