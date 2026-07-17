import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { RpcErrorFilter } from '@app/common';
import { AUTH_PATTERNS, LoginDto, RegisterDto } from '@app/contracts';
import { AuthService } from './auth.service';

/**
 * Sin @Get ni @Post: este servicio no habla HTTP. Sólo escucha RabbitMQ.
 * El único puerto expuesto al exterior es el del gateway.
 */
@Controller()
@UseFilters(new RpcErrorFilter())
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @MessagePattern(AUTH_PATTERNS.REGISTER)
  register(@Payload() dto: RegisterDto) {
    return this.auth.register(dto);
  }

  @MessagePattern(AUTH_PATTERNS.LOGIN)
  login(@Payload() dto: LoginDto) {
    return this.auth.login(dto);
  }

  @MessagePattern(AUTH_PATTERNS.REFRESH)
  refresh(@Payload() payload: { refreshToken: string }) {
    return this.auth.refresh(payload.refreshToken);
  }

  @MessagePattern(AUTH_PATTERNS.LOGOUT)
  logout(@Payload() payload: { userId: string }) {
    return this.auth.logout(payload.userId);
  }

  @MessagePattern(AUTH_PATTERNS.FIND_BY_ID)
  findById(@Payload() payload: { id: string }) {
    return this.auth.findById(payload.id);
  }
}
