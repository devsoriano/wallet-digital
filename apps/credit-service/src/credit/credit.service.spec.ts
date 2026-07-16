import { Test } from '@nestjs/testing';
import { RpcException } from '@nestjs/microservices';
import { of, throwError } from 'rxjs';
import { WALLET_SERVICE } from '@app/contracts';
import { CreditService } from './credit.service';
import { CreditRepository, CreditRow } from './credit.repository';

/**
 * Tests unitarios de la saga.
 *
 * Existen porque hay caminos que los e2e no pueden provocar: para verificar la
 * compensación haría falta tumbar wallet-service a mitad de la petición. Con el
 * cliente mockeado, "el RPC falla" es una línea.
 *
 * Lo que se prueba aquí es la decisión de diseño más discutible del sistema: que
 * un desembolso fallido NO revierte la aprobación.
 */
describe('CreditService — saga de desembolso', () => {
  let service: CreditService;
  let repo: jest.Mocked<CreditRepository>;
  let wallet: { send: jest.Mock };

  const CREDITO: CreditRow = {
    id: 1,
    public_id: '11111111-1111-4111-8111-111111111111',
    user_id: '22222222-2222-4222-8222-222222222222',
    requested_amount: '5000.0000',
    approved_amount: '5000.0000',
    term_months: 12,
    interest_rate: '0.0250',
    purpose: 'libre inversión',
    status: 'pending',
    approved_by: null,
    approved_at: null,
    rejection_reason: null,
    created_at: new Date('2026-01-01'),
  };

  const WALLET = { id: '33333333-3333-4333-8333-333333333333', currency: 'USD' };

  beforeEach(async () => {
    repo = {
      findByPublicId: jest.fn(),
      approve: jest.fn(),
      setStatus: jest.fn(),
      reject: jest.fn(),
      apply: jest.fn(),
      findByUser: jest.fn(),
      findPending: jest.fn(),
      installments: jest.fn(),
      proximaCuota: jest.fn(),
      cuotaPorNumero: jest.fn(),
      registrarPago: jest.fn(),
      quedanCuotas: jest.fn(),
    } as unknown as jest.Mocked<CreditRepository>;

    wallet = { send: jest.fn() };

    const mod = await Test.createTestingModule({
      providers: [
        CreditService,
        { provide: CreditRepository, useValue: repo },
        { provide: WALLET_SERVICE, useValue: wallet },
      ],
    }).compile();

    service = mod.get(CreditService);
  });

  describe('camino feliz', () => {
    test('aprueba, desembolsa y marca disbursed', async () => {
      repo.findByPublicId.mockResolvedValue(CREDITO);
      repo.approve.mockResolvedValue({ ...CREDITO, status: 'approved' });
      repo.setStatus.mockResolvedValue({ ...CREDITO, status: 'disbursed' });
      wallet.send.mockImplementation((patron: string) =>
        patron === 'wallet.find_mine' ? of([WALLET]) : of({ id: 'tx-1' }),
      );

      const res = await service.approve(
        CREDITO.public_id,
        { interestRate: '0.0250' },
        'analista-1',
      );

      expect(res.status).toBe('disbursed');
      expect(repo.setStatus).toHaveBeenCalledWith(1, 'disbursed');
    });

    /**
     * La llave del desembolso es el public_id del crédito, no un uuid nuevo:
     * determinista, así que reintentar no puede desembolsar dos veces.
     */
    test('desembolsa con el id del crédito como llave de idempotencia', async () => {
      repo.findByPublicId.mockResolvedValue(CREDITO);
      repo.approve.mockResolvedValue({ ...CREDITO, status: 'approved' });
      repo.setStatus.mockResolvedValue({ ...CREDITO, status: 'disbursed' });
      wallet.send.mockImplementation((patron: string) =>
        patron === 'wallet.find_mine' ? of([WALLET]) : of({ id: 'tx-1' }),
      );

      await service.approve(CREDITO.public_id, { interestRate: '0.0250' }, 'analista-1');

      expect(wallet.send).toHaveBeenCalledWith(
        'wallet.deposit',
        expect.objectContaining({ idempotencyKey: CREDITO.public_id }),
      );
    });
  });

  describe('compensación', () => {
    /**
     * El corazón de la decisión: aprobar es una decisión de negocio que alguien
     * tomó mirando el riesgo; desembolsar es mecánica. Si la mecánica falla, no
     * se tira la decisión — se reintenta la mecánica.
     */
    test('si wallet-service falla, NO revierte la aprobación', async () => {
      repo.findByPublicId.mockResolvedValue(CREDITO);
      repo.approve.mockResolvedValue({ ...CREDITO, status: 'approved' });
      repo.setStatus.mockResolvedValue({
        ...CREDITO,
        status: 'approved_pending_disbursement',
      });
      wallet.send.mockReturnValue(throwError(() => new Error('rabbit caído')));

      const res = await service.approve(
        CREDITO.public_id,
        { interestRate: '0.0250' },
        'analista-1',
      );

      expect(res.status).toBe('approved_pending_disbursement');
      // Lo que NO debe pasar: quedar rechazado o volver a pendiente.
      expect(repo.setStatus).toHaveBeenCalledWith(1, 'approved_pending_disbursement');
      expect(repo.setStatus).not.toHaveBeenCalledWith(1, 'rejected');
      expect(repo.setStatus).not.toHaveBeenCalledWith(1, 'pending');
    });

    test('sin wallet queda pendiente de desembolso, no rechazado', async () => {
      repo.findByPublicId.mockResolvedValue(CREDITO);
      repo.approve.mockResolvedValue({ ...CREDITO, status: 'approved' });
      repo.setStatus.mockResolvedValue({
        ...CREDITO,
        status: 'approved_pending_disbursement',
      });
      wallet.send.mockReturnValue(of([]));

      const res = await service.approve(
        CREDITO.public_id,
        { interestRate: '0.0250' },
        'analista-1',
      );

      expect(res.status).toBe('approved_pending_disbursement');
      // Y no se intentó depositar en ninguna parte.
      expect(wallet.send).not.toHaveBeenCalledWith('wallet.deposit', expect.anything());
    });

    test('el plan de cuotas ya existe aunque el desembolso falle', async () => {
      repo.findByPublicId.mockResolvedValue(CREDITO);
      repo.approve.mockResolvedValue({ ...CREDITO, status: 'approved' });
      repo.setStatus.mockResolvedValue({ ...CREDITO, status: 'approved_pending_disbursement' });
      wallet.send.mockReturnValue(throwError(() => new Error('timeout')));

      await service.approve(CREDITO.public_id, { interestRate: '0.0250' }, 'analista-1');

      // repo.approve genera las cuotas en la misma transacción: si se llamó, el
      // plan está.
      expect(repo.approve).toHaveBeenCalledWith(1, '5000.0000', '0.0250', 'analista-1');
    });
  });

  describe('reintento', () => {
    test('rescata un crédito pendiente de desembolso', async () => {
      repo.findByPublicId.mockResolvedValue({
        ...CREDITO,
        status: 'approved_pending_disbursement',
      });
      repo.setStatus.mockResolvedValue({ ...CREDITO, status: 'disbursed' });
      wallet.send.mockImplementation((patron: string) =>
        patron === 'wallet.find_mine' ? of([WALLET]) : of({ id: 'tx-1' }),
      );

      const res = await service.retryDisbursement(CREDITO.public_id);

      expect(res.status).toBe('disbursed');
    });

    test('rechaza reintentar uno que ya se desembolsó', async () => {
      repo.findByPublicId.mockResolvedValue({ ...CREDITO, status: 'disbursed' });

      await expect(service.retryDisbursement(CREDITO.public_id)).rejects.toBeInstanceOf(
        RpcException,
      );
      expect(wallet.send).not.toHaveBeenCalled();
    });
  });

  describe('pago de cuotas', () => {
    const CUOTA = {
      id: 10,
      public_id: '55555555-5555-4555-8555-555555555555',
      credit_id: 1,
      installment_number: 1,
      due_date: '2026-02-01',
      principal: '400.0000',
      interest: '87.4400',
      total_amount: '487.4400',
      paid_amount: '0.0000',
      status: 'pending' as const,
      paid_at: null,
    };

    /**
     * El orden importa: si se marcara la cuota antes de cobrar y el cobro
     * fallara, el usuario tendría una cuota saldada que nadie pagó. Cobrando
     * primero, el peor caso es dinero cobrado con la cuota sin marcar: un
     * desajuste visible y reparable reintentando con la misma llave.
     */
    test('cobra de la wallet ANTES de marcar la cuota', async () => {
      const orden: string[] = [];
      repo.findByPublicId.mockResolvedValue({ ...CREDITO, status: 'disbursed' });
      repo.proximaCuota.mockResolvedValue(CUOTA);
      wallet.send.mockImplementation(() => {
        orden.push('cobro');
        return of({ id: 'tx-99' });
      });
      repo.registrarPago.mockImplementation(async () => {
        orden.push('marca-cuota');
        return { ...CUOTA, status: 'paid' as const };
      });
      repo.quedanCuotas.mockResolvedValue(true);
      repo.setStatus.mockResolvedValue({ ...CREDITO, status: 'active' });

      await service.pay(CREDITO.user_id, CREDITO.public_id, 'w-1', 'llave-1');

      expect(orden).toEqual(['cobro', 'marca-cuota']);
    });

    test('si el cobro falla, la cuota NO se marca', async () => {
      repo.findByPublicId.mockResolvedValue({ ...CREDITO, status: 'disbursed' });
      repo.proximaCuota.mockResolvedValue(CUOTA);
      wallet.send.mockReturnValue(throwError(() => ({ code: 'WL001', message: 'Fondos insuficientes' })));

      await expect(
        service.pay(CREDITO.user_id, CREDITO.public_id, 'w-1', 'llave-1'),
      ).rejects.toMatchObject({ code: 'WL001' });

      expect(repo.registrarPago).not.toHaveBeenCalled();
    });

    test('guarda la referencia a la transacción de wallet para poder trazarla', async () => {
      repo.findByPublicId.mockResolvedValue({ ...CREDITO, status: 'disbursed' });
      repo.proximaCuota.mockResolvedValue(CUOTA);
      wallet.send.mockReturnValue(of({ id: 'tx-abc' }));
      repo.registrarPago.mockResolvedValue({ ...CUOTA, status: 'paid' as const });
      repo.quedanCuotas.mockResolvedValue(true);
      repo.setStatus.mockResolvedValue({ ...CREDITO, status: 'active' });

      await service.pay(CREDITO.user_id, CREDITO.public_id, 'w-1', 'llave-1');

      expect(repo.registrarPago).toHaveBeenCalledWith(1, 10, '487.4400', 'tx-abc');
    });

    test('liquidar la última cuota cierra el crédito', async () => {
      repo.findByPublicId.mockResolvedValue({ ...CREDITO, status: 'active' });
      repo.proximaCuota.mockResolvedValue(CUOTA);
      wallet.send.mockReturnValue(of({ id: 'tx-1' }));
      repo.registrarPago.mockResolvedValue({ ...CUOTA, status: 'paid' as const });
      repo.quedanCuotas.mockResolvedValue(false);
      repo.setStatus.mockResolvedValue({ ...CREDITO, status: 'paid' });

      await service.pay(CREDITO.user_id, CREDITO.public_id, 'w-1', 'llave-1');

      expect(repo.setStatus).toHaveBeenCalledWith(1, 'paid');
    });

    test('el primer pago pasa el crédito de disbursed a active', async () => {
      repo.findByPublicId.mockResolvedValue({ ...CREDITO, status: 'disbursed' });
      repo.proximaCuota.mockResolvedValue(CUOTA);
      wallet.send.mockReturnValue(of({ id: 'tx-1' }));
      repo.registrarPago.mockResolvedValue({ ...CUOTA, status: 'paid' as const });
      repo.quedanCuotas.mockResolvedValue(true);
      repo.setStatus.mockResolvedValue({ ...CREDITO, status: 'active' });

      await service.pay(CREDITO.user_id, CREDITO.public_id, 'w-1', 'llave-1');

      expect(repo.setStatus).toHaveBeenCalledWith(1, 'active');
    });

    test('paga una cuota concreta si se indica el número', async () => {
      repo.findByPublicId.mockResolvedValue({ ...CREDITO, status: 'active' });
      repo.cuotaPorNumero.mockResolvedValue({ ...CUOTA, installment_number: 3 });
      wallet.send.mockReturnValue(of({ id: 'tx-1' }));
      repo.registrarPago.mockResolvedValue({ ...CUOTA, status: 'paid' as const });
      repo.quedanCuotas.mockResolvedValue(true);
      repo.setStatus.mockResolvedValue(CREDITO);

      await service.pay(CREDITO.user_id, CREDITO.public_id, 'w-1', 'llave-1', 3);

      expect(repo.cuotaPorNumero).toHaveBeenCalledWith(1, 3);
      expect(repo.proximaCuota).not.toHaveBeenCalled();
    });

    test('rechaza pagar una cuota ya pagada', async () => {
      repo.findByPublicId.mockResolvedValue({ ...CREDITO, status: 'active' });
      repo.cuotaPorNumero.mockResolvedValue({ ...CUOTA, status: 'paid' as const });

      await expect(
        service.pay(CREDITO.user_id, CREDITO.public_id, 'w-1', 'k', 1),
      ).rejects.toMatchObject({ error: expect.objectContaining({ status: 409 }) });
      expect(wallet.send).not.toHaveBeenCalled();
    });

    test('sin cuotas pendientes devuelve 404', async () => {
      repo.findByPublicId.mockResolvedValue({ ...CREDITO, status: 'active' });
      repo.proximaCuota.mockResolvedValue(null);

      await expect(
        service.pay(CREDITO.user_id, CREDITO.public_id, 'w-1', 'k'),
      ).rejects.toMatchObject({ error: expect.objectContaining({ status: 404 }) });
    });

    test.each(['pending', 'approved', 'rejected'])(
      'rechaza pagar un crédito en estado %s',
      async (estado) => {
        repo.findByPublicId.mockResolvedValue({ ...CREDITO, status: estado as CreditRow['status'] });

        await expect(
          service.pay(CREDITO.user_id, CREDITO.public_id, 'w-1', 'k'),
        ).rejects.toMatchObject({ error: expect.objectContaining({ status: 409 }) });
        expect(wallet.send).not.toHaveBeenCalled();
      },
    );
  });

  describe('consultas', () => {
    test('apply crea la solicitud en pending', async () => {
      repo.apply.mockResolvedValue(CREDITO);

      const res = await service.apply(CREDITO.user_id, { amount: '5000.00', termMonths: 12 });

      expect(res.status).toBe('pending');
      expect(repo.apply).toHaveBeenCalledWith(CREDITO.user_id, '5000.00', 12, undefined);
    });

    test('findMine sólo pide los del usuario', async () => {
      repo.findByUser.mockResolvedValue([CREDITO]);

      const res = await service.findMine(CREDITO.user_id);

      expect(res).toHaveLength(1);
      expect(repo.findByUser).toHaveBeenCalledWith(CREDITO.user_id);
    });

    test('findPending lista la cola de revisión', async () => {
      repo.findPending.mockResolvedValue([CREDITO]);

      expect(await service.findPending()).toHaveLength(1);
    });

    test('findOne de un crédito ajeno da 404', async () => {
      repo.findByPublicId.mockResolvedValue(null);

      await expect(service.findOne(CREDITO.public_id, 'otro-usuario')).rejects.toMatchObject({
        error: expect.objectContaining({ status: 404 }),
      });
    });

    test('installments devuelve el plan', async () => {
      repo.findByPublicId.mockResolvedValue(CREDITO);
      repo.installments.mockResolvedValue([]);

      await service.installments(CREDITO.public_id, CREDITO.user_id);

      expect(repo.installments).toHaveBeenCalledWith(1);
    });

    test('reject guarda el motivo', async () => {
      repo.findByPublicId.mockResolvedValue(CREDITO);
      repo.reject.mockResolvedValue({ ...CREDITO, status: 'rejected', rejection_reason: 'score bajo' });

      const res = await service.reject(CREDITO.public_id, 'score bajo', 'analista-1');

      expect(res.status).toBe('rejected');
      expect(res.rejectionReason).toBe('score bajo');
    });

    test('no se puede rechazar un crédito ya desembolsado', async () => {
      repo.findByPublicId.mockResolvedValue({ ...CREDITO, status: 'disbursed' });

      await expect(service.reject(CREDITO.public_id, 'tarde', 'a')).rejects.toMatchObject({
        error: expect.objectContaining({ status: 409 }),
      });
    });
  });

  describe('reglas de aprobación', () => {
    test('rechaza aprobar por más de lo solicitado', async () => {
      repo.findByPublicId.mockResolvedValue(CREDITO);

      await expect(
        service.approve(
          CREDITO.public_id,
          { approvedAmount: '99999.00', interestRate: '0.0250' },
          'analista-1',
        ),
      ).rejects.toBeInstanceOf(RpcException);
      expect(repo.approve).not.toHaveBeenCalled();
    });

    test('permite aprobar por menos de lo solicitado', async () => {
      repo.findByPublicId.mockResolvedValue(CREDITO);
      repo.approve.mockResolvedValue({ ...CREDITO, status: 'approved', approved_amount: '3000.0000' });
      repo.setStatus.mockResolvedValue({ ...CREDITO, status: 'disbursed' });
      wallet.send.mockImplementation((patron: string) =>
        patron === 'wallet.find_mine' ? of([WALLET]) : of({ id: 'tx-1' }),
      );

      await service.approve(
        CREDITO.public_id,
        { approvedAmount: '3000.00', interestRate: '0.0250' },
        'analista-1',
      );

      expect(repo.approve).toHaveBeenCalledWith(1, '3000.00', '0.0250', 'analista-1');
    });

    test.each(['approved', 'rejected', 'disbursed', 'paid'])(
      'rechaza aprobar un crédito en estado %s',
      async (estado) => {
        repo.findByPublicId.mockResolvedValue({ ...CREDITO, status: estado as CreditRow['status'] });

        await expect(
          service.approve(CREDITO.public_id, { interestRate: '0.0250' }, 'analista-1'),
        ).rejects.toBeInstanceOf(RpcException);
      },
    );

    test('un crédito inexistente no se puede aprobar', async () => {
      repo.findByPublicId.mockResolvedValue(null);

      await expect(
        service.approve('44444444-4444-4444-4444-444444444444', { interestRate: '0.0250' }, 'a'),
      ).rejects.toBeInstanceOf(RpcException);
    });
  });
});
