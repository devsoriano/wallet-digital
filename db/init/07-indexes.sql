-- Índices. Criterio de evaluación 5: operaciones de alto volumen.
--
-- Cada índice existe por una consulta concreta de esta aplicación. Un índice
-- que nadie usa no es gratis: ocupa disco y encarece cada INSERT y UPDATE.

-- "mis wallets" y el reporte de balance por usuario.
CREATE INDEX idx_wallets_user ON wallet.wallets (user_id);

-- Historial de una wallet, que siempre se pide del más reciente al más viejo.
-- El DESC evita que postgres tenga que ordenar el resultado.
CREATE INDEX idx_tx_wallet_fecha ON wallet.transactions (wallet_id, created_at DESC);

-- Reporte 2: agrupa por mes y tipo sobre la tabla que más crece.
CREATE INDEX idx_tx_tipo_fecha ON wallet.transactions (type, created_at);

-- Búsqueda por public_id: es el identificador que entra por la API, así que
-- toda petición sobre una wallet pasa por aquí antes que por nada más.
-- (wallets.public_id y transactions.public_id ya tienen índice por su UNIQUE.)

CREATE INDEX idx_apps_user_estado ON credit.credit_applications (user_id, status);

CREATE INDEX idx_cuotas_credito ON credit.installments (credit_id, installment_number);

-- Índice parcial: la morosidad sólo mira cuotas vivas. Las pagadas son la
-- mayoría del volumen histórico y no interesan para este cálculo, así que se
-- quedan fuera del índice y lo mantienen pequeño.
CREATE INDEX idx_cuotas_venc_estado ON credit.installments (due_date, status)
  WHERE status IN ('pending', 'overdue', 'partial');

CREATE INDEX idx_pagos_credito ON credit.payments (credit_id, paid_at DESC);

-- Reporte 4: cruza pagos con cuotas por usuario.
CREATE INDEX idx_cuotas_estado_pago ON credit.installments (status, paid_at)
  WHERE status = 'paid';
