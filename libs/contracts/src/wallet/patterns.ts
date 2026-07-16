export const WALLET_PATTERNS = {
  CREATE: 'wallet.create',
  FIND_MINE: 'wallet.find_mine',
  BALANCE: 'wallet.balance',
  TRANSACTIONS: 'wallet.transactions',
  DEPOSIT: 'wallet.deposit',
  WITHDRAW: 'wallet.withdraw',
  TRANSFER: 'wallet.transfer',
} as const;

export const WALLET_SERVICE = 'WALLET_SERVICE';
export const WALLET_QUEUE = 'wallet_queue';
