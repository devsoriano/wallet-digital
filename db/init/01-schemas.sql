-- Extensiones y schemas. Primer script que corre la imagen oficial de PostgreSQL
-- desde /docker-entrypoint-initdb.d/ al arrancar contra un volumen vacío.
--
-- citext:   email case-insensitive sin LOWER() en cada consulta ni índice funcional.
-- pgcrypto: gen_random_uuid() para los public_id expuestos por la API.

CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Un schema por servicio. El aislamiento real lo imponen los GRANT de 08-roles.sh:
-- cada servicio se conecta con su propio usuario y sólo alcanza su schema.
CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS wallet;
CREATE SCHEMA IF NOT EXISTS credit;

COMMENT ON SCHEMA auth   IS 'Identidad y datos personales (PII). Dueño: auth-service.';
COMMENT ON SCHEMA wallet IS 'Wallets y libro de transacciones. Dueño: wallet-service.';
COMMENT ON SCHEMA credit IS 'Solicitudes, cuotas y pagos de crédito. Dueño: credit-service.';
