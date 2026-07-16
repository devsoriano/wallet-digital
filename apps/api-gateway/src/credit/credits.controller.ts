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

@ApiTags('credits')
@ApiBearerAuth()
@SoloLimiteGlobal()
@Controller('credits')
export class CreditsController {
  constructor(@Inject(CREDIT_SERVICE) private readonly credit: ClientProxy) {}

  @Post('applications')
  @ApiOperation({ summary: 'Solicita un crédito' })
  @ApiResponse({ status: 201, description: 'Solicitud creada, queda pendiente de revisión' })
  apply(@CurrentUser('sub') userId: string, @Body() dto: ApplyCreditDto): Promise<PublicCredit> {
    return firstValueFrom(this.credit.send<PublicCredit>(CREDIT_PATTERNS.APPLY, { userId, dto }));
  }

  @Get('applications')
  @ApiOperation({ summary: 'Lista mis solicitudes' })
  findMine(@CurrentUser('sub') userId: string): Promise<PublicCredit[]> {
    return firstValueFrom(this.credit.send<PublicCredit[]>(CREDIT_PATTERNS.FIND_MINE, { userId }));
  }

  @Get('applications/pending')
  @Roles('analyst', 'admin')
  @ApiOperation({ summary: 'Cola de solicitudes por revisar' })
  @ApiResponse({ status: 403, description: 'Requiere rol analyst o admin' })
  findPending(): Promise<PublicCredit[]> {
    return firstValueFrom(this.credit.send<PublicCredit[]>(CREDIT_PATTERNS.FIND_PENDING, {}));
  }

  @Get('applications/:id')
  @ApiOperation({ summary: 'Detalle de una solicitud' })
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
  @ApiResponse({ status: 200, description: 'Aprobado y desembolsado' })
  @ApiResponse({ status: 403, description: 'Requiere rol analyst o admin' })
  @ApiResponse({ status: 409, description: 'El crédito no está pendiente' })
  approve(
    @CurrentUser('sub') approvedBy: string,
    @Param('id', ParseUUIDPipe) creditId: string,
    @Body() dto: ApproveCreditDto,
  ): Promise<PublicCredit> {
    return firstValueFrom(
      this.credit.send<PublicCredit>(CREDIT_PATTERNS.APPROVE, { creditId, dto, approvedBy }),
    );
  }

  @Patch('applications/:id/reject')
  @Roles('analyst', 'admin')
  @ApiOperation({ summary: 'Rechaza un crédito' })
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
  @ApiOperation({ summary: 'Plan de pagos del crédito' })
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
  @ApiResponse({ status: 422, description: 'Fondos insuficientes en la wallet' })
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
