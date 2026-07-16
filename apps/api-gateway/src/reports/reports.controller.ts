import { Controller, Get, Inject } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { firstValueFrom } from 'rxjs';
import { CREDIT_PATTERNS, CREDIT_SERVICE } from '@app/contracts';
import { Roles } from '../common/decorators/roles.decorator';
import { SoloLimiteGlobal } from '../common/decorators/throttle-global.decorator';
import { ApiSoloAnalista } from '../common/decorators/api-responses.decorator';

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
  @ApiSoloAnalista()
  @ApiOperation({
    summary: 'Ejercicio 2.1 — balance por usuario con todas sus wallets',
    description: 'Los usuarios sin wallets salen con 0, no desaparecen del reporte.',
  })
  @ApiResponse({ status: 200, description: 'Una fila por usuario' })
  balances() {
    return firstValueFrom(this.credit.send(CREDIT_PATTERNS.REPORT, { name: 'balance-por-usuario' }));
  }

  @Get('transacciones-mensuales')
  @ApiSoloAnalista()
  @ApiOperation({
    summary: 'Ejercicio 2.2 — volumen mensual por tipo y crecimiento contra el mes anterior',
    description:
      'El crecimiento sale de LAG() particionado por tipo. El mes más antiguo de cada ' +
      'tipo devuelve null: no hay contra qué compararlo.',
  })
  @ApiResponse({ status: 200, description: 'Una fila por mes y tipo' })
  mensuales() {
    return firstValueFrom(this.credit.send(CREDIT_PATTERNS.REPORT, { name: 'transacciones-mensuales' }));
  }

  @Get('dashboard-creditos')
  @ApiSoloAnalista()
  @ApiOperation({
    summary: 'Ejercicio 2.3 — montos por estado y porcentaje de morosidad',
    description:
      'Cuenta como moroso tanto la cuota marcada overdue como la pending ya vencida: ' +
      'una cuota no se marca vencida sola, y mirar sólo el estado subreporta.',
  })
  @ApiResponse({ status: 200, description: 'Una fila por estado de crédito' })
  dashboard() {
    return firstValueFrom(this.credit.send(CREDIT_PATTERNS.REPORT, { name: 'dashboard-creditos' }));
  }

  @Get('comportamiento-crediticio')
  @ApiSoloAnalista()
  @ApiOperation({
    summary: 'Ejercicio 2.4 — ranking de usuarios por comportamiento de pago',
    description:
      'Ordena por puntualidad observada, no por score: el score es un dato de entrada, ' +
      'y ordenar por él sería reportar lo que ya sabíamos.',
  })
  @ApiResponse({ status: 200, description: 'Ranking de usuarios con crédito aprobado' })
  comportamiento() {
    return firstValueFrom(this.credit.send(CREDIT_PATTERNS.REPORT, { name: 'comportamiento-crediticio' }));
  }
}
