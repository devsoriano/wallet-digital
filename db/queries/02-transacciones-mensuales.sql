-- Ejercicio 2.2 — Análisis de transacciones mensuales por tipo, mostrando
-- volumen y crecimiento respecto al mes anterior
--
-- El crecimiento es una window function: LAG() mira la fila anterior dentro de
-- cada tipo. Sin PARTITION BY type compararía el volumen de depósitos contra el
-- de retiros del mes anterior, que no significa nada.
--
-- NULLIF(..., 0) en el divisor: sin él, un mes con volumen 0 revienta la
-- consulta con division by zero. Devuelve NULL, que es la respuesta honesta —
-- el crecimiento contra cero no está definido.

WITH mensual AS (
  SELECT
    date_trunc('month', created_at)::DATE AS mes,
    type,
    SUM(amount)                           AS volumen,
    COUNT(*)                              AS operaciones,
    AVG(amount)::NUMERIC(19,4)            AS ticket_promedio,
    COUNT(DISTINCT wallet_id)             AS wallets_activas
  FROM wallet.transactions
  WHERE status = 'completed'
  GROUP BY 1, 2
)
SELECT
  mes,
  type AS tipo,
  volumen,
  operaciones,
  ticket_promedio,
  wallets_activas,

  LAG(volumen)     OVER w AS volumen_mes_anterior,
  LAG(operaciones) OVER w AS operaciones_mes_anterior,

  (volumen - LAG(volumen) OVER w) AS variacion_absoluta,

  ROUND(
    100.0 * (volumen - LAG(volumen) OVER w) / NULLIF(LAG(volumen) OVER w, 0),
    2
  ) AS crecimiento_pct,

  ROUND(
    100.0 * (operaciones - LAG(operaciones) OVER w) / NULLIF(LAG(operaciones) OVER w, 0),
    2
  ) AS crecimiento_operaciones_pct,

  -- Participación del tipo dentro del total del mes: sin esto un crecimiento
  -- del 200% sobre un volumen marginal parece una tendencia y no lo es.
  ROUND(100.0 * volumen / SUM(volumen) OVER (PARTITION BY mes), 2) AS pct_del_mes
FROM mensual
WINDOW w AS (PARTITION BY type ORDER BY mes)
ORDER BY mes DESC, tipo;
