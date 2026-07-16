import { Injectable } from '@nestjs/common';
import { PgService } from '@app/database';
import { CreditStatus, InstallmentStatus, PublicCredit, PublicInstallment } from '@app/contracts';

export interface CreditRow {
  id: number;
  public_id: string;
  user_id: string;
  requested_amount: string;
  approved_amount: string | null;
  term_months: number;
  interest_rate: string | null;
  purpose: string | null;
  status: CreditStatus;
  approved_by: string | null;
  approved_at: Date | null;
  rejection_reason: string | null;
  created_at: Date;
}

export interface InstallmentRow {
  id: number;
  public_id: string;
  credit_id: number;
  installment_number: number;
  due_date: string;
  principal: string;
  interest: string;
  total_amount: string;
  paid_amount: string;
  status: InstallmentStatus;
  paid_at: Date | null;
}

export const toPublicCredit = (r: CreditRow): PublicCredit => ({
  id: r.public_id,
  userId: r.user_id,
  requestedAmount: r.requested_amount,
  approvedAmount: r.approved_amount,
  termMonths: r.term_months,
  interestRate: r.interest_rate,
  purpose: r.purpose,
  status: r.status,
  approvedAt: r.approved_at,
  rejectionReason: r.rejection_reason,
  createdAt: r.created_at,
});

export const toPublicInstallment = (r: InstallmentRow): PublicInstallment => ({
  id: r.public_id,
  number: r.installment_number,
  dueDate: r.due_date,
  principal: r.principal,
  interest: r.interest,
  totalAmount: r.total_amount,
  paidAmount: r.paid_amount,
  status: r.status,
  paidAt: r.paid_at,
});

@Injectable()
export class CreditRepository {
  constructor(private readonly db: PgService) {}

  async apply(userId: string, amount: string, termMonths: number, purpose?: string): Promise<CreditRow> {
    const row = await this.db.queryOne<CreditRow>(
      `INSERT INTO credit.credit_applications (user_id, requested_amount, term_months, purpose)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [userId, amount, termMonths, purpose ?? null],
    );
    return row!;
  }

  findByUser(userId: string): Promise<CreditRow[]> {
    return this.db.query<CreditRow>(
      `SELECT * FROM credit.credit_applications WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId],
    );
  }

  /**
   * El userId es opcional: un analista consulta cualquier crédito, un usuario
   * sólo los suyos. Cuando se pasa, va en el WHERE en vez de comparar después,
   * para que un crédito ajeno y uno inexistente devuelvan lo mismo.
   */
  findByPublicId(publicId: string, userId?: string): Promise<CreditRow | null> {
    return userId
      ? this.db.queryOne<CreditRow>(
          `SELECT * FROM credit.credit_applications WHERE public_id = $1 AND user_id = $2`,
          [publicId, userId],
        )
      : this.db.queryOne<CreditRow>(`SELECT * FROM credit.credit_applications WHERE public_id = $1`, [
          publicId,
        ]);
  }

  findPending(): Promise<CreditRow[]> {
    return this.db.query<CreditRow>(
      `SELECT * FROM credit.credit_applications
        WHERE status IN ('pending','under_review','approved_pending_disbursement')
        ORDER BY created_at`,
    );
  }

  /**
   * Aprueba y genera el plan de pagos en una sola transacción.
   *
   * Van juntas porque un crédito aprobado sin cuotas es un estado que nadie
   * sabe interpretar: ni el usuario sabe qué debe, ni la cobranza qué reclamar.
   * Si generar_plan_pagos falla, la aprobación se revierte con ella.
   */
  async approve(
    id: number,
    approvedAmount: string,
    interestRate: string,
    approvedBy: string,
  ): Promise<CreditRow> {
    return this.db.transaction(async (client) => {
      const { rows } = await client.query<CreditRow>(
        `UPDATE credit.credit_applications
            SET status = 'approved', approved_amount = $2, interest_rate = $3,
                approved_by = $4, approved_at = now(), updated_at = now()
          WHERE id = $1
          RETURNING *`,
        [id, approvedAmount, interestRate, approvedBy],
      );
      await client.query('SELECT credit.generar_plan_pagos($1)', [id]);
      return rows[0];
    });
  }

  async reject(id: number, reason: string, rejectedBy: string): Promise<CreditRow> {
    const row = await this.db.queryOne<CreditRow>(
      `UPDATE credit.credit_applications
          SET status = 'rejected', rejection_reason = $2, approved_by = $3, updated_at = now()
        WHERE id = $1
        RETURNING *`,
      [id, reason, rejectedBy],
    );
    return row!;
  }

  async setStatus(id: number, status: CreditStatus): Promise<CreditRow> {
    const row = await this.db.queryOne<CreditRow>(
      `UPDATE credit.credit_applications SET status = $2, updated_at = now()
        WHERE id = $1 RETURNING *`,
      [id, status],
    );
    return row!;
  }

  installments(creditId: number): Promise<InstallmentRow[]> {
    return this.db.query<InstallmentRow>(
      `SELECT * FROM credit.installments WHERE credit_id = $1 ORDER BY installment_number`,
      [creditId],
    );
  }

  /** La cuota más antigua sin saldar. Pagar en orden es lo que espera cualquiera. */
  proximaCuota(creditId: number): Promise<InstallmentRow | null> {
    return this.db.queryOne<InstallmentRow>(
      `SELECT * FROM credit.installments
        WHERE credit_id = $1 AND status IN ('pending','overdue','partial')
        ORDER BY installment_number LIMIT 1`,
      [creditId],
    );
  }

  cuotaPorNumero(creditId: number, numero: number): Promise<InstallmentRow | null> {
    return this.db.queryOne<InstallmentRow>(
      `SELECT * FROM credit.installments WHERE credit_id = $1 AND installment_number = $2`,
      [creditId, numero],
    );
  }

  /**
   * Marca la cuota pagada y registra el pago, con el public_id de la
   * transacción de wallet para poder trazar el dinero de vuelta.
   *
   * Se hace DESPUÉS de que el dinero salió de la wallet: si se marcara antes y
   * el cobro fallara, el usuario tendría una cuota saldada que nadie pagó.
   */
  async registrarPago(
    creditId: number,
    installmentId: number,
    amount: string,
    walletTxId: string | null,
  ): Promise<InstallmentRow> {
    return this.db.transaction(async (client) => {
      const { rows } = await client.query<InstallmentRow>(
        `UPDATE credit.installments
            SET paid_amount = total_amount, status = 'paid', paid_at = now()
          WHERE id = $1
          RETURNING *`,
        [installmentId],
      );
      await client.query(
        `INSERT INTO credit.payments (credit_id, installment_id, amount, wallet_transaction_id)
         VALUES ($1, $2, $3, $4)`,
        [creditId, installmentId, amount, walletTxId],
      );
      return rows[0];
    });
  }

  /** ¿Quedan cuotas por pagar? Sirve para cerrar el crédito al saldar la última. */
  async quedanCuotas(creditId: number): Promise<boolean> {
    const row = await this.db.queryOne<{ n: string }>(
      `SELECT COUNT(*) AS n FROM credit.installments
        WHERE credit_id = $1 AND status <> 'paid'`,
      [creditId],
    );
    return Number(row?.n ?? 0) > 0;
  }
}
