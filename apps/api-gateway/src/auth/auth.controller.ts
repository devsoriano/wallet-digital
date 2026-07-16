import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Post } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { firstValueFrom } from 'rxjs';
import {
  AUTH_PATTERNS,
  AUTH_SERVICE,
  AuthResponse,
  AuthTokens,
  JwtPayload,
  LoginDto,
  PublicUser,
  RefreshDto,
  RegisterDto,
} from '@app/contracts';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { SoloLimiteGlobal } from '../common/decorators/throttle-global.decorator';

@ApiTags('auth')
// Por defecto sólo el límite general. Los throttlers de 5 intentos/15min
// declarados en forRoot se aplicarían si no, a TODA ruta de este controlador:
// el registro quedaba capado a 5 usuarios cada cuarto de hora por IP.
@SoloLimiteGlobal()
@Controller('auth')
export class AuthController {
  constructor(@Inject(AUTH_SERVICE) private readonly auth: ClientProxy) {}

  @Public()
  @Post('register')
  @ApiOperation({ summary: 'Registra un usuario y devuelve sus tokens' })
  @ApiResponse({ status: 201, description: 'Usuario creado' })
  @ApiResponse({ status: 400, description: 'Datos inválidos' })
  @ApiResponse({ status: 409, description: 'El email o documento ya existe' })
  register(@Body() dto: RegisterDto): Promise<AuthResponse> {
    return firstValueFrom(this.auth.send<AuthResponse>(AUTH_PATTERNS.REGISTER, dto));
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  // Revierte el skip de la clase: el login SÍ lleva los dos límites estrictos.
  @SkipThrottle({ 'login-ip': false, 'login-email': false })
  // Dos límites sobre la misma petición: 5 intentos por IP y 5 por cuenta, en
  // 15 minutos. Basta que uno se agote. El de cuenta es el que frena el
  // credential stuffing distribuido, donde cada intento llega de otra IP.
  @Throttle({
    'login-ip': { limit: 5, ttl: 15 * 60 * 1000 },
    'login-email': { limit: 5, ttl: 15 * 60 * 1000 },
  })
  @ApiOperation({ summary: 'Autentica y devuelve tokens' })
  @ApiResponse({ status: 200, description: 'Autenticado' })
  @ApiResponse({ status: 401, description: 'Credenciales inválidas' })
  @ApiResponse({ status: 429, description: 'Demasiados intentos' })
  login(@Body() dto: LoginDto): Promise<AuthResponse> {
    return firstValueFrom(this.auth.send<AuthResponse>(AUTH_PATTERNS.LOGIN, dto));
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rota el refresh token y emite un access nuevo' })
  @ApiResponse({ status: 401, description: 'Refresh token inválido o expirado' })
  refresh(@Body() dto: RefreshDto): Promise<AuthTokens> {
    return firstValueFrom(
      this.auth.send<AuthTokens>(AUTH_PATTERNS.REFRESH, { refreshToken: dto.refreshToken }),
    );
  }

  @Get('me')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Devuelve el usuario del token' })
  @ApiResponse({ status: 401, description: 'Falta el token o no es válido' })
  me(@CurrentUser() user: JwtPayload): Promise<PublicUser> {
    return firstValueFrom(this.auth.send<PublicUser>(AUTH_PATTERNS.FIND_BY_ID, { id: user.sub }));
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoca todos los refresh tokens del usuario' })
  logout(@CurrentUser('sub') userId: string): Promise<{ ok: true }> {
    return firstValueFrom(this.auth.send<{ ok: true }>(AUTH_PATTERNS.LOGOUT, { userId }));
  }
}
