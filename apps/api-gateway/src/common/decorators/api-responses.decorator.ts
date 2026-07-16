import { applyDecorators } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';

/**
 * Respuestas de error agrupadas por lo que significan.
 *
 * Se componen en vez de repetir @ApiResponse en cada endpoint: los mismos
 * errores aparecen en veinte sitios y copiarlos garantiza que alguno se quede
 * desactualizado. Cuando cambie el criterio, cambia aquí y en todos.
 */

/** Toda ruta protegida. Sin token o con uno inválido: 401. */
export const ApiAutenticado = () =>
  applyDecorators(
    ApiResponse({ status: 401, description: 'Falta el token de acceso o no es válido' }),
  );

/** Rutas de analista. El token es válido, el rol no alcanza: 403, no 401. */
export const ApiSoloAnalista = () =>
  applyDecorators(
    ApiResponse({ status: 401, description: 'Falta el token de acceso o no es válido' }),
    ApiResponse({
      status: 403,
      description: 'El token es válido pero el rol no alcanza. Requiere analyst o admin.',
    }),
  );

/**
 * Operaciones que mueven dinero.
 *
 * El 422 es el que más cuesta acertar: "fondos insuficientes" no es un 400
 * —la petición se entiende perfectamente— ni un 500 —el sistema está
 * funcionando—. Es semánticamente imposible de procesar, que es exactamente lo
 * que dice 422.
 */
export const ApiOperacionConDinero = () =>
  applyDecorators(
    ApiResponse({ status: 401, description: 'Falta el token de acceso o no es válido' }),
    ApiResponse({
      status: 400,
      description: 'Datos inválidos, o falta la cabecera Idempotency-Key (es obligatoria)',
    }),
    ApiResponse({ status: 404, description: 'La wallet no existe o no es tuya' }),
    ApiResponse({
      status: 422,
      description:
        'Fondos insuficientes. El mensaje viene de la función PL/pgSQL e incluye ' +
        'el saldo real y el monto requerido.',
    }),
    ApiResponse({ status: 429, description: 'Demasiadas peticiones' }),
  );

/** Rutas con un :id UUID en el path. */
export const ApiRecursoPorId = () =>
  applyDecorators(
    ApiResponse({ status: 400, description: 'El id no es un UUID válido' }),
    ApiResponse({ status: 401, description: 'Falta el token de acceso o no es válido' }),
    ApiResponse({
      status: 404,
      description:
        'No existe, o no es tuyo. Se responde igual en ambos casos: un 403 confirmaría ' +
        'que el recurso existe y es de otra persona.',
    }),
  );
