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
import { ApiOperacionConDinero } from '../common/decorators/api-responses.decorator';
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
  @ApiOperacionConDinero()
  @ApiOperation({
    summary: 'Deposita en una wallet propia',
    description:
      'El monto va como string ("150.50"), no como número: JSON.parse convierte los ' +
      'números a double y un double no representa 0.1 exactamente. Repetir la misma ' +
      'Idempotency-Key devuelve el depósito original en vez de duplicarlo.',
  })
  @ApiResponse({ status: 201, description: 'Depósito realizado, o el original si la llave se repite' })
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
  @ApiOperacionConDinero()
  @ApiOperation({ summary: 'Retira de una wallet propia' })
  @ApiResponse({ status: 201, description: 'Retiro realizado' })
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
  @ApiOperacionConDinero()
  @ApiOperation({
    summary: 'Transfiere entre wallets',
    description:
      'La wallet origen debe ser tuya; la destino puede ser de cualquiera. Ambas ' +
      'deben ser de la misma moneda: sin tasas de cambio, convertir sería inventar ' +
      'un número.',
  })
  @ApiResponse({ status: 201, description: 'Transferencia realizada' })
  @ApiResponse({
    status: 409,
    description: 'La wallet destino no está activa, o las monedas no coinciden',
  })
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
