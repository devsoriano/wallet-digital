import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Response } from 'express';

/**
 * Traduce los errores que vuelven de los microservicios a respuestas HTTP.
 *
 * Los SQLSTATE propios de las funciones PL/pgSQL llegan hasta aquí intactos, y
 * este mapa es el único sitio donde se convierten. La regla de negocio se
 * define una vez, en la base, y no se re-implementa en TypeScript.
 */
const SQLSTATE_A_HTTP: Record<string, { status: number; message: string }> = {
  // Fondos insuficientes: la petición se entiende perfectamente, pero no
  // procede. Eso es 422, no 400. La distinción separa sintaxis de semántica.
  WL001: { status: HttpStatus.UNPROCESSABLE_ENTITY, message: 'Fondos insuficientes' },
  WL002: { status: HttpStatus.BAD_REQUEST, message: 'El monto debe ser positivo' },
  WL003: { status: HttpStatus.NOT_FOUND, message: 'La wallet no existe' },
  CR001: { status: HttpStatus.CONFLICT, message: 'El crédito no está en un estado válido para esta operación' },
  CR002: { status: HttpStatus.CONFLICT, message: 'El crédito ya tiene plan de pagos' },
  CR003: { status: HttpStatus.NOT_FOUND, message: 'El crédito no existe' },

  // Errores nativos de postgres que sí tienen una traducción honesta.
  '23505': { status: HttpStatus.CONFLICT, message: 'El recurso ya existe' },
  '23503': { status: HttpStatus.BAD_REQUEST, message: 'Referencia inválida' },
  '23514': { status: HttpStatus.BAD_REQUEST, message: 'La operación viola una restricción de datos' },
  '42501': { status: HttpStatus.FORBIDDEN, message: 'Operación no permitida' },
  '40P01': { status: HttpStatus.CONFLICT, message: 'Conflicto de concurrencia, reintente' },
  '57014': { status: HttpStatus.REQUEST_TIMEOUT, message: 'La operación tardó demasiado' },
};

interface ErrorRpc {
  status?: number;
  message?: string;
  code?: string;
}

@Catch()
export class RpcToHttpFilter implements ExceptionFilter {
  private readonly logger = new Logger(RpcToHttpFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const req = host.switchToHttp().getRequest<{ url: string; method: string }>();

    const { status, message } = this.resolver(exception);

    if (status >= 500) {
      // Sólo los 5xx se loggean con traza: un 422 por fondos insuficientes es
      // el sistema funcionando, no un incidente.
      this.logger.error(`${req.method} ${req.url} -> ${status}`, (exception as Error)?.stack);
    }

    res.status(status).json({
      success: false,
      error: message,
      statusCode: status,
      path: req.url,
      timestamp: new Date().toISOString(),
    });
  }

  private resolver(exception: unknown): { status: number; message: string } {
    if (exception instanceof HttpException) {
      const respuesta = exception.getResponse();
      const message =
        typeof respuesta === 'string'
          ? respuesta
          : ((respuesta as { message?: string | string[] }).message ?? exception.message);
      return {
        status: exception.getStatus(),
        message: Array.isArray(message) ? message.join('; ') : message,
      };
    }

    const err = exception as ErrorRpc;

    // SQLSTATE que subió desde una función PL/pgSQL.
    if (err?.code && SQLSTATE_A_HTTP[err.code]) {
      const mapeado = SQLSTATE_A_HTTP[err.code];
      // Se prefiere el mensaje de la función: dice qué wallet y cuánto faltaba.
      return { status: mapeado.status, message: err.message ?? mapeado.message };
    }

    // SQLSTATE sin mapear: no es una regla de negocio, es un bug nuestro —un
    // tipo que no cuadra, una columna que falta—. Sale como 500, que es lo
    // honesto, pero se registra: sin esta línea el bug pasa mudo y sólo se ve
    // como un 500 sin explicación en el cliente.
    if (err?.code && /^[A-Z0-9]{5}$/.test(err.code)) {
      this.logger.error(`SQLSTATE ${err.code} sin mapear: ${err.message}`);
      return { status: HttpStatus.INTERNAL_SERVER_ERROR, message: 'Error interno del servidor' };
    }

    // Error lanzado con RpcException({status, message}) desde un servicio.
    if (typeof err?.status === 'number' && err?.message) {
      return { status: err.status, message: err.message };
    }

    // Todo lo demás es un fallo nuestro y no se detalla al cliente: un stack
    // trace en la respuesta es una guía de la arquitectura para quien ataque.
    return { status: HttpStatus.INTERNAL_SERVER_ERROR, message: 'Error interno del servidor' };
  }
}
