-- Ejercicio 2.4 — Reporte de usuarios con mejor comportamiento crediticio
-- (pagos a tiempo, créditos aprobados, etc.)
--
-- "A tiempo" es paid_at <= due_date. Se compara la fecha, no el timestamp: una
-- cuota pagada el mismo día que vence está al día, aunque sea a las 11 de la
-- noche.
--
-- El ranking no ordena por score: el score es un dato de entrada del perfil, y
-- ordenar por él sería reportar lo que ya sabíamos. Ordena por comportamiento
-- observado — puntualidad y créditos liquidados — que es lo que el reporte
-- descubre.

WITH comportamiento AS (
  SELECT
    ca.user_id,
    COUNT(DISTINCT ca.id)                                        AS creditos_solicitados,
    COUNT(DISTINCT ca.id) FILTER (
      WHERE ca.status IN ('approved','disbursed','active','paid')
    )                                                            AS creditos_aprobados,
    COUNT(DISTINCT ca.id) FILTER (WHERE ca.status = 'paid')      AS creditos_liquidados,
    COUNT(DISTINCT ca.id) FILTER (WHERE ca.status = 'defaulted') AS creditos_incumplidos,
    COUNT(DISTINCT ca.id) FILTER (WHERE ca.status = 'rejected')  AS creditos_rechazados,
    COALESCE(SUM(ca.approved_amount) FILTER (
      WHERE ca.status IN ('disbursed','active','paid')
    ), 0)                                                        AS monto_desembolsado,

    COUNT(i.id) FILTER (WHERE i.status = 'paid' AND i.paid_at::DATE <= i.due_date) AS cuotas_a_tiempo,
    COUNT(i.id) FILTER (WHERE i.status = 'paid' AND i.paid_at::DATE >  i.due_date) AS cuotas_tardias,
    COUNT(i.id) FILTER (WHERE i.status = 'overdue')                                AS cuotas_vencidas,
    COUNT(i.id) FILTER (WHERE i.status IN ('paid','overdue'))                      AS cuotas_evaluables,
    COALESCE(SUM(i.paid_amount), 0)                                                AS total_pagado
  FROM credit.credit_applications ca
  LEFT JOIN credit.installments i ON i.credit_id = ca.id
  GROUP BY ca.user_id
),
calificado AS (
  SELECT
    c.*,
    ROUND(100.0 * c.cuotas_a_tiempo / NULLIF(c.cuotas_evaluables, 0), 2) AS pct_puntualidad
  FROM comportamiento c
  WHERE c.creditos_aprobados > 0   -- sin crédito aprobado no hay comportamiento que evaluar
)
SELECT
  RANK() OVER (
    ORDER BY
      COALESCE(c.pct_puntualidad, 0) DESC,
      c.creditos_liquidados DESC,
      c.creditos_incumplidos ASC,
      c.monto_desembolsado DESC
  ) AS ranking,

  u.email,
  u.first_name || ' ' || u.last_name AS nombre,
  cp.score,
  cp.risk_level                      AS nivel_riesgo,
  cp.monthly_income                  AS ingreso_mensual,

  c.creditos_solicitados,
  c.creditos_aprobados,
  c.creditos_liquidados,
  c.creditos_incumplidos,
  c.monto_desembolsado,
  c.total_pagado,

  c.cuotas_a_tiempo,
  c.cuotas_tardias,
  c.cuotas_vencidas,
  c.pct_puntualidad,

  -- NTILE parte la población en cuartiles: 1 es el mejor 25% por puntualidad.
  -- Es lo que permite decir "este usuario está en el cuartil superior" sin
  -- fijar un umbral arbitrario que habría que revisar cada trimestre.
  NTILE(4) OVER (ORDER BY COALESCE(c.pct_puntualidad, 0) DESC) AS cuartil_comportamiento,
  NTILE(4) OVER (ORDER BY cp.score DESC NULLS LAST)            AS cuartil_score,

  CASE
    WHEN c.creditos_incumplidos > 0            THEN 'incumplido'
    WHEN c.cuotas_vencidas > 0                 THEN 'en mora'
    WHEN COALESCE(c.pct_puntualidad, 0) = 100  THEN 'excelente'
    WHEN COALESCE(c.pct_puntualidad, 0) >= 80  THEN 'bueno'
    ELSE 'regular'
  END AS calificacion
FROM calificado c
JOIN auth.users u ON u.id = c.user_id
LEFT JOIN credit.credit_profiles cp ON cp.user_id = c.user_id
ORDER BY ranking, u.email;
