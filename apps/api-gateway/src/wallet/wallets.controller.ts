import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  Inject,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { firstValueFrom } from 'rxjs';
import {
  CreateWalletDto,
  Paginated,
  PublicTransaction,
  PublicWallet,
  WALLET_PATTERNS,
  WALLET_SERVICE,
} from '@app/contracts';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { SoloLimiteGlobal } from '../common/decorators/throttle-global.decorator';
import {
  ApiAutenticado,
  ApiRecursoPorId,
} from '../common/decorators/api-responses.decorator';

@ApiTags('wallets')
@ApiBearerAuth()
@SoloLimiteGlobal()
@Controller('wallets')
export class WalletsController {
  constructor(@Inject(WALLET_SERVICE) private readonly wallet: ClientProxy) {}

  @Post()
  @ApiAutenticado()
  @ApiOperation({
    summary: 'Crea una wallet para el usuario autenticado',
    description: 'El id que devuelve es un UUID público: el entero interno no sale nunca por la API.',
  })
  @ApiResponse({ status: 201, description: 'Wallet creada, con saldo 0' })
  @ApiResponse({ status: 400, description: 'Moneda no soportada' })
  @ApiResponse({ status: 409, description: 'Ya tienes una wallet en esa moneda' })
  create(@CurrentUser('sub') userId: string, @Body() dto: CreateWalletDto): Promise<PublicWallet> {
    return firstValueFrom(
      this.wallet.send<PublicWallet>(WALLET_PATTERNS.CREATE, { userId, currency: dto.currency }),
    );
  }

  @Get()
  @ApiAutenticado()
  @ApiOperation({ summary: 'Lista las wallets del usuario autenticado' })
  @ApiResponse({ status: 200, description: 'Las wallets del usuario' })
  findMine(@CurrentUser('sub') userId: string): Promise<PublicWallet[]> {
    return firstValueFrom(this.wallet.send<PublicWallet[]>(WALLET_PATTERNS.FIND_MINE, { userId }));
  }

  @Get(':id/balance')
  @ApiRecursoPorId()
  @ApiOperation({ summary: 'Consulta el saldo de una wallet propia' })
  @ApiResponse({ status: 200, description: 'La wallet con su saldo actual' })
  balance(
    @CurrentUser('sub') userId: string,
    // Sin ParseUUIDPipe, un id cualquiera llega a postgres como
    // WHERE public_id = 'loquesea', revienta con 22P02 y el cliente ve un 500
    // por lo que en realidad es una petición mal formada.
    @Param('id', ParseUUIDPipe) walletId: string,
  ): Promise<PublicWallet> {
    return firstValueFrom(
      this.wallet.send<PublicWallet>(WALLET_PATTERNS.BALANCE, { walletId, userId }),
    );
  }

  @Get(':id/transactions')
  @ApiRecursoPorId()
  @ApiOperation({
    summary: 'Historial de movimientos, del más reciente al más antiguo',
    description: 'El limit se acota a 100 aunque se pida más.',
  })
  @ApiResponse({ status: 200, description: 'Página de movimientos con su metadata' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  transactions(
    @CurrentUser('sub') userId: string,
    @Param('id', ParseUUIDPipe) walletId: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    // El límite se acota arriba: sin tope, un ?limit=1000000 obliga a postgres a
    // materializar la tabla entera y basta una petición para tumbar el servicio.
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ): Promise<Paginated<PublicTransaction>> {
    return firstValueFrom(
      this.wallet.send<Paginated<PublicTransaction>>(WALLET_PATTERNS.TRANSACTIONS, {
        walletId,
        userId,
        page: Math.max(1, page),
        limit: Math.min(Math.max(1, limit), 100),
      }),
    );
  }
}
