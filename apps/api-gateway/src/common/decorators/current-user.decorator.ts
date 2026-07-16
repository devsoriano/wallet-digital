import { ExecutionContext, createParamDecorator } from '@nestjs/common';
import { JwtPayload } from '@app/contracts';

/** Extrae el payload del JWT que el guard ya validó y colgó del request. */
export const CurrentUser = createParamDecorator(
  (data: keyof JwtPayload | undefined, ctx: ExecutionContext) => {
    const user = ctx.switchToHttp().getRequest<{ user: JwtPayload }>().user;
    return data ? user?.[data] : user;
  },
);
