import { Inject, Injectable, Logger } from '@nestjs/common';
import { ClientProxy, RpcException } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';
import {
  ApplyCreditDto,
  ApproveCreditDto,
  PublicCredit,
  PublicInstallment,
  PublicTransaction,
  WALLET_PATTERNS,
  WALLET_SERVICE,
} from '@app/contracts';
import {
  CreditRepository,
  CreditRow,
  toPublicCredit,
  toPublicInstallment,
} from './credit.repository';

/** Si wallet-service no responde en 10s, el desembolso se da por fallido y se reintenta. */
const RPC_TIMEOUT_MS = 10_000;

@Injectable()
export class CreditService {
  private readonly logger = new Logger(CreditService.name);

  constructor(
    private readonly repo: CreditRepository,
    @Inject(WALLET_SERVICE) private readonly wallet: ClientProxy,
  ) {}

  async apply(userId: string, dto: ApplyCreditDto): Promise<PublicCredit> {
    const row = await this.repo.apply(userId, dto.amount, dto.termMonths, dto.purpose);
    this.logger.log(`solicitud de crédito ${row.public_id} por ${dto.amount}`);
    return toPublicCredit(row);
  }

  async findMine(userId: string): Promise<PublicCredit[]> {
    return (await this.repo.findByUser(userId)).map(toPublicCredit);
  }

  async findPending(): Promise<PublicCredit[]> {
    return (await this.repo.findPending()).map(toPublicCredit);
  }

  async findOne(publicId: string, userId?: string): Promise<PublicCredit> {
    const row = await this.repo.findByPublicId(publicId, userId);
    if (!row) throw new RpcException({ status: 404, message: 'Crédito no encontrado' });
    return toPublicCredit(row);
  }

  async installments(publicId: string, userId?: string): Promise<PublicInstallment[]> {
    const credito = await this.exigirCredito(publicId, userId);
    return (await this.repo.installments(credito.id)).map(toPublicInstallment);
  }

  /**
   * Aprobar un crédito, con su desembolso.
   *
   * Esto es una saga, no una transacción distribuida. Los dos schemas viven en
   * la misma instancia de postgres, pero credit-service y wallet-service abren
   * conexiones distintas, así que no hay un BEGIN que cubra a los dos. Podría
   * forzarse con 2PC (PREPARE TRANSACTION), pero deja transacciones preparadas
   * colgadas si un servicio muere y bloquea recursos indefinidamente: el
   * remedio es peor.
   *
   * Los pasos:
   *   1. aprobar + generar el plan de cuotas   (ACID dentro de credit)
   *   2. desembolsar a la wallet               (ACID dentro de wallet)
   *   3. marcar disbursed
   *
   * Si el paso 2 falla, la aprobación NO se revierte: queda en
   * approved_pending_disbursement y se reintenta. Aprobar es una decisión de
   * negocio ya tomada —alguien miró el riesgo y dijo que sí—; desembolsar es
   * mecánica. Deshacer la decisión porque la mecánica falló sería tirar el
   * trabajo del analista por un problema de red.
   */
  async approve(
    publicId: string,
    dto: ApproveCreditDto,
    approvedBy: string,
  ): Promise<PublicCredit> {
    const credito = await this.exigirCredito(publicId);

    if (!['pending', 'under_review'].includes(credito.status)) {
      throw new RpcException({
        status: 409,
        message: `No se puede aprobar un crédito en estado ${credito.status}`,
      });
    }

    const monto = dto.approvedAmount ?? credito.requested_amount;
    if (Number(monto) > Number(credito.requested_amount)) {
      // Aprobar más de lo pedido no es generosidad, es un error de captura.
      throw new RpcException({
        status: 400,
        message: 'El monto aprobado no puede superar el solicitado',
      });
    }

    // Paso 1: ACID dentro de credit. Si generar_plan_pagos falla, no queda un
    // crédito aprobado sin cuotas.
    const aprobado = await this.repo.approve(credito.id, monto, dto.interestRate, approvedBy);
    this.logger.log(`crédito ${publicId} aprobado por ${monto}`);

    return toPublicCredit(await this.desembolsar(aprobado));
  }

  /**
   * Paso 2 y 3 de la saga. Separado para poder reintentarlo sin volver a
   * aprobar.
   *
   * La llave de idempotencia es el public_id del crédito: determinista y único.
   * Eso es lo que hace el reintento seguro — si el primer intento llegó a mover
   * el dinero y se perdió la respuesta, el segundo devuelve aquella misma
   * transacción en vez de desembolsar dos veces.
   */
  private async desembolsar(credito: CreditRow): Promise<CreditRow> {
    try {
      const wallets = await firstValueFrom(
        this.wallet
          .send<Array<{ id: string; currency: string }>>(WALLET_PATTERNS.FIND_MINE, {
            userId: credito.user_id,
          })
          .pipe(timeout(RPC_TIMEOUT_MS)),
      );

      const destino = wallets?.[0];
      if (!destino) {
        // No es un fallo técnico: el usuario no tiene dónde recibir el dinero.
        // La aprobación se mantiene y se reintentará cuando cree una wallet.
        this.logger.warn(`crédito ${credito.public_id}: el usuario no tiene wallet`);
        return this.repo.setStatus(credito.id, 'approved_pending_disbursement');
      }

      await firstValueFrom(
        this.wallet
          .send<PublicTransaction>(WALLET_PATTERNS.DEPOSIT, {
            userId: credito.user_id,
            dto: {
              walletId: destino.id,
              amount: credito.approved_amount,
              description: `Desembolso del crédito ${credito.public_id}`,
            },
            idempotencyKey: credito.public_id,
          })
          .pipe(timeout(RPC_TIMEOUT_MS)),
      );

      this.logger.log(`crédito ${credito.public_id} desembolsado en la wallet ${destino.id}`);
      return this.repo.setStatus(credito.id, 'disbursed');
    } catch (error: unknown) {
      // Compensación: no se revierte la aprobación, se deja lista para
      // reintentar. El dinero no se movió (o si se movió, la llave impide que
      // se mueva otra vez).
      this.logger.error(
        `crédito ${credito.public_id}: falló el desembolso, queda pendiente de reintento`,
        (error as Error)?.message,
      );
      return this.repo.setStatus(credito.id, 'approved_pending_disbursement');
    }
  }

  /** Reintenta el desembolso de un crédito que quedó a medias. */
  async retryDisbursement(publicId: string): Promise<PublicCredit> {
    const credito = await this.exigirCredito(publicId);

    if (credito.status !== 'approved_pending_disbursement') {
      throw new RpcException({
        status: 409,
        message: `El crédito no está pendiente de desembolso (estado: ${credito.status})`,
      });
    }
    return toPublicCredit(await this.desembolsar(credito));
  }

  async reject(publicId: string, reason: string, rejectedBy: string): Promise<PublicCredit> {
    const credito = await this.exigirCredito(publicId);

    if (!['pending', 'under_review'].includes(credito.status)) {
      throw new RpcException({
        status: 409,
        message: `No se puede rechazar un crédito en estado ${credito.status}`,
      });
    }
    return toPublicCredit(await this.repo.reject(credito.id, reason, rejectedBy));
  }

  /**
   * Pagar una cuota: cobra de la wallet y luego marca la cuota.
   *
   * El orden importa. Si se marcara la cuota antes de cobrar y el cobro fallara
   * —fondos insuficientes, wallet congelada—, el usuario tendría una cuota
   * saldada que nadie pagó. Cobrando primero, el peor caso es dinero cobrado
   * con la cuota sin marcar: un desajuste visible y reparable, en vez de una
   * deuda que desaparece sola.
   */
  async pay(
    userId: string,
    publicId: string,
    walletId: string,
    idempotencyKey: string,
    installmentNumber?: number,
  ): Promise<PublicInstallment> {
    const credito = await this.exigirCredito(publicId, userId);

    if (!['disbursed', 'active', 'defaulted'].includes(credito.status)) {
      throw new RpcException({
        status: 409,
        message: `No se pueden pagar cuotas de un crédito en estado ${credito.status}`,
      });
    }

    const cuota = installmentNumber
      ? await this.repo.cuotaPorNumero(credito.id, installmentNumber)
      : await this.repo.proximaCuota(credito.id);

    if (!cuota) throw new RpcException({ status: 404, message: 'No hay cuotas pendientes' });
    if (cuota.status === 'paid') {
      throw new RpcException({ status: 409, message: `La cuota ${cuota.installment_number} ya está pagada` });
    }

    // El cobro va primero. Si no hay fondos, wallet-service lanza WL001 y sube
    // como 422 sin que aquí haya que comprobar saldos.
    const tx = await firstValueFrom(
      this.wallet
        .send<PublicTransaction>(WALLET_PATTERNS.WITHDRAW, {
          userId,
          dto: {
            walletId,
            amount: cuota.total_amount,
            description: `Cuota ${cuota.installment_number} del crédito ${publicId}`,
          },
          idempotencyKey,
        })
        .pipe(timeout(RPC_TIMEOUT_MS)),
    );

    const pagada = await this.repo.registrarPago(credito.id, cuota.id, cuota.total_amount, tx.id);

    // Última cuota saldada: el crédito se cierra.
    if (!(await this.repo.quedanCuotas(credito.id))) {
      await this.repo.setStatus(credito.id, 'paid');
      this.logger.log(`crédito ${publicId} liquidado`);
    } else if (credito.status === 'disbursed') {
      await this.repo.setStatus(credito.id, 'active');
    }

    return toPublicInstallment(pagada);
  }

  private async exigirCredito(publicId: string, userId?: string): Promise<CreditRow> {
    const credito = await this.repo.findByPublicId(publicId, userId);
    if (!credito) throw new RpcException({ status: 404, message: 'Crédito no encontrado' });
    return credito;
  }
}
