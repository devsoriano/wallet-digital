import { Injectable, Logger } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import {
  Paginated,
  PublicTransaction,
  PublicWallet,
  TransferDto,
  WithdrawDto,
  DepositDto,
} from '@app/contracts';
import { WalletRepository, toPublicTx, toPublicWallet } from './wallet.repository';

const PG_UNIQUE_VIOLATION = '23505';

@Injectable()
export class WalletService {
  private readonly logger = new Logger(WalletService.name);

  constructor(private readonly repo: WalletRepository) {}

  async create(userId: string, currency = 'USD'): Promise<PublicWallet> {
    try {
      const wallet = await this.repo.create(userId, currency);
      return toPublicWallet(wallet!);
    } catch (error: unknown) {
      // UNIQUE(user_id, currency): una wallet por moneda y usuario.
      if ((error as { code?: string }).code === PG_UNIQUE_VIOLATION) {
        throw new RpcException({ status: 409, message: `Ya tienes una wallet en ${currency}` });
      }
      throw error;
    }
  }

  async findMine(userId: string): Promise<PublicWallet[]> {
    return (await this.repo.findByUser(userId)).map(toPublicWallet);
  }

  async balance(publicId: string, userId: string): Promise<PublicWallet> {
    const wallet = await this.repo.findByPublicId(publicId, userId);
    if (!wallet) throw new RpcException({ status: 404, message: 'Wallet no encontrada' });
    return toPublicWallet(wallet);
  }

  async transactions(
    publicId: string,
    userId: string,
    page = 1,
    limit = 20,
  ): Promise<Paginated<PublicTransaction>> {
    const wallet = await this.repo.findByPublicId(publicId, userId);
    if (!wallet) throw new RpcException({ status: 404, message: 'Wallet no encontrada' });

    const total = await this.repo.contarTransacciones(wallet.id);
    const rows = await this.repo.listarTransacciones(wallet.id, limit, (page - 1) * limit);

    return {
      data: rows.map((r) => toPublicTx(r, wallet.public_id)),
      meta: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  async deposit(userId: string, dto: DepositDto, idempotencyKey: string): Promise<PublicTransaction> {
    const wallet = await this.exigirWalletActiva(dto.walletId, userId);

    const yaHecho = await this.repetida(idempotencyKey, wallet.public_id);
    if (yaHecho) return yaHecho;

    const tx = await this.repo.procesarConIdempotencia({
      origen: null,
      destino: wallet.id,
      monto: dto.amount,
      tipo: 'deposit',
      idempotencyKey,
      metadata: { description: dto.description },
    });

    return toPublicTx(tx, wallet.public_id);
  }

  async withdraw(
    userId: string,
    dto: WithdrawDto,
    idempotencyKey: string,
  ): Promise<PublicTransaction> {
    const wallet = await this.exigirWalletActiva(dto.walletId, userId);

    const yaHecho = await this.repetida(idempotencyKey, wallet.public_id);
    if (yaHecho) return yaHecho;

    // Los fondos no se comprueban aquí: lo hace la función PL/pgSQL con la fila
    // bloqueada. Mirar el saldo antes y decidir después sería una carrera —
    // entre el SELECT y el UPDATE cabe otra transferencia.
    const tx = await this.repo.procesarConIdempotencia({
      origen: wallet.id,
      destino: null,
      monto: dto.amount,
      tipo: 'withdrawal',
      idempotencyKey,
      metadata: { description: dto.description },
    });

    return toPublicTx(tx, wallet.public_id);
  }

  async transfer(
    userId: string,
    dto: TransferDto,
    idempotencyKey: string,
  ): Promise<PublicTransaction> {
    if (dto.fromWalletId === dto.toWalletId) {
      throw new RpcException({ status: 400, message: 'No puedes transferir a la misma wallet' });
    }

    const origen = await this.exigirWalletActiva(dto.fromWalletId, userId);

    // La wallet destino NO se filtra por userId: transferir a otra persona es el
    // caso normal. Basta con que exista y esté activa.
    const destino = await this.repo.findByPublicId(dto.toWalletId);
    if (!destino) {
      throw new RpcException({ status: 404, message: 'La wallet destino no existe' });
    }
    if (destino.status !== 'active') {
      throw new RpcException({ status: 409, message: 'La wallet destino no está activa' });
    }
    if (destino.currency !== origen.currency) {
      // Sin tasas de cambio, mover COP a una wallet USD sumaría números sin
      // significado. Mejor rechazarlo que inventarse una conversión.
      throw new RpcException({
        status: 409,
        message: `No se puede transferir entre monedas distintas (${origen.currency} -> ${destino.currency})`,
      });
    }

    const yaHecho = await this.repetida(idempotencyKey, origen.public_id);
    if (yaHecho) return yaHecho;

    const tx = await this.repo.procesarConIdempotencia({
      origen: origen.id,
      destino: destino.id,
      monto: dto.amount,
      tipo: 'transfer',
      idempotencyKey,
      metadata: { description: dto.description, toWallet: destino.public_id },
    });

    this.logger.log(`transferencia ${origen.public_id} -> ${destino.public_id}`);
    return toPublicTx(tx, origen.public_id);
  }

  private async exigirWalletActiva(publicId: string, userId: string) {
    const wallet = await this.repo.findByPublicId(publicId, userId);

    // Wallet ajena y wallet inexistente devuelven lo mismo: un 403 confirmaría
    // que existe y es de otro.
    if (!wallet) throw new RpcException({ status: 404, message: 'Wallet no encontrada' });

    if (wallet.status !== 'active') {
      throw new RpcException({ status: 409, message: `La wallet está ${wallet.status}` });
    }
    return wallet;
  }

  /**
   * Si la llave ya se usó, devuelve el resultado original en vez de repetir la
   * operación. Esto es lo que hace que un reintento —del cliente o del broker,
   * que entrega at-least-once— no cree dinero de la nada.
   */
  private async repetida(key: string, walletPublicId: string): Promise<PublicTransaction | null> {
    const previa = await this.repo.findByIdempotencyKey(key);
    if (!previa) return null;

    this.logger.log(`idempotencia: ${key} ya procesada, se devuelve la original`);
    return toPublicTx(previa, walletPublicId);
  }
}
