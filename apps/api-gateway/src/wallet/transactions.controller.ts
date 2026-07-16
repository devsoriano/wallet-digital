import { Body, Controller, HttpCode, HttpStatus, Inject, Post } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { firstValueFrom } from 'rxjs';
import {
  DepositDto,
  PublicTransaction,
  TransferDto,
  WALLET_PATTERNS,
  WALLET_SERVICE,
  WithdrawDto,
} from '@app/contracts';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { SoloLimiteGlobal } from '../common/decorators/throttle-global.decorator';
import { IdempotencyKey } from '../common/decorators/idempotency-key.decorator';

const CABECERA_IDEMPOTENCIA = {
  name: 'Idempotency-Key',
  required: true,
  description:
    'UUID v4 único por operación. Repetir la misma llave devuelve el resultado original ' +
    'en vez de mover el dinero otra vez, así un reintento por timeout no duplica nada.',
  example: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
};

@ApiTags('transactions')
@ApiBearerAuth()
@SoloLimiteGlobal()
@Controller('transactions')
export class TransactionsController {
  constructor(@Inject(WALLET_SERVICE) private readonly wallet: ClientProxy) {}

  @Post('deposit')
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader(CABECERA_IDEMPOTENCIA)
  @ApiOperation({ summary: 'Deposita en una wallet propia' })
  @ApiResponse({ status: 201, description: 'Depósito realizado' })
  @ApiResponse({ status: 400, description: 'Datos inválidos o falta Idempotency-Key' })
  deposit(
    @CurrentUser('sub') userId: string,
    @Body() dto: DepositDto,
    @IdempotencyKey() key: string,
  ): Promise<PublicTransaction> {
    return firstValueFrom(
      this.wallet.send<PublicTransaction>(WALLET_PATTERNS.DEPOSIT, { userId, dto, idempotencyKey: key }),
    );
  }

  @Post('withdraw')
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader(CABECERA_IDEMPOTENCIA)
  @ApiOperation({ summary: 'Retira de una wallet propia' })
  @ApiResponse({ status: 422, description: 'Fondos insuficientes' })
  withdraw(
    @CurrentUser('sub') userId: string,
    @Body() dto: WithdrawDto,
    @IdempotencyKey() key: string,
  ): Promise<PublicTransaction> {
    return firstValueFrom(
      this.wallet.send<PublicTransaction>(WALLET_PATTERNS.WITHDRAW, { userId, dto, idempotencyKey: key }),
    );
  }

  @Post('transfer')
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader(CABECERA_IDEMPOTENCIA)
  @ApiOperation({ summary: 'Transfiere entre wallets' })
  @ApiResponse({ status: 422, description: 'Fondos insuficientes' })
  @ApiResponse({ status: 404, description: 'La wallet origen o destino no existe' })
  transfer(
    @CurrentUser('sub') userId: string,
    @Body() dto: TransferDto,
    @IdempotencyKey() key: string,
  ): Promise<PublicTransaction> {
    return firstValueFrom(
      this.wallet.send<PublicTransaction>(WALLET_PATTERNS.TRANSFER, { userId, dto, idempotencyKey: key }),
    );
  }
}
