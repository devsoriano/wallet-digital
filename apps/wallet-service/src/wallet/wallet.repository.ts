import { Injectable } from '@nestjs/common';
import { PgService } from '@app/database';
import { PublicTransaction, PublicWallet, TxType, WalletStatus } from '@app/contracts';

export interface WalletRow {
  id: number;
  public_id: string;
  user_id: string;
  currency: string;
  balance: string;
  status: WalletStatus;
  created_at: Date;
}

export interface TxRow {
  id: string;
  public_id: string;
  wallet_id: number;
  type: TxType;
  amount: string;
  balance_after: string;
  status: 'pending' | 'completed' | 'failed' | 'reversed';
  created_at: Date;
}

export const toPublicWallet = (row: WalletRow): PublicWallet => ({
  id: row.public_id,
  userId: row.user_id,
  currency: row.currency,
  balance: row.balance,
  status: row.status,
  createdAt: row.created_at,
});

export const toPublicTx = (row: TxRow, walletPublicId: string): PublicTransaction => ({
  id: row.public_id,
  walletId: walletPublicId,
  type: row.type,
  amount: row.amount,
  balanceAfter: row.balance_after,
  status: row.status,
  createdAt: row.created_at,
});

@Injectable()
export class WalletRepository {
  constructor(private readonly db: PgService) {}

  create(userId: string, currency: string): Promise<WalletRow | null> {
    return this.db.queryOne<WalletRow>(
      `INSERT INTO wallet.wallets (user_id, currency) VALUES ($1, $2) RETURNING *`,
      [userId, currency],
    );
  }

  findByUser(userId: string): Promise<WalletRow[]> {
    return this.db.query<WalletRow>(
      `SELECT * FROM wallet.wallets WHERE user_id = $1 ORDER BY created_at`,
      [userId],
    );
  }

  /**
   * Busca por public_id y comprueba la propiedad en la misma consulta.
   *
   * El userId va en el WHERE a propósito, en vez de traer la wallet y comparar
   * después: así una wallet ajena y una inexistente devuelven lo mismo (null),
   * y la API responde 404 en ambos casos. Un 403 confirmaría que la wallet
   * existe y es de otro, que es justo lo que no hay que contarle a nadie.
   */
  findByPublicId(publicId: string, userId?: string): Promise<WalletRow | null> {
    return userId
      ? this.db.queryOne<WalletRow>(
          `SELECT * FROM wallet.wallets WHERE public_id = $1 AND user_id = $2`,
          [publicId, userId],
        )
      : this.db.queryOne<WalletRow>(`SELECT * FROM wallet.wallets WHERE public_id = $1`, [publicId]);
  }

  /**
   * Devuelve la transacción de una llave de idempotencia ya usada, o null.
   *
   * Es la primera comprobación de cualquier operación con dinero: si la llave
   * ya existe, la operación ocurrió y hay que devolver aquel resultado en vez
   * de mover dinero otra vez.
   */
  findByIdempotencyKey(key: string): Promise<TxRow | null> {
    return this.db.queryOne<TxRow>(`SELECT * FROM wallet.transactions WHERE idempotency_key = $1`, [
      key,
    ]);
  }

  /**
   * Llama a la función PL/pgSQL y marca la transacción resultante con la llave.
   *
   * Las dos cosas van en UNA transacción de base de datos: si se hicieran por
   * separado y el proceso muriera en medio, el dinero se habría movido sin
   * llave, y el reintento del cliente lo movería otra vez. El punto entero de
   * la idempotencia se perdería justo en el caso que viene a resolver.
   *
   * La función ya deja los movimientos; aquí sólo se sella el último del origen
   * (o del destino, en un depósito) con la llave.
   */
  async procesarConIdempotencia(params: {
    origen: number | null;
    destino: number | null;
    monto: string;
    tipo: 'transfer' | 'deposit' | 'withdrawal';
    idempotencyKey: string;
    metadata?: Record<string, unknown>;
  }): Promise<TxRow> {
    return this.db.transaction(async (client) => {
      await client.query('SELECT wallet.procesar_transaccion($1, $2, $3, $4)', [
        params.origen,
        params.destino,
        params.monto,
        params.tipo,
      ]);

      // El movimiento a sellar es el de la wallet que "inicia" la operación:
      // la origen si la hay (retiro/transferencia), la destino si es depósito.
      const walletDeReferencia = params.origen ?? params.destino;

      const { rows } = await client.query<TxRow>(
        `UPDATE wallet.transactions
            SET idempotency_key = $1, metadata = $2
          WHERE id = (
            SELECT id FROM wallet.transactions
             WHERE wallet_id = $3 AND idempotency_key IS NULL
             ORDER BY id DESC LIMIT 1
          )
          RETURNING *`,
        [params.idempotencyKey, JSON.stringify(params.metadata ?? {}), walletDeReferencia],
      );

      return rows[0];
    });
  }

  async contarTransacciones(walletId: number): Promise<number> {
    const row = await this.db.queryOne<{ n: string }>(
      `SELECT COUNT(*) AS n FROM wallet.transactions WHERE wallet_id = $1`,
      [walletId],
    );
    return Number(row?.n ?? 0);
  }

  /** Historial paginado. Usa idx_tx_wallet_fecha (wallet_id, created_at DESC). */
  listarTransacciones(walletId: number, limit: number, offset: number): Promise<TxRow[]> {
    return this.db.query<TxRow>(
      `SELECT * FROM wallet.transactions
        WHERE wallet_id = $1
        ORDER BY created_at DESC, id DESC
        LIMIT $2 OFFSET $3`,
      [walletId, limit, offset],
    );
  }
}
