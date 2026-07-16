-- Schema wallet: wallets y libro de transacciones.
--
-- wallets.id es INTEGER porque el examen fija la firma
--   procesar_transaccion(wallet_origen INTEGER, wallet_destino INTEGER, ...)
-- Los enteros secuenciales no salen nunca por la API: para eso está public_id
-- (UUID, no enumerable). Ver "Estrategia de identificadores" en el spec.

CREATE TYPE wallet.wallet_status AS ENUM ('active', 'frozen', 'closed');
CREATE TYPE wallet.tx_type       AS ENUM ('deposit', 'withdrawal', 'transfer_in', 'transfer_out');
CREATE TYPE wallet.tx_status     AS ENUM ('pending', 'completed', 'failed', 'reversed');

CREATE TABLE wallet.wallets (
  id         INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id  UUID          NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  user_id    UUID          NOT NULL,
  currency   CHAR(3)       NOT NULL DEFAULT 'USD',
  balance    NUMERIC(19,4) NOT NULL DEFAULT 0,
  status     wallet.wallet_status NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ   NOT NULL DEFAULT now(),

  -- Tercera capa de defensa del saldo: aunque falle la función y falle el
  -- trigger, el motor no admite un saldo negativo.
  CONSTRAINT wallets_balance_no_negativo CHECK (balance >= 0),
  CONSTRAINT wallets_user_currency_unico UNIQUE (user_id, currency)
);

COMMENT ON COLUMN wallet.wallets.balance IS
  'Saldo materializado. Se mantiene sincronizado por procesar_transaccion(); '
  'wallet.reconciliar() audita la desviación contra el SUM() del libro.';

-- Libro inmutable: sólo INSERT. Un saldo se explica reproduciendo sus movimientos.
CREATE TABLE wallet.transactions (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id         UUID          NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  wallet_id         INTEGER       NOT NULL REFERENCES wallet.wallets(id),
  related_wallet_id INTEGER       REFERENCES wallet.wallets(id),
  type              wallet.tx_type   NOT NULL,
  amount            NUMERIC(19,4) NOT NULL,
  balance_after     NUMERIC(19,4) NOT NULL,
  status            wallet.tx_status NOT NULL DEFAULT 'completed',

  -- Idempotencia: RabbitMQ entrega at-least-once, así que un reintento del
  -- broker no puede duplicar dinero. UNIQUE + ON CONFLICT DO NOTHING.
  idempotency_key   UUID          UNIQUE,
  metadata          JSONB         NOT NULL DEFAULT '{}',
  created_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),

  CONSTRAINT tx_amount_positivo CHECK (amount > 0)
);
