import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { firstValueFrom } from 'rxjs';
import {
  ApplyCreditDto,
  ApproveCreditDto,
  CREDIT_PATTERNS,
  CREDIT_SERVICE,
  JwtPayload,
  PayInstallmentDto,
  PublicCredit,
  PublicInstallment,
  RejectCreditDto,
} from '@app/contracts';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { IdempotencyKey } from '../common/decorators/idempotency-key.decorator';
import { SoloLimiteGlobal } from '../common/decorators/throttle-global.decorator';
import {
  ApiAutenticado,
  ApiOperacionConDinero,
  ApiRecursoPorId,
  ApiSoloAnalista,
} from '../common/decorators/api-responses.decorator';

@ApiTags('credits')
@ApiBearerAuth()
@SoloLimiteGlobal()
@Controller('credits')
export class CreditsController {
  constructor(@Inject(CREDIT_SERVICE) private readonly credit: ClientProxy) {}

  @Post('applications')
  @ApiAutenticado()
  @ApiOperation({ summary: 'Solicita un crédito' })
  @ApiResponse({ status: 201, description: 'Solicitud creada, queda pendiente de revisión' })
  @ApiResponse({ status: 400, description: 'Monto o plazo inválidos (plazo entre 1 y 120 meses)' })
  apply(@CurrentUser('sub') userId: string, @Body() dto: ApplyCreditDto): Promise<PublicCredit> {
    return firstValueFrom(this.credit.send<PublicCredit>(CREDIT_PATTERNS.APPLY, { userId, dto }));
  }

  @Get('applications')
  @ApiAutenticado()
  @ApiOperation({ summary: 'Lista mis solicitudes' })
  @ApiResponse({ status: 200, description: 'Las solicitudes del usuario' })
  findMine(@CurrentUser('sub') userId: string): Promise<PublicCredit[]> {
    return firstValueFrom(this.credit.send<PublicCredit[]>(CREDIT_PATTERNS.FIND_MINE, { userId }));
  }

  @Get('applications/pending')
  @Roles('analyst', 'admin')
  @ApiSoloAnalista()
  @ApiOperation({
    summary: 'Cola de solicitudes por revisar',
    description: 'Incluye las que quedaron en approved_pending_disbursement esperando reintento.',
  })
  @ApiResponse({ status: 200, description: 'Solicitudes pendientes' })
  findPending(): Promise<PublicCredit[]> {
    return firstValueFrom(this.credit.send<PublicCredit[]>(CREDIT_PATTERNS.FIND_PENDING, {}));
  }

  @Get('applications/:id')
  @ApiRecursoPorId()
  @ApiOperation({
    summary: 'Detalle de una solicitud',
    description: 'Un analista ve cualquier solicitud; un usuario, sólo las suyas.',
  })
  @ApiResponse({ status: 200, description: 'La solicitud' })
  findOne(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) creditId: string,
  ): Promise<PublicCredit> {
    // Un analista ve cualquier crédito; un usuario, sólo los suyos. Se resuelve
    // pasando o no el userId, que el repositorio mete en el WHERE.
    const userId = user.role === 'user' ? user.sub : undefined;
    return firstValueFrom(this.credit.send<PublicCredit>(CREDIT_PATTERNS.FIND_ONE, { creditId, userId }));
  }

  @Patch('applications/:id/approve')
  @Roles('analyst', 'admin')
  @ApiOperation({
    summary: 'Aprueba un crédito, genera su plan de cuotas y desembolsa a la wallet',
    description:
      'Aprobar y generar el plan van en una transacción. El desembolso cruza a ' +
      'wallet-service, así que es una saga: si falla, el crédito queda en ' +
      'approved_pending_disbursement y se reintenta — la aprobación no se revierte.',
  })
  @ApiSoloAnalista()
  @ApiResponse({
    status: 200,
    description:
      'Aprobado. El estado será "disbursed" si el dinero llegó a la wallet, o ' +
      '"approved_pending_disbursement" si el desembolso falló y quedó para reintento.',
  })
  @ApiResponse({ status: 400, description: 'Tasa inválida, o monto aprobado mayor al solicitado' })
  @ApiResponse({ status: 404, description: 'El crédito no existe' })
  @ApiResponse({ status: 409, description: 'El crédito ya no está pendiente de revisión' })
  approve(
    @CurrentUser('sub') approvedBy: string,
    @Param('id', ParseUUIDPipe) creditId: string,
    @Body() dto: ApproveCreditDto,
  ): Promise<PublicCredit> {
    return firstValueFrom(
      this.credit.send<PublicCredit>(CREDIT_PATTERNS.APPROVE, { creditId, dto, approvedBy }),
    );
  }

  @Patch('applications/:id/retry-disbursement')
  @Roles('analyst', 'admin')
  @ApiSoloAnalista()
  @ApiOperation({
    summary: 'Reintenta el desembolso de un crédito que quedó a medias',
    description:
      'Cierra la saga. Cuando el desembolso falla —el usuario no tenía wallet, ' +
      'wallet-service no respondió—, el crédito queda en ' +
      'approved_pending_disbursement en vez de revertir la aprobación. Esta ruta ' +
      'lo empuja de nuevo.\n\n' +
      'Es seguro llamarla las veces que haga falta: la llave de idempotencia del ' +
      'desembolso es el id del crédito, así que si un intento anterior llegó a ' +
      'mover el dinero, este devuelve aquella transacción en vez de desembolsar ' +
      'otra vez.',
  })
  @ApiResponse({ status: 200, description: 'Desembolsado, o de nuevo pendiente si volvió a fallar' })
  @ApiResponse({ status: 404, description: 'El crédito no existe' })
  @ApiResponse({
    status: 409,
    description: 'El crédito no está pendiente de desembolso',
  })
  retryDisbursement(@Param('id', ParseUUIDPipe) creditId: string): Promise<PublicCredit> {
    return firstValueFrom(
      this.credit.send<PublicCredit>(CREDIT_PATTERNS.RETRY_DISBURSEMENT, { creditId }),
    );
  }

  @Patch('applications/:id/reject')
  @Roles('analyst', 'admin')
  @ApiSoloAnalista()
  @ApiOperation({ summary: 'Rechaza un crédito, guardando el motivo' })
  @ApiResponse({ status: 200, description: 'Rechazado' })
  @ApiResponse({ status: 400, description: 'Falta el motivo' })
  @ApiResponse({ status: 404, description: 'El crédito no existe' })
  @ApiResponse({ status: 409, description: 'El crédito ya no está pendiente de revisión' })
  reject(
    @CurrentUser('sub') rejectedBy: string,
    @Param('id', ParseUUIDPipe) creditId: string,
    @Body() dto: RejectCreditDto,
  ): Promise<PublicCredit> {
    return firstValueFrom(
      this.credit.send<PublicCredit>(CREDIT_PATTERNS.REJECT, { creditId, reason: dto.reason, rejectedBy }),
    );
  }

  @Get(':id/installments')
  @ApiRecursoPorId()
  @ApiOperation({
    summary: 'Plan de pagos del crédito',
    description:
      'Sistema francés (cuota fija). La última cuota absorbe el residuo de redondeo, ' +
      'para que la suma del capital sea el principal exacto.',
  })
  @ApiResponse({ status: 200, description: 'Las cuotas, en orden' })
  installments(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) creditId: string,
  ): Promise<PublicInstallment[]> {
    const userId = user.role === 'user' ? user.sub : undefined;
    return firstValueFrom(
      this.credit.send<PublicInstallment[]>(CREDIT_PATTERNS.INSTALLMENTS, { creditId, userId }),
    );
  }

  @Post(':id/payments')
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'UUID v4 único por pago. Un reintento no cobra la cuota dos veces.',
  })
  @ApiOperation({
    summary: 'Paga una cuota desde una wallet propia',
    description: 'Cobra primero y marca la cuota después: al revés, un cobro fallido dejaría una cuota saldada que nadie pagó.',
  })
  @ApiOperacionConDinero()
  @ApiResponse({ status: 201, description: 'Cuota pagada' })
  @ApiResponse({
    status: 409,
    description: 'El crédito no admite pagos en su estado actual, o la cuota ya está pagada',
  })
  pay(
    @CurrentUser('sub') userId: string,
    @Param('id', ParseUUIDPipe) creditId: string,
    @Body() dto: PayInstallmentDto,
    @IdempotencyKey() idempotencyKey: string,
  ): Promise<PublicInstallment> {
    return firstValueFrom(
      this.credit.send<PublicInstallment>(CREDIT_PATTERNS.PAY, {
        userId,
        creditId,
        walletId: dto.walletId,
        idempotencyKey,
        installmentNumber: dto.installmentNumber,
      }),
    );
  }
}
