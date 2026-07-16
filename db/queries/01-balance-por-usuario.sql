-- Ejercicio 2.1 — Reporte de balance por usuario mostrando todas sus wallets
--
-- Cruza auth y wallet, así que sólo lo puede correr reporting_svc: los usuarios
-- de servicio no alcanzan schemas ajenos. Ver el rol de sólo lectura en
-- 08-roles.sh.
--
-- LEFT JOIN a propósito: un usuario recién registrado sin wallets debe salir
-- con 0, no desaparecer del reporte.

SELECT
  u.id                                          AS user_id,
  u.email,
  u.first_name || ' ' || u.last_name            AS nombre,
  u.role,
  u.status                                      AS estado_usuario,
  COUNT(w.id)                                   AS total_wallets,
  COUNT(w.id) FILTER (WHERE w.status = 'active') AS wallets_activas,
  COUNT(w.id) FILTER (WHERE w.status = 'frozen') AS wallets_congeladas,

  -- FILTER es más legible que un CASE dentro del SUM y postgres lo optimiza
  -- igual: una sola pasada sobre la tabla para todas las agregaciones.
  COALESCE(SUM(w.balance), 0)                              AS balance_total,
  COALESCE(SUM(w.balance) FILTER (WHERE w.currency = 'USD'), 0) AS balance_usd,
  COALESCE(SUM(w.balance) FILTER (WHERE w.status = 'active'), 0) AS balance_disponible,

  COALESCE(MAX(w.balance), 0)                   AS wallet_mayor,
  MAX(w.updated_at)                             AS ultimo_movimiento
FROM auth.users u
LEFT JOIN wallet.wallets w ON w.user_id = u.id
GROUP BY u.id, u.email, u.first_name, u.last_name, u.role, u.status
ORDER BY balance_total DESC, u.email;
