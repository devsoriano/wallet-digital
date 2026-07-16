import { Controller, Get, Inject } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { firstValueFrom } from 'rxjs';
import { CREDIT_PATTERNS, CREDIT_SERVICE } from '@app/contracts';
import { Roles } from '../common/decorators/roles.decorator';
import { SoloLimiteGlobal } from '../common/decorators/throttle-global.decorator';

/**
 * Los 4 reportes del ejercicio 2, expuestos por API.
 *
 * Todos exigen rol analyst o admin: cruzan datos de todos los usuarios. Un
 * usuario normal viendo el "balance por usuario" estaría viendo los saldos de
 * los demás.
 */
@ApiTags('reports')
@ApiBearerAuth()
@SoloLimiteGlobal()
@Roles('analyst', 'admin')
@Controller('reports')
export class ReportsController {
  constructor(@Inject(CREDIT_SERVICE) private readonly credit: ClientProxy) {}

  @Get('balance-por-usuario')
  @ApiOperation({ summary: 'Ejercicio 2.1 — balance por usuario con todas sus wallets' })
  @ApiResponse({ status: 403, description: 'Requiere rol analyst o admin' })
  balances() {
    return firstValueFrom(this.credit.send(CREDIT_PATTERNS.REPORT, { name: 'balance-por-usuario' }));
  }

  @Get('transacciones-mensuales')
  @ApiOperation({ summary: 'Ejercicio 2.2 — volumen mensual por tipo y crecimiento contra el mes anterior' })
  mensuales() {
    return firstValueFrom(this.credit.send(CREDIT_PATTERNS.REPORT, { name: 'transacciones-mensuales' }));
  }

  @Get('dashboard-creditos')
  @ApiOperation({ summary: 'Ejercicio 2.3 — montos por estado y porcentaje de morosidad' })
  dashboard() {
    return firstValueFrom(this.credit.send(CREDIT_PATTERNS.REPORT, { name: 'dashboard-creditos' }));
  }

  @Get('comportamiento-crediticio')
  @ApiOperation({ summary: 'Ejercicio 2.4 — ranking de usuarios por comportamiento de pago' })
  comportamiento() {
    return firstValueFrom(this.credit.send(CREDIT_PATTERNS.REPORT, { name: 'comportamiento-crediticio' }));
  }
}
