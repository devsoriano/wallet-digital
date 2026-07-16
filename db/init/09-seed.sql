-- Datos de prueba. No son un accesorio: sin ellos el ejercicio 2 no se puede
-- verificar.
--
-- El reporte de crecimiento mensual compara cada mes contra el anterior con
-- LAG(). Con datos de un solo día devuelve una fila y LAG() nulo: el reporte se
-- ve roto aunque el SQL sea correcto. Por eso hay 6 meses de historia con
-- volumen creciente, y créditos en todos los estados incluidos los morosos.

-- 20 usuarios: 1 admin, 1 analista, 18 normales. Todos con la contraseña
-- 'Password123!', para que el evaluador pueda entrar con cualquiera.
--
-- El hash es Argon2id REAL, generado y verificado con argon2.verify() antes de
-- pegarlo aquí. La primera versión llevaba un hash inventado que parecía
-- correcto: tenía el formato exacto, nadie fallaba al insertarlo, y los 20
-- usuarios eran simplemente incapaces de autenticarse. Un dato de prueba que
-- miente es peor que no tenerlo.
--
-- Compartir el hash entre los 20 es deliberado: es un seed de desarrollo, no
-- producción. Sale del repo con db/init, así que la contraseña es pública por
-- diseño.
INSERT INTO auth.users
  (email, password_hash, first_name, last_name, document_type, document_number, phone, birth_date, role)
SELECT
  'user' || i || '@fintech.test',
  '$argon2id$v=19$m=65536,t=3,p=4$P57ajTPcE9GPh7NcKb+45g$V7cP8Hfli6uyDjuTgZr8VrEyjzHfxsvoNpwC3UzYw7g',
  'Nombre' || i,
  'Apellido' || i,
  'CC',
  '100' || LPAD(i::TEXT, 6, '0'),
  '+57300' || LPAD(i::TEXT, 7, '0'),
  DATE '1985-01-01' + (i * 97 || ' day')::INTERVAL,
  CASE WHEN i = 1 THEN 'admin' WHEN i = 2 THEN 'analyst' ELSE 'user' END::auth.user_role
FROM generate_series(1, 20) i;

-- Perfiles crediticios con score disperso, para que el ranking del reporte 4
-- y los cuartiles tengan algo que ordenar.
INSERT INTO credit.credit_profiles (user_id, score, monthly_income, risk_level)
SELECT
  id,
  400 + ((row_number() OVER (ORDER BY email)) * 21)::INT,
  (1500 + (row_number() OVER (ORDER BY email)) * 350)::NUMERIC(19,4),
  (ARRAY['low','medium','high'])[1 + ((row_number() OVER (ORDER BY email)) % 3)]::credit.risk_level
FROM auth.users;

INSERT INTO wallet.wallets (user_id, currency, balance)
SELECT id, 'USD', 0 FROM auth.users;

-- Depósitos: 6 meses, volumen creciente (3 + m por mes) para que el
-- crecimiento del reporte 2 tenga una tendencia real que mostrar.
INSERT INTO wallet.transactions (wallet_id, type, amount, balance_after, created_at, status)
SELECT
  w.id,
  'deposit'::wallet.tx_type,
  (50 + random() * 500)::NUMERIC(19,4),
  0,
  now() - ((m || ' month')::INTERVAL) - ((random() * 27 || ' day')::INTERVAL),
  'completed'::wallet.tx_status
FROM wallet.wallets w
CROSS JOIN generate_series(0, 5) m
CROSS JOIN generate_series(1, 3 + m) rep;

-- Retiros: menos volumen que los depósitos, para que ninguna wallet quede en
-- rojo y el trigger no rechace el propio seed.
INSERT INTO wallet.transactions (wallet_id, type, amount, balance_after, created_at, status)
SELECT
  w.id,
  'withdrawal'::wallet.tx_type,
  (20 + random() * 120)::NUMERIC(19,4),
  0,
  now() - ((m || ' month')::INTERVAL) - ((random() * 27 || ' day')::INTERVAL),
  'completed'::wallet.tx_status
FROM wallet.wallets w
CROSS JOIN generate_series(0, 5) m
CROSS JOIN generate_series(1, 2) rep;

-- Cuadrar los saldos contra el libro: el seed inserta movimientos en bloque, así
-- que hay que materializar el balance a mano. Después de esto reconciliar()
-- debe devolver cero filas, igual que si todo hubiera pasado por la función.
UPDATE wallet.wallets w
   SET balance = GREATEST(0, COALESCE((
     SELECT SUM(CASE WHEN t.type IN ('deposit','transfer_in') THEN t.amount ELSE -t.amount END)
       FROM wallet.transactions t
      WHERE t.wallet_id = w.id AND t.status = 'completed'
   ), 0));

UPDATE wallet.transactions t
   SET balance_after = w.balance
  FROM wallet.wallets w
 WHERE w.id = t.wallet_id;

-- Créditos en todos los estados. El reparto es determinista para que el
-- dashboard del reporte 3 siempre muestre los 8 estados.
--
-- El contador tiene que ser row_number() sobre el producto usuario × crédito,
-- no la i del generate_series: esa sólo vale 1 y 2, así que un i % 8 se queda
-- en dos estados y el dashboard sale mutilado.
WITH numerados AS (
  SELECT u.id AS user_id,
         row_number() OVER (ORDER BY u.email, i)::INT AS n
    FROM auth.users u
    CROSS JOIN generate_series(1, 2) i
)
INSERT INTO credit.credit_applications
  (user_id, requested_amount, approved_amount, term_months, interest_rate, purpose, status, approved_at, created_at)
SELECT
  user_id,
  (1000 + (n * 400))::NUMERIC(19,4),
  (1000 + (n * 400))::NUMERIC(19,4),
  (ARRAY[6, 12, 24, 36])[1 + (n % 4)],
  (0.015 + (n % 5) * 0.004)::NUMERIC(6,4),
  (ARRAY['vivienda','educación','vehículo','consolidación','libre inversión'])[1 + (n % 5)],
  (ARRAY['pending','under_review','approved','rejected','disbursed','active','paid','defaulted'])
    [1 + (n % 8)]::credit.application_status,
  now() - ((n * 4 || ' day')::INTERVAL),
  now() - ((30 + n * 4 || ' day')::INTERVAL)
FROM numerados;

-- Planes de pago. generar_plan_pagos() exige estado 'approved', así que hay que
-- pasar por ese estado y devolver el crédito a donde estaba. Usar la función
-- real en vez de insertar cuotas a mano mantiene el seed consistente con la
-- lógica de negocio: si la fórmula cambia, el seed cambia con ella.
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT id, status FROM credit.credit_applications
     WHERE status IN ('approved','disbursed','active','paid','defaulted')
  LOOP
    UPDATE credit.credit_applications SET status = 'approved' WHERE id = r.id;
    PERFORM credit.generar_plan_pagos(r.id);
    UPDATE credit.credit_applications SET status = r.status WHERE id = r.id;

    IF r.status = 'paid' THEN
      -- Pagó todo y a tiempo: es el que debe encabezar el reporte 4.
      UPDATE credit.installments
         SET status = 'paid', paid_amount = total_amount, paid_at = due_date - INTERVAL '2 day'
       WHERE credit_id = r.id;

    ELSIF r.status = 'defaulted' THEN
      -- Moroso: cuotas vencidas hace meses. Alimenta el % de morosidad del
      -- reporte 3 y hunde a este usuario en el ranking del reporte 4.
      UPDATE credit.installments
         SET due_date = due_date - INTERVAL '8 month', status = 'overdue'
       WHERE credit_id = r.id;

    ELSIF r.status = 'active' THEN
      -- Al día: las dos primeras pagadas, el resto pendiente.
      UPDATE credit.installments
         SET status = 'paid', paid_amount = total_amount, paid_at = due_date - INTERVAL '3 day'
       WHERE credit_id = r.id AND installment_number <= 2;
    END IF;
  END LOOP;
END $$;

-- Pagos registrados para las cuotas que quedaron pagadas.
INSERT INTO credit.payments (credit_id, installment_id, amount, paid_at)
SELECT i.credit_id, i.id, i.paid_amount, i.paid_at
  FROM credit.installments i
 WHERE i.status = 'paid' AND i.paid_amount > 0;
