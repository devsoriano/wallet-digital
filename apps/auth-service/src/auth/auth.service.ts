import { createHash, randomBytes } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { RpcException } from '@nestjs/microservices';
import * as argon2 from 'argon2';
import {
  AuthResponse,
  AuthTokens,
  JwtPayload,
  LoginDto,
  PublicUser,
  RegisterDto,
} from '@app/contracts';
import { UsersRepository, UserRow, toPublicUser } from './users.repository';

const ACCESS_TTL_SECONDS = 15 * 60;
const REFRESH_TTL_DAYS = 7;
const PG_UNIQUE_VIOLATION = '23505';

/**
 * Argon2id: ganador del Password Hashing Competition y la recomendación actual
 * de OWASP. Los parámetros son el perfil moderado sugerido — 64 MB de memoria
 * es lo que hace caro el ataque con GPU, que es el punto de Argon2 frente a
 * bcrypt.
 */
const ARGON2_OPTIONS: argon2.Options = {
  type: argon2.argon2id,
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 4,
};

/**
 * Hash de descarte para igualar tiempos cuando el email no existe.
 *
 * Sin esto, "email inexistente" responde en microsegundos y "contraseña
 * incorrecta" tarda ~40ms: la diferencia le dice al atacante qué cuentas
 * existen, y el mensaje idéntico deja de servir de nada.
 *
 * Es un hash REAL (de una contraseña que nadie conoce), no uno inventado: así
 * argon2 hace el trabajo criptográfico completo antes de rechazarlo, que es
 * justamente lo que se busca gastar.
 */
const HASH_DESCARTE = '$argon2id$v=19$m=65536,t=3,p=4$P57ajTPcE9GPh7NcKb+45g$V7cP8Hfli6uyDjuTgZr8VrEyjzHfxsvoNpwC3UzYw7g';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly users: UsersRepository,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  async register(dto: RegisterDto): Promise<AuthResponse> {
    const passwordHash = await argon2.hash(dto.password, ARGON2_OPTIONS);

    let user: UserRow;
    try {
      user = await this.users.create({ ...dto, passwordHash });
    } catch (error: unknown) {
      // Se deja que el UNIQUE de la base decida en vez de consultar antes: un
      // SELECT previo tiene una ventana de carrera entre la comprobación y el
      // INSERT. El constraint no la tiene.
      if ((error as { code?: string }).code === PG_UNIQUE_VIOLATION) {
        throw new RpcException({ status: 409, message: 'El email o documento ya está registrado' });
      }
      throw error;
    }

    const tokens = await this.emitirTokens(user);
    this.logger.log(`usuario registrado: ${user.id}`);
    return { user: toPublicUser(user), tokens };
  }

  async login(dto: LoginDto): Promise<AuthResponse> {
    const user = await this.users.findByEmail(dto.email);

    // Mismo mensaje para email inexistente y password incorrecta: distinguirlos
    // convierte el login en un oráculo que confirma qué emails existen.
    const credencialesInvalidas = () =>
      new RpcException({ status: 401, message: 'Credenciales inválidas' });

    if (!user) {
      // Se gasta el mismo tiempo que costaría verificar una contraseña real.
      await argon2.verify(HASH_DESCARTE, dto.password).catch(() => false);
      throw credencialesInvalidas();
    }

    const passwordOk = await argon2.verify(user.password_hash, dto.password).catch(() => false);
    if (!passwordOk) throw credencialesInvalidas();

    if (user.status !== 'active') {
      throw new RpcException({ status: 403, message: 'La cuenta está suspendida' });
    }

    const tokens = await this.emitirTokens(user);
    return { user: toPublicUser(user), tokens };
  }

  /**
   * Refresh rotativo: el token usado se revoca y se emite uno nuevo. Si alguien
   * roba un refresh token y lo usa, el legítimo deja de funcionar y el robo se
   * hace visible en vez de pasar desapercibido.
   */
  async refresh(refreshToken: string): Promise<AuthTokens> {
    const hash = this.hashToken(refreshToken);
    const guardado = await this.users.findValidRefreshToken(hash);

    if (!guardado) {
      throw new RpcException({ status: 401, message: 'Refresh token inválido o expirado' });
    }

    const user = await this.users.findById(guardado.user_id);
    if (!user || user.status !== 'active') {
      throw new RpcException({ status: 401, message: 'Refresh token inválido o expirado' });
    }

    await this.users.revokeRefreshToken(guardado.id);
    return this.emitirTokens(user);
  }

  async logout(userId: string): Promise<{ ok: true }> {
    await this.users.revokeAllForUser(userId);
    return { ok: true };
  }

  async findById(id: string): Promise<PublicUser> {
    const user = await this.users.findById(id);
    if (!user) throw new RpcException({ status: 404, message: 'Usuario no encontrado' });
    return toPublicUser(user);
  }

  private async emitirTokens(user: UserRow): Promise<AuthTokens> {
    const payload: JwtPayload = { sub: user.id, email: user.email, role: user.role };

    const accessToken = await this.jwt.signAsync(payload, {
      secret: this.config.getOrThrow<string>('JWT_SECRET'),
      expiresIn: ACCESS_TTL_SECONDS,
    });

    // El refresh es un valor opaco al azar, no un JWT: no necesita llevar
    // información y así no hay nada que descifrar si se filtra.
    const refreshToken = randomBytes(48).toString('hex');
    const expiresAt = new Date(Date.now() + REFRESH_TTL_DAYS * 24 * 60 * 60 * 1000);
    await this.users.saveRefreshToken(user.id, this.hashToken(refreshToken), expiresAt);

    return { accessToken, refreshToken, expiresIn: ACCESS_TTL_SECONDS };
  }

  /** SHA-256 basta aquí: el token ya es 48 bytes aleatorios, no hay nada que forzar por diccionario. */
  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
