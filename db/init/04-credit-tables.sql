-- Schema credit: perfiles, solicitudes, cuotas y pagos.
--
-- No hay FK contra auth.users a propósito: credit_svc no tiene permisos sobre
-- el schema auth, y una FK cross-schema ataría los dos dominios en el motor,
-- justo lo que la separación busca evitar. La integridad de user_id la sostiene
-- el flujo de la aplicación (el JWT ya prueba que el usuario existe).

CREATE TYPE credit.risk_level AS ENUM ('low', 'medium', 'high');

CREATE TYPE credit.application_status AS ENUM (
  'pending',
  'under_review',
  'approved',
  'rejected',
  -- El desembolso cruza a wallet-service por RabbitMQ, así que puede fallar
  -- después de aprobar. Este estado es el punto de reintento de la saga: no se
  -- revierte la aprobación, que ya es una decisión de negocio tomada.
  'approved_pending_disbursement',
  'disbursed',
  'active',
  'paid',
  'defaulted'
);

CREATE TYPE credit.installment_status AS ENUM ('pending', 'paid', 'overdue', 'partial');

CREATE TABLE credit.credit_profiles (
  user_id        UUID PRIMARY KEY,
  score          INTEGER       NOT NULL DEFAULT 600,
  monthly_income NUMERIC(19,4) NOT NULL DEFAULT 0,
  risk_level     credit.risk_level NOT NULL DEFAULT 'medium',
  updated_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),

  CONSTRAINT score_rango      CHECK (score BETWEEN 300 AND 850),
  CONSTRAINT ingreso_positivo CHECK (monthly_income >= 0)
);

CREATE TABLE credit.credit_applications (
  id               INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id        UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  user_id          UUID NOT NULL,
  requested_amount NUMERIC(19,4) NOT NULL,
  approved_amount  NUMERIC(19,4),
  term_months      INTEGER       NOT NULL,
  interest_rate    NUMERIC(6,4),
  purpose          TEXT,
  status           credit.application_status NOT NULL DEFAULT 'pending',
  approved_by      UUID,
  approved_at      TIMESTAMPTZ,
  rejection_reason TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT monto_positivo   CHECK (requested_amount > 0),
  CONSTRAINT plazo_valido     CHECK (term_months BETWEEN 1 AND 120),
  CONSTRAINT tasa_valida      CHECK (interest_rate IS NULL OR interest_rate >= 0),
  -- Un crédito aprobado sin monto aprobado es un estado incoherente.
  CONSTRAINT aprobado_coherente CHECK (
    status NOT IN ('approved', 'disbursed', 'active', 'paid')
    OR approved_amount IS NOT NULL
  )
);

CREATE TABLE credit.installments (
  id                 INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id          UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  credit_id          INTEGER NOT NULL REFERENCES credit.credit_applications(id) ON DELETE CASCADE,
  installment_number INTEGER NOT NULL,
  due_date           DATE    NOT NULL,
  principal          NUMERIC(19,4) NOT NULL,
  interest           NUMERIC(19,4) NOT NULL,
  total_amount       NUMERIC(19,4) NOT NULL,
  paid_amount        NUMERIC(19,4) NOT NULL DEFAULT 0,
  status             credit.installment_status NOT NULL DEFAULT 'pending',
  paid_at            TIMESTAMPTZ,

  CONSTRAINT cuota_unica     UNIQUE (credit_id, installment_number),
  CONSTRAINT cuota_positiva  CHECK (total_amount > 0),
  CONSTRAINT pagado_no_excede CHECK (paid_amount <= total_amount)
);

CREATE TABLE credit.payments (
  id                    INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id             UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  credit_id             INTEGER NOT NULL REFERENCES credit.credit_applications(id),
  installment_id        INTEGER REFERENCES credit.installments(id),
  amount                NUMERIC(19,4) NOT NULL,
  -- Referencia lógica al public_id de wallet.transactions, sin FK: otro schema,
  -- otro dueño. La trazabilidad se conserva; el acoplamiento en el motor, no.
  --
  -- UUID y no BIGINT: credit-service jamás ve el id interno de wallet —no tiene
  -- permisos sobre ese schema—, sólo el identificador público. Declararlo BIGINT
  -- asumía un acceso que la separación por schemas impide, y el INSERT reventaba
  -- con 22P02 al intentar meter un UUID en un entero.
  wallet_transaction_id UUID,
  paid_at               TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT pago_positivo CHECK (amount > 0)
);
