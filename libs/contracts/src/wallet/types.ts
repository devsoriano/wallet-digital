export type WalletStatus = 'active' | 'frozen' | 'closed';
export type TxType = 'deposit' | 'withdrawal' | 'transfer_in' | 'transfer_out';
export type TxStatus = 'pending' | 'completed' | 'failed' | 'reversed';

/**
 * La wallet tal como sale por la API. `id` es el public_id UUID: el entero
 * interno no se expone nunca, o pedir /wallets/1, /wallets/2... dejaría leer
 * saldos ajenos.
 */
export interface PublicWallet {
  id: string;
  userId: string;
  currency: string;
  balance: string;
  status: WalletStatus;
  createdAt: Date;
}

export interface PublicTransaction {
  id: string;
  walletId: string;
  type: TxType;
  amount: string;
  balanceAfter: string;
  status: TxStatus;
  createdAt: Date;
}

export interface Paginated<T> {
  data: T[];
  meta: { total: number; page: number; limit: number; totalPages: number };
}
