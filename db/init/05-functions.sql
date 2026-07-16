-- Funciones de negocio. Ejercicio 3 del examen.
--
-- Códigos de error propios, para que la API los traduzca a HTTP sin
-- re-implementar la regla en TypeScript:
--   WL001  fondos insuficientes        -> 422
--   WL002  monto no positivo           -> 400
--   WL003  wallet inexistente          -> 404

CREATE OR REPLACE FUNCTION wallet.procesar_transaccion(
  wallet_origen  INTEGER,
  wallet_destino INTEGER,
  monto          DECIMAL,
  tipo           VARCHAR
) RETURNS BOOLEAN AS $$
DECLARE
  -- LEAST/GREATEST ignoran NULL, así que esto también cubre depósito
  -- (origen NULL) y retiro (destino NULL) sin ramas extra.
  v_first  INTEGER := LEAST(wallet_origen, wallet_destino);
  v_second INTEGER := GREATEST(wallet_origen, wallet_destino);
  v_saldo_origen  NUMERIC(19,4);
  v_saldo_destino NUMERIC(19,4);
BEGIN
  IF monto IS NULL OR monto <= 0 THEN
    RAISE EXCEPTION 'El monto debe ser positivo, recibido: %', monto
      USING ERRCODE = 'WL002';
  END IF;

  IF wallet_origen IS NULL AND wallet_destino IS NULL THEN
    RAISE EXCEPTION 'Se requiere al menos una wallet'
      USING ERRCODE = 'WL003';
  END IF;

  -- Orden determinista de bloqueo: siempre por id ascendente, sin importar
  -- quién es origen y quién destino. Sin esto, A->B y B->A concurrentes se
  -- abrazan y PostgreSQL aborta una por deadlock.
  --
  -- Dos sentencias separadas a propósito: con un solo
  -- "WHERE id IN (...) ORDER BY id FOR UPDATE" el motor no garantiza el orden
  -- de adquisición de los locks, y el deadlock vuelve.
  PERFORM 1 FROM wallet.wallets WHERE id = v_first FOR UPDATE;
  IF v_second IS DISTINCT FROM v_first THEN
    PERFORM 1 FROM wallet.wallets WHERE id = v_second FOR UPDATE;
  END IF;

  ---------------------------------------------------------------- débito
  IF wallet_origen IS NOT NULL THEN
    SELECT balance INTO v_saldo_origen FROM wallet.wallets WHERE id = wallet_origen;
    IF v_saldo_origen IS NULL THEN
      RAISE EXCEPTION 'La wallet origen % no existe', wallet_origen
        USING ERRCODE = 'WL003';
    END IF;

    IF v_saldo_origen < monto THEN
      RAISE EXCEPTION 'Fondos insuficientes en wallet %: saldo %, requerido %',
        wallet_origen, v_saldo_origen, monto
        USING ERRCODE = 'WL001';
    END IF;

    UPDATE wallet.wallets
       SET balance = balance - monto, updated_at = now()
     WHERE id = wallet_origen
     RETURNING balance INTO v_saldo_origen;

    INSERT INTO wallet.transactions
      (wallet_id, related_wallet_id, type, amount, balance_after)
    VALUES
      (wallet_origen, wallet_destino,
       CASE WHEN tipo = 'transfer' THEN 'transfer_out' ELSE 'withdrawal' END::wallet.tx_type,
       monto, v_saldo_origen);
  END IF;

  ---------------------------------------------------------------- crédito
  IF wallet_destino IS NOT NULL THEN
    SELECT balance INTO v_saldo_destino FROM wallet.wallets WHERE id = wallet_destino;
    IF v_saldo_destino IS NULL THEN
      RAISE EXCEPTION 'La wallet destino % no existe', wallet_destino
        USING ERRCODE = 'WL003';
    END IF;

    UPDATE wallet.wallets
       SET balance = balance + monto, updated_at = now()
     WHERE id = wallet_destino
     RETURNING balance INTO v_saldo_destino;

    INSERT INTO wallet.transactions
      (wallet_id, related_wallet_id, type, amount, balance_after)
    VALUES
      (wallet_destino, wallet_origen,
       CASE WHEN tipo = 'transfer' THEN 'transfer_in' ELSE 'deposit' END::wallet.tx_type,
       monto, v_saldo_destino);
  END IF;

  RETURN TRUE;
END;
$$ LANGUAGE plpgsql;

COMMENT ON FUNCTION wallet.procesar_transaccion IS
  'Mueve dinero entre wallets de forma atómica. Bloquea por id ascendente para '
  'evitar deadlock en transferencias cruzadas. Firma fijada por el examen.';


-- Auditor del saldo materializado: contrasta wallets.balance contra el SUM()
-- del libro. Devuelve sólo las filas desviadas; vacío significa que cuadra.
CREATE OR REPLACE FUNCTION wallet.reconciliar()
RETURNS TABLE (
  wallet_id          INTEGER,
  balance_registrado NUMERIC(19,4),
  balance_calculado  NUMERIC(19,4),
  desviacion         NUMERIC(19,4)
) AS $$
  SELECT
    w.id,
    w.balance,
    COALESCE(mov.calculado, 0)::NUMERIC(19,4),
    (w.balance - COALESCE(mov.calculado, 0))::NUMERIC(19,4)
  FROM wallet.wallets w
  LEFT JOIN (
    SELECT t.wallet_id,
           SUM(CASE WHEN t.type IN ('deposit', 'transfer_in')
                    THEN t.amount ELSE -t.amount END) AS calculado
      FROM wallet.transactions t
     WHERE t.status = 'completed'
     GROUP BY t.wallet_id
  ) mov ON mov.wallet_id = w.id
  WHERE w.balance <> COALESCE(mov.calculado, 0);
$$ LANGUAGE sql STABLE;

COMMENT ON FUNCTION wallet.reconciliar IS
  'Audita la desviación entre el saldo materializado y el libro. El precio de '
  'materializar el balance es poder demostrar que sigue cuadrando.';
