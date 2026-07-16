import { ArgumentsHost, Catch, Logger, RpcExceptionFilter } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { Observable, throwError } from 'rxjs';

/** SQLSTATE: exactamente 5 caracteres alfanuméricos. WL001, 23505, 40P01... */
const ES_SQLSTATE = /^[A-Z0-9]{5}$/;

interface ErrorPg {
  code?: string;
  message?: string;
  detail?: string;
}

/**
 * Normaliza lo que un microservicio devuelve cuando algo falla.
 *
 * Hay tres clases de error y sólo la última es un fallo nuestro:
 *
 *   RpcException   regla de negocio ya decidida por el servicio; viaja con su
 *                  {status, message}.
 *
 *   error de pg    lleva un SQLSTATE (WL001, 23505...). Se propaga con su code
 *                  intacto para que el gateway lo traduzca a HTTP. Sin esta
 *                  rama, "fondos insuficientes" llegaba al cliente como un 500
 *                  y la cadena SQLSTATE -> HTTP quedaba muerta: la regla se
 *                  define en la base para no repetirla en TypeScript, pero el
 *                  código que la identifica se perdía por el camino.
 *
 *   cualquier otro un bug de verdad. Se registra con traza y sale como 500 sin
 *                  detalle: un stack trace en la respuesta es un mapa de la
 *                  arquitectura para quien ataque.
 */
@Catch()
export class RpcErrorFilter implements RpcExceptionFilter {
  private readonly logger = new Logger(RpcErrorFilter.name);

  catch(exception: unknown, _host: ArgumentsHost): Observable<never> {
    if (exception instanceof RpcException) {
      return throwError(() => exception.getError());
    }

    const err = exception as ErrorPg;
    if (err?.code && ES_SQLSTATE.test(err.code)) {
      // El mensaje de la función PL/pgSQL dice qué wallet y cuánto faltaba;
      // vale más que cualquier texto genérico que se pusiera aquí.
      return throwError(() => ({ code: err.code, message: err.message, detail: err.detail }));
    }

    this.logger.error('excepción no controlada en el handler', (exception as Error)?.stack);
    return throwError(() => ({ status: 500, message: 'Error interno del servicio' }));
  }
}
