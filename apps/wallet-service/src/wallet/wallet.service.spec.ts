import { Test } from '@nestjs/testing';
import { RpcException } from '@nestjs/microservices';
import { WalletService } from './wallet.service';
import { WalletRepository, TxRow, WalletRow } from './wallet.repository';

/**
 * Unitarios de wallet-service.
 *
 * Los e2e ya prueban el dinero de verdad contra postgres. Aquí se cubren las
 * decisiones que toma el servicio ANTES de llegar a la base: a quién pertenece
 * la wallet, si la llave ya se usó, si las monedas coinciden.
 */
describe('WalletService', () => {
  let service: WalletService;
  let repo: jest.Mocked<WalletRepository>;

  const USER = '11111111-1111-4111-8111-111111111111';
  const OTRO = '99999999-9999-4999-8999-999999999999';

  const wallet = (over: Partial<WalletRow> = {}): WalletRow => ({
    id: 1,
    public_id: '22222222-2222-4222-8222-222222222222',
    user_id: USER,
    currency: 'USD',
    balance: '1000.0000',
    status: 'active',
    created_at: new Date('2026-01-01'),
    ...over,
  });

  const tx = (over: Partial<TxRow> = {}): TxRow => ({
    id: '1',
    public_id: '33333333-3333-4333-8333-333333333333',
    wallet_id: 1,
    type: 'deposit',
    amount: '500.0000',
    balance_after: '1500.0000',
    status: 'completed',
    created_at: new Date('2026-01-01'),
    ...over,
  });

  beforeEach(async () => {
    repo = {
      create: jest.fn(),
      findByUser: jest.fn(),
      findByPublicId: jest.fn(),
      findByIdempotencyKey: jest.fn(),
      procesarConIdempotencia: jest.fn(),
      contarTransacciones: jest.fn(),
      listarTransacciones: jest.fn(),
    } as unknown as jest.Mocked<WalletRepository>;

    const mod = await Test.createTestingModule({
      providers: [WalletService, { provide: WalletRepository, useValue: repo }],
    }).compile();

    service = mod.get(WalletService);
  });

  describe('creación', () => {
    test('crea la wallet y devuelve el UUID público, no el entero', async () => {
      repo.create.mockResolvedValue(wallet());

      const res = await service.create(USER, 'USD');

      expect(res.id).toBe('22222222-2222-4222-8222-222222222222');
      expect(res).not.toHaveProperty('public_id');
      // El entero interno no debe aparecer por ninguna parte.
      expect(JSON.stringify(res)).not.toContain('"id":1');
    });

    test('traduce el UNIQUE de postgres a un 409 legible', async () => {
      repo.create.mockRejectedValue({ code: '23505' });

      await expect(service.create(USER, 'USD')).rejects.toBeInstanceOf(RpcException);
    });

    test('un error de base inesperado no se disfraza de 409', async () => {
      repo.create.mockRejectedValue({ code: '08006', message: 'connection failure' });

      await expect(service.create(USER, 'USD')).rejects.toMatchObject({ code: '08006' });
    });
  });

  describe('idempotencia', () => {
    /** Si la llave ya se usó, se devuelve el original sin volver a mover dinero. */
    test('un depósito con llave repetida devuelve el original y no toca la base', async () => {
      repo.findByPublicId.mockResolvedValue(wallet());
      repo.findByIdempotencyKey.mockResolvedValue(tx());

      const res = await service.deposit(
        USER,
        { walletId: wallet().public_id, amount: '500.00' },
        'llave-repetida',
      );

      expect(res.id).toBe('33333333-3333-4333-8333-333333333333');
      // Lo importante: NO se procesó una transacción nueva.
      expect(repo.procesarConIdempotencia).not.toHaveBeenCalled();
    });

    test('con llave nueva sí procesa', async () => {
      repo.findByPublicId.mockResolvedValue(wallet());
      repo.findByIdempotencyKey.mockResolvedValue(null);
      repo.procesarConIdempotencia.mockResolvedValue(tx());

      await service.deposit(USER, { walletId: wallet().public_id, amount: '500.00' }, 'llave-nueva');

      expect(repo.procesarConIdempotencia).toHaveBeenCalledWith(
        expect.objectContaining({ tipo: 'deposit', monto: '500.00', idempotencyKey: 'llave-nueva' }),
      );
    });

    test('la comprobación de idempotencia va antes que cualquier movimiento', async () => {
      repo.findByPublicId.mockResolvedValue(wallet());
      repo.findByIdempotencyKey.mockResolvedValue(tx({ type: 'transfer_out' }));

      await service.transfer(
        USER,
        {
          fromWalletId: wallet().public_id,
          toWalletId: '44444444-4444-4444-8444-444444444444',
          amount: '100.00',
        },
        'ya-usada',
      );

      expect(repo.procesarConIdempotencia).not.toHaveBeenCalled();
    });
  });

  describe('propiedad y estado de la wallet', () => {
    /** Ajena e inexistente responden igual: un 403 confirmaría que existe. */
    test('una wallet ajena da 404, no 403', async () => {
      repo.findByPublicId.mockResolvedValue(null);

      await expect(service.balance('22222222-2222-4222-8222-222222222222', OTRO)).rejects.toMatchObject(
        { error: expect.objectContaining({ status: 404 }) },
      );
    });

    test.each(['frozen', 'closed'] as const)('rechaza depositar en una wallet %s', async (estado) => {
      repo.findByPublicId.mockResolvedValue(wallet({ status: estado }));

      await expect(
        service.deposit(USER, { walletId: wallet().public_id, amount: '10.00' }, 'k'),
      ).rejects.toMatchObject({ error: expect.objectContaining({ status: 409 }) });
    });
  });

  describe('transferencias', () => {
    test('rechaza transferir a la misma wallet', async () => {
      const w = wallet();

      await expect(
        service.transfer(USER, { fromWalletId: w.public_id, toWalletId: w.public_id, amount: '10.00' }, 'k'),
      ).rejects.toMatchObject({ error: expect.objectContaining({ status: 400 }) });
    });

    test('rechaza transferir entre monedas distintas', async () => {
      const origen = wallet();
      const destino = wallet({
        id: 2,
        public_id: '44444444-4444-4444-8444-444444444444',
        user_id: OTRO,
        currency: 'EUR',
      });
      repo.findByPublicId.mockResolvedValueOnce(origen).mockResolvedValueOnce(destino);

      // Sin tasas de cambio, convertir sería inventarse un número.
      await expect(
        service.transfer(
          USER,
          { fromWalletId: origen.public_id, toWalletId: destino.public_id, amount: '10.00' },
          'k',
        ),
      ).rejects.toMatchObject({ error: expect.objectContaining({ status: 409 }) });
    });

    test('la wallet destino puede ser de otra persona', async () => {
      const origen = wallet();
      const destino = wallet({
        id: 2,
        public_id: '44444444-4444-4444-8444-444444444444',
        user_id: OTRO,
      });
      repo.findByPublicId.mockResolvedValueOnce(origen).mockResolvedValueOnce(destino);
      repo.findByIdempotencyKey.mockResolvedValue(null);
      repo.procesarConIdempotencia.mockResolvedValue(tx({ type: 'transfer_out' }));

      await service.transfer(
        USER,
        { fromWalletId: origen.public_id, toWalletId: destino.public_id, amount: '100.00' },
        'k',
      );

      expect(repo.procesarConIdempotencia).toHaveBeenCalledWith(
        expect.objectContaining({ origen: 1, destino: 2, tipo: 'transfer' }),
      );
    });

    test('rechaza una wallet destino inactiva', async () => {
      const origen = wallet();
      const destino = wallet({
        id: 2,
        public_id: '44444444-4444-4444-8444-444444444444',
        status: 'frozen',
      });
      repo.findByPublicId.mockResolvedValueOnce(origen).mockResolvedValueOnce(destino);

      await expect(
        service.transfer(
          USER,
          { fromWalletId: origen.public_id, toWalletId: destino.public_id, amount: '10.00' },
          'k',
        ),
      ).rejects.toMatchObject({ error: expect.objectContaining({ status: 409 }) });
    });
  });

  describe('retiros', () => {
    /**
     * Los fondos NO se comprueban en el servicio: lo hace la función PL/pgSQL
     * con la fila bloqueada. Mirar el saldo aquí y decidir después sería una
     * carrera — entre el SELECT y el UPDATE cabe otra transferencia.
     */
    test('no comprueba el saldo: deja que lo haga la función con el lock', async () => {
      repo.findByPublicId.mockResolvedValue(wallet({ balance: '10.0000' }));
      repo.findByIdempotencyKey.mockResolvedValue(null);
      repo.procesarConIdempotencia.mockResolvedValue(tx({ type: 'withdrawal' }));

      await service.withdraw(USER, { walletId: wallet().public_id, amount: '99999.00' }, 'k');

      // Llega a la base aunque el saldo sea insuficiente: es la función quien
      // rechaza, con la fila bloqueada.
      expect(repo.procesarConIdempotencia).toHaveBeenCalled();
    });
  });

  describe('historial', () => {
    test('calcula la paginación', async () => {
      repo.findByPublicId.mockResolvedValue(wallet());
      repo.contarTransacciones.mockResolvedValue(45);
      repo.listarTransacciones.mockResolvedValue([tx()]);

      const res = await service.transactions(wallet().public_id, USER, 2, 20);

      expect(res.meta).toEqual({ total: 45, page: 2, limit: 20, totalPages: 3 });
      expect(repo.listarTransacciones).toHaveBeenCalledWith(1, 20, 20);
    });

    test('una wallet sin movimientos devuelve 1 página, no 0', async () => {
      repo.findByPublicId.mockResolvedValue(wallet());
      repo.contarTransacciones.mockResolvedValue(0);
      repo.listarTransacciones.mockResolvedValue([]);

      const res = await service.transactions(wallet().public_id, USER);

      expect(res.meta.totalPages).toBe(1);
      expect(res.data).toEqual([]);
    });
  });
});
