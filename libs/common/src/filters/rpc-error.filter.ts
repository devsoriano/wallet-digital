import { ArgumentsHost, Catch, Logger, RpcExceptionFilter } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { Observable, throwError } from 'rxjs';

/**
 * Normaliza lo que un microservicio devuelve cuando algo falla.
 *
 * Las RpcException llevan {status, message} y viajan tal cual hasta el gateway,
 * que las convierte en la respuesta HTTP. Cualquier otra cosa —un fallo real,
 * no previsto— se registra aquí con su traza y sale como 500 genérico: el
 * detalle interno se queda en los logs, no en la respuesta al cliente.
 */
@Catch()
export class RpcErrorFilter implements RpcExceptionFilter {
  private readonly logger = new Logger(RpcErrorFilter.name);

  catch(exception: unknown, _host: ArgumentsHost): Observable<never> {
    if (exception instanceof RpcException) {
      return throwError(() => exception.getError());
    }

    this.logger.error('excepción no controlada en el handler', (exception as Error)?.stack);
    return throwError(() => ({ status: 500, message: 'Error interno del servicio' }));
  }
}
