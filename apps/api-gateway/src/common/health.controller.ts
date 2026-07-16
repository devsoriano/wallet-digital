import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Public } from './decorators/public.decorator';
import { SoloLimiteGlobal } from './decorators/throttle-global.decorator';

/**
 * El gateway no toca la base de datos: sólo enruta. Su health responde a
 * "¿acepta peticiones?", que para el balanceador es justo lo que importa.
 *
 * La salud de cada dominio la reporta su propio /health, que sí consulta
 * postgres. Consultarla desde aquí sería inventarse un acoplamiento: el gateway
 * pasaría a estar "enfermo" porque credit-service lo está, y dejaría de servir
 * las rutas de auth y wallet que funcionan perfectamente.
 */
@ApiTags('health')
@Controller('health')
export class GatewayHealthController {
  @Get()
  @Public()
  @SoloLimiteGlobal()
  @ApiOperation({ summary: 'Comprueba que el gateway acepta peticiones' })
  @ApiResponse({ status: 200, description: 'El gateway responde' })
  check(): { status: string; uptime: number } {
    return { status: 'ok', uptime: Math.round(process.uptime()) };
  }
}
