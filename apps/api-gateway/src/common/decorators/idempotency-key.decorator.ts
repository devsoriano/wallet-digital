import { BadRequestException, ExecutionContext, createParamDecorator } from '@nestjs/common';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Exige la cabecera Idempotency-Key en toda operación que mueva dinero.
 *
 * Es obligatoria, no opcional, y esa es la decisión: si fuera opcional nadie la
 * mandaría, y el día que el cliente reintente un depósito por un timeout de red
 * —sin saber si el primero llegó— se duplicaría el dinero. Obligarla mueve el
 * problema de "esperemos que el cliente se acuerde" a "el cliente no puede
 * olvidarse".
 *
 * Se exige UUID v4 y no cualquier string: una llave que el cliente reutilice sin
 * querer ("deposito-1") haría que la segunda operación legítima se responda con
 * el resultado de la primera. Un UUID v4 aleatorio no colisiona por accidente.
 */
export const IdempotencyKey = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
  const req = ctx.switchToHttp().getRequest<{ headers: Record<string, string | undefined> }>();
  const key = req.headers['idempotency-key'];

  if (!key) {
    throw new BadRequestException(
      'Falta la cabecera Idempotency-Key. Es obligatoria en las operaciones con dinero: ' +
        'permite reintentar sin duplicar el movimiento. Usa un UUID v4 nuevo por operación.',
    );
  }

  if (!UUID_V4.test(key)) {
    throw new BadRequestException('Idempotency-Key debe ser un UUID v4');
  }

  return key;
});
