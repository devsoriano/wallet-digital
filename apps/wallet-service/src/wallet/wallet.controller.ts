import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { RpcErrorFilter } from '@app/common';
import { DepositDto, TransferDto, WALLET_PATTERNS, WithdrawDto } from '@app/contracts';
import { WalletService } from './wallet.service';

@Controller()
@UseFilters(new RpcErrorFilter())
export class WalletController {
  constructor(private readonly wallet: WalletService) {}

  @MessagePattern(WALLET_PATTERNS.CREATE)
  create(@Payload() p: { userId: string; currency?: string }) {
    return this.wallet.create(p.userId, p.currency);
  }

  @MessagePattern(WALLET_PATTERNS.FIND_MINE)
  findMine(@Payload() p: { userId: string }) {
    return this.wallet.findMine(p.userId);
  }

  @MessagePattern(WALLET_PATTERNS.BALANCE)
  balance(@Payload() p: { walletId: string; userId: string }) {
    return this.wallet.balance(p.walletId, p.userId);
  }

  @MessagePattern(WALLET_PATTERNS.TRANSACTIONS)
  transactions(@Payload() p: { walletId: string; userId: string; page?: number; limit?: number }) {
    return this.wallet.transactions(p.walletId, p.userId, p.page, p.limit);
  }

  @MessagePattern(WALLET_PATTERNS.DEPOSIT)
  deposit(@Payload() p: { userId: string; dto: DepositDto; idempotencyKey: string }) {
    return this.wallet.deposit(p.userId, p.dto, p.idempotencyKey);
  }

  @MessagePattern(WALLET_PATTERNS.WITHDRAW)
  withdraw(@Payload() p: { userId: string; dto: WithdrawDto; idempotencyKey: string }) {
    return this.wallet.withdraw(p.userId, p.dto, p.idempotencyKey);
  }

  @MessagePattern(WALLET_PATTERNS.TRANSFER)
  transfer(@Payload() p: { userId: string; dto: TransferDto; idempotencyKey: string }) {
    return this.wallet.transfer(p.userId, p.dto, p.idempotencyKey);
  }
}
