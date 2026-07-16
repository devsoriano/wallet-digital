-- Schema auth: identidad y datos personales.
--
-- La información crediticia del usuario NO vive aquí, vive en
-- credit.credit_profiles. El examen pide "usuarios con información personal y
-- crediticia" y se parte a propósito: así un analista de riesgo consulta scores
-- sin alcanzar números de documento ni teléfonos.

CREATE TYPE auth.user_role   AS ENUM ('user', 'analyst', 'admin');
CREATE TYPE auth.user_status AS ENUM ('active', 'suspended');

CREATE TABLE auth.users (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- citext: 'Rafa@x.com' y 'rafa@x.com' son el mismo usuario, sin LOWER() en
  -- cada consulta ni índice funcional que mantener.
  email           CITEXT NOT NULL UNIQUE,
  password_hash   TEXT   NOT NULL,
  first_name      TEXT   NOT NULL,
  last_name       TEXT   NOT NULL,
  document_type   TEXT   NOT NULL,
  document_number TEXT   NOT NULL,
  phone           TEXT,
  birth_date      DATE,
  role            auth.user_role   NOT NULL DEFAULT 'user',
  status          auth.user_status NOT NULL DEFAULT 'active',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT users_documento_unico CHECK (length(document_number) > 0),
  CONSTRAINT users_email_valido    CHECK (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')
);

CREATE UNIQUE INDEX users_documento_unico_idx
  ON auth.users (document_type, document_number);

COMMENT ON COLUMN auth.users.password_hash IS 'Argon2id. Nunca la contraseña en claro.';

-- Refresh tokens hasheados: si la tabla se filtra, no son utilizables.
-- Guardarlos permite revocar, que es lo que un JWT por sí solo no da.
CREATE TABLE auth.refresh_tokens (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
