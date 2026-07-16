#!/bin/bash
# Usuarios de servicio y permisos.
#
# Es .sh y no .sql a propósito: la imagen de postgres ejecuta ambos desde
# /docker-entrypoint-initdb.d/, pero sólo un script de shell puede leer las
# contraseñas del entorno. En un .sql quedarían escritas en el repositorio.
#
# Corre después de las tablas (08 > 02..04) porque GRANT ON ALL TABLES sólo
# alcanza a las que ya existen.
#
# Esto es lo que hace que "un schema por servicio" sea una frontera real y no
# una convención: si wallet_svc intenta leer credit, lo rechaza el motor.

set -e

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
  CREATE USER auth_svc      WITH PASSWORD '${AUTH_DB_PASSWORD}';
  CREATE USER wallet_svc    WITH PASSWORD '${WALLET_DB_PASSWORD}';
  CREATE USER credit_svc    WITH PASSWORD '${CREDIT_DB_PASSWORD}';
  CREATE USER reporting_svc WITH PASSWORD '${REPORTING_DB_PASSWORD}';

  -- Por defecto cualquier rol puede crear objetos en public. Cerrarlo evita
  -- que un servicio comprometido se monte tablas propias en la base.
  REVOKE ALL ON SCHEMA public FROM PUBLIC;

  ---------------------------------------------------------------- auth_svc
  GRANT USAGE ON SCHEMA auth TO auth_svc;
  GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA auth TO auth_svc;
  GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA auth TO auth_svc;

  ---------------------------------------------------------------- wallet_svc
  GRANT USAGE ON SCHEMA wallet TO wallet_svc;
  -- Sin DELETE: el libro de transacciones es inmutable. Un movimiento se
  -- corrige con un contra-movimiento, no borrándolo.
  GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA wallet TO wallet_svc;
  GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA wallet TO wallet_svc;
  GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA wallet TO wallet_svc;

  ---------------------------------------------------------------- credit_svc
  GRANT USAGE ON SCHEMA credit TO credit_svc;
  GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA credit TO credit_svc;
  GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA credit TO credit_svc;
  GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA credit TO credit_svc;

  ---------------------------------------------------------------- reporting_svc
  -- La única grieta deliberada en la frontera, y es de sólo lectura.
  -- Los reportes del ejercicio 2 cruzan usuarios, wallets y créditos: es
  -- analítica, el mismo caso de uso que resuelve un data warehouse leyendo a
  -- través de dominios sin poder escribir en ninguno.
  GRANT USAGE ON SCHEMA auth, wallet, credit TO reporting_svc;
  GRANT SELECT ON ALL TABLES IN SCHEMA auth   TO reporting_svc;
  GRANT SELECT ON ALL TABLES IN SCHEMA wallet TO reporting_svc;
  GRANT SELECT ON ALL TABLES IN SCHEMA credit TO reporting_svc;

  -- Las tablas que se creen después heredan los mismos permisos, para que un
  -- ALTER futuro no abra un agujero por olvido.
  ALTER DEFAULT PRIVILEGES IN SCHEMA auth   GRANT SELECT ON TABLES TO reporting_svc;
  ALTER DEFAULT PRIVILEGES IN SCHEMA wallet GRANT SELECT ON TABLES TO reporting_svc;
  ALTER DEFAULT PRIVILEGES IN SCHEMA credit GRANT SELECT ON TABLES TO reporting_svc;
EOSQL

echo "roles de servicio creados: auth_svc, wallet_svc, credit_svc, reporting_svc"
