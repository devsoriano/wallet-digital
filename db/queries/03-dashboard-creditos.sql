-- Ejercicio 2.3 — Dashboard de estado de créditos, mostrando montos por estado
-- y porcentaje de morosidad
--
-- "Moroso" se define aquí como un crédito con al menos una cuota vencida: o
-- marcada 'overdue', o pendiente con fecha ya pasada. La segunda condición
-- importa porque una cuota no se marca vencida sola — alguien tiene que correr
-- el proceso que la marca, y hasta entonces sigue 'pending' aunque ya venció.
-- Un dashboard que sólo mire el estado subreporta la morosidad real.

WITH morosos AS (
  SELECT DISTINCT credit_id
    FROM credit.installments
   WHERE status = 'overdue'
      OR (status IN ('pending', 'partial') AND due_date < CURRENT_DATE)
),
cobranza AS (
  SELECT
    credit_id,
    SUM(total_amount)                                    AS total_programado,
    SUM(paid_amount)                                     AS total_recaudado,
    COUNT(*)                                             AS cuotas,
    COUNT(*) FILTER (WHERE status = 'paid')              AS cuotas_pagadas
  FROM credit.installments
  GROUP BY credit_id
),
por_estado AS (
  SELECT
    ca.status                                            AS estado,
    COUNT(*)                                             AS creditos,
    COALESCE(SUM(ca.approved_amount), 0)                 AS monto_total,
    COALESCE(AVG(ca.approved_amount), 0)::NUMERIC(19,4)  AS monto_promedio,
    COALESCE(SUM(cb.total_recaudado), 0)                 AS recaudado,
    COALESCE(SUM(cb.total_programado - cb.total_recaudado), 0) AS saldo_por_cobrar,
    COUNT(*) FILTER (WHERE m.credit_id IS NOT NULL)      AS creditos_morosos,
    COALESCE(AVG(ca.interest_rate), 0)::NUMERIC(6,4)     AS tasa_promedio
  FROM credit.credit_applications ca
  LEFT JOIN morosos  m  ON m.credit_id  = ca.id
  LEFT JOIN cobranza cb ON cb.credit_id = ca.id
  GROUP BY ca.status
)
SELECT
  estado,
  creditos,
  monto_total,
  monto_promedio,
  tasa_promedio,
  recaudado,
  saldo_por_cobrar,
  creditos_morosos,

  ROUND(100.0 * creditos_morosos / NULLIF(creditos, 0), 2) AS pct_morosidad,

  -- SUM() OVER () sin PARTITION recorre el total del reporte: da la
  -- participación de cada estado sin necesitar una segunda consulta.
  ROUND(100.0 * creditos    / NULLIF(SUM(creditos)    OVER (), 0), 2) AS pct_del_portafolio,
  ROUND(100.0 * monto_total / NULLIF(SUM(monto_total) OVER (), 0), 2) AS pct_del_monto
FROM por_estado
ORDER BY monto_total DESC;
