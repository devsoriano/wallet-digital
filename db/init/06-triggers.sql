-- Trigger de fondos. Ejercicio 3.2 del examen.
--
-- Es deliberadamente redundante con la validación que ya hace
-- procesar_transaccion(). Esa es la idea: defensa en profundidad.
--
--   1. procesar_transaccion()  puerta principal — valida antes de tocar nada
--   2. este trigger            red de seguridad — atrapa a quien la evita
--   3. CHECK (balance >= 0)    último recurso   — el motor no admite el estado
--
-- La capa 2 existe porque tarde o temprano alguien inserta en transactions sin
-- pasar por la función: un admin con psql, un script de migración, un servicio
-- nuevo escrito con prisa. El dinero tiene que seguir cuadrando igual.

CREATE OR REPLACE FUNCTION wallet.verificar_fondos_suficientes()
RETURNS TRIGGER AS $$
DECLARE
  v_saldo NUMERIC(19,4);
BEGIN
  IF NEW.type IN ('withdrawal', 'transfer_out') THEN
    SELECT balance INTO v_saldo FROM wallet.wallets WHERE id = NEW.wallet_id;

    IF v_saldo IS NULL THEN
      RAISE EXCEPTION 'La wallet % no existe', NEW.wallet_id
        USING ERRCODE = 'WL003';
    END IF;

    -- balance_after negativo significa que el movimiento deja la wallet en
    -- rojo. Se evalúa aunque el saldo actual todavía no se haya tocado, que es
    -- justo el caso de una inserción manual que se salta la función.
    IF NEW.balance_after < 0 THEN
      RAISE EXCEPTION 'Fondos insuficientes en wallet %: el movimiento deja saldo %',
        NEW.wallet_id, NEW.balance_after
        USING ERRCODE = 'WL001';
    END IF;

    -- Cuando la inserción no pasó por la función, el saldo aún no se descontó:
    -- si el monto ya excede lo disponible, el movimiento es inválido.
    IF v_saldo < NEW.amount AND v_saldo <> NEW.balance_after THEN
      RAISE EXCEPTION 'Fondos insuficientes en wallet %: saldo %, requerido %',
        NEW.wallet_id, v_saldo, NEW.amount
        USING ERRCODE = 'WL001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_verificar_fondos
  BEFORE INSERT ON wallet.transactions
  FOR EACH ROW
  EXECUTE FUNCTION wallet.verificar_fondos_suficientes();

COMMENT ON FUNCTION wallet.verificar_fondos_suficientes IS
  'Red de seguridad: impide retiros y transferencias sin fondos aunque la '
  'inserción evite procesar_transaccion().';
