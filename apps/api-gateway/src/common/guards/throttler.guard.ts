import { ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard, ThrottlerLimitDetail } from '@nestjs/throttler';
import { ThrottlerException } from '@nestjs/throttler';

/**
 * Rate limiting con dos ejes, porque un solo eje siempre deja una puerta.
 *
 *   login-ip     frena a quien prueba muchas cuentas desde una IP
 *   login-email  frena el credential stuffing distribuido: mil IPs distintas
 *                atacando la misma cuenta. Contando sólo por IP, cada intento
 *                parece el primero de un usuario nuevo y nunca se corta.
 *
 * Los dos límites se evalúan sobre la misma petición y basta que uno se agote.
 */
@Injectable()
export class SmartThrottlerGuard extends ThrottlerGuard {
  /**
   * La key es lo que se cuenta. Para el throttler de email se cuenta por
   * cuenta atacada, ignorando de dónde viene la petición; para el resto, por
   * IP como de costumbre.
   */
  protected generateKey(context: ExecutionContext, tracker: string, throttlerName: string): string {
    if (throttlerName === 'login-email') {
      const req = context.switchToHttp().getRequest<{ body?: { email?: string } }>();
      const email = req.body?.email?.toLowerCase().trim() || 'sin-email';
      return `login-email:${email}`;
    }
    return super.generateKey(context, tracker, throttlerName);
  }

  /**
   * El 429 no distingue cuál de los dos límites saltó, a propósito: decirle al
   * atacante "te frenamos por email" le confirma que la cuenta existe y le
   * enseña cómo evadirlo.
   */
  protected async throwThrottlingException(
    _context: ExecutionContext,
    _detail: ThrottlerLimitDetail,
  ): Promise<void> {
    throw new ThrottlerException('Demasiadas peticiones. Inténtalo de nuevo más tarde.');
  }
}
