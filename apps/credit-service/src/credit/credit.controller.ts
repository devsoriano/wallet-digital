import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { RpcErrorFilter } from '@app/common';
import { ApplyCreditDto, ApproveCreditDto, CREDIT_PATTERNS, ReportName } from '@app/contracts';
import { CreditService } from './credit.service';
import { ReportsService } from './reports.service';

@Controller()
@UseFilters(new RpcErrorFilter())
export class CreditController {
  constructor(
    private readonly credit: CreditService,
    private readonly reports: ReportsService,
  ) {}

  @MessagePattern(CREDIT_PATTERNS.APPLY)
  apply(@Payload() p: { userId: string; dto: ApplyCreditDto }) {
    return this.credit.apply(p.userId, p.dto);
  }

  @MessagePattern(CREDIT_PATTERNS.FIND_MINE)
  findMine(@Payload() p: { userId: string }) {
    return this.credit.findMine(p.userId);
  }

  @MessagePattern(CREDIT_PATTERNS.FIND_PENDING)
  findPending() {
    return this.credit.findPending();
  }

  @MessagePattern(CREDIT_PATTERNS.FIND_ONE)
  findOne(@Payload() p: { creditId: string; userId?: string }) {
    return this.credit.findOne(p.creditId, p.userId);
  }

  @MessagePattern(CREDIT_PATTERNS.APPROVE)
  approve(@Payload() p: { creditId: string; dto: ApproveCreditDto; approvedBy: string }) {
    return this.credit.approve(p.creditId, p.dto, p.approvedBy);
  }

  @MessagePattern(CREDIT_PATTERNS.RETRY_DISBURSEMENT)
  retryDisbursement(@Payload() p: { creditId: string }) {
    return this.credit.retryDisbursement(p.creditId);
  }

  @MessagePattern(CREDIT_PATTERNS.REJECT)
  reject(@Payload() p: { creditId: string; reason: string; rejectedBy: string }) {
    return this.credit.reject(p.creditId, p.reason, p.rejectedBy);
  }

  @MessagePattern(CREDIT_PATTERNS.INSTALLMENTS)
  installments(@Payload() p: { creditId: string; userId?: string }) {
    return this.credit.installments(p.creditId, p.userId);
  }

  @MessagePattern(CREDIT_PATTERNS.PAY)
  pay(@Payload() p: { userId: string; creditId: string; walletId: string; idempotencyKey: string; installmentNumber?: number }) {
    return this.credit.pay(p.userId, p.creditId, p.walletId, p.idempotencyKey, p.installmentNumber);
  }

  @MessagePattern(CREDIT_PATTERNS.REPORT)
  report(@Payload() p: { name: ReportName }) {
    return this.reports.run(p.name);
  }
}
