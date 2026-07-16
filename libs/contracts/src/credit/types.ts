export type CreditStatus =
  | 'pending'
  | 'under_review'
  | 'approved'
  | 'rejected'
  /** El desembolso cruza a wallet-service y puede fallar: aquí se reintenta. */
  | 'approved_pending_disbursement'
  | 'disbursed'
  | 'active'
  | 'paid'
  | 'defaulted';

export type InstallmentStatus = 'pending' | 'paid' | 'overdue' | 'partial';

export interface PublicCredit {
  id: string;
  userId: string;
  requestedAmount: string;
  approvedAmount: string | null;
  termMonths: number;
  interestRate: string | null;
  purpose: string | null;
  status: CreditStatus;
  approvedAt: Date | null;
  rejectionReason: string | null;
  createdAt: Date;
}

export interface PublicInstallment {
  id: string;
  number: number;
  dueDate: string;
  principal: string;
  interest: string;
  totalAmount: string;
  paidAmount: string;
  status: InstallmentStatus;
  paidAt: Date | null;
}

export type ReportName =
  | 'balance-por-usuario'
  | 'transacciones-mensuales'
  | 'dashboard-creditos'
  | 'comportamiento-crediticio';
