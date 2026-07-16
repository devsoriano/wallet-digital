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


-- Plan de pagos. Ejercicio 3.3 del examen.
--
--   CR001  el crédito no está aprobado   -> 409
--   CR002  el plan ya existe             -> 409
--   CR003  el crédito no existe          -> 404
--
-- Sistema francés (cuota fija):  cuota = P · i / (1 − (1+i)^−n)
--
-- Todo en NUMERIC. En dinero, FLOAT es un bug con fecha de vencimiento.
CREATE OR REPLACE FUNCTION credit.generar_plan_pagos(credito_id INTEGER)
RETURNS VOID AS $$
DECLARE
  v_credito credit.credit_applications%ROWTYPE;
  v_i       NUMERIC(10,6);
  v_cuota   NUMERIC(19,4);
  v_saldo   NUMERIC(19,4);
  v_interes NUMERIC(19,4);
  v_capital NUMERIC(19,4);
  v_n       INTEGER;
BEGIN
  SELECT * INTO v_credito FROM credit.credit_applications WHERE id = credito_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'El crédito % no existe', credito_id
      USING ERRCODE = 'CR003';
  END IF;

  IF v_credito.status <> 'approved' THEN
    RAISE EXCEPTION 'El crédito % no está aprobado (estado actual: %)',
      credito_id, v_credito.status
      USING ERRCODE = 'CR001';
  END IF;

  IF EXISTS (SELECT 1 FROM credit.installments WHERE credit_id = credito_id) THEN
    RAISE EXCEPTION 'El crédito % ya tiene plan de pagos', credito_id
      USING ERRCODE = 'CR002';
  END IF;

  v_i     := COALESCE(v_credito.interest_rate, 0);
  v_saldo := v_credito.approved_amount;

  IF v_i = 0 THEN
    v_cuota := ROUND(v_saldo / v_credito.term_months, 2);
  ELSE
    v_cuota := ROUND(v_saldo * v_i / (1 - POWER(1 + v_i, -v_credito.term_months)), 2);
  END IF;

  FOR v_n IN 1..v_credito.term_months LOOP
    IF v_n = v_credito.term_months THEN
      -- La última cuota liquida el saldo exacto en lugar de repetir la cuota
      -- redondeada. Sin esto, 3 × 333.33 = 999.99 sobre un principal de 1000 y
      -- queda un centavo huérfano en los libros.
      v_interes := ROUND(v_saldo * v_i, 2);
      v_capital := v_saldo;
      v_cuota   := v_capital + v_interes;
    ELSE
      v_interes := ROUND(v_saldo * v_i, 2);
      v_capital := v_cuota - v_interes;
    END IF;

    INSERT INTO credit.installments
      (credit_id, installment_number, due_date, principal, interest, total_amount)
    VALUES
      (credito_id, v_n, (now() + (v_n || ' month')::INTERVAL)::DATE,
       v_capital, v_interes, v_cuota);

    v_saldo := v_saldo - v_capital;
  END LOOP;
END;
$$ LANGUAGE plpgsql;

COMMENT ON FUNCTION credit.generar_plan_pagos IS
  'Genera el plan de cuotas por sistema francés. La última cuota absorbe el '
  'residuo de redondeo para que la suma del capital sea el principal exacto.';
