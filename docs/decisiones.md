# Decisiones de diseño

Justificación del Ejercicio 1, incluyendo las consideraciones de seguridad que pide el enunciado. Cada decisión lleva su alternativa descartada: lo que no se hizo explica tanto como lo que se hizo.

## 1. Un schema por servicio, una sola instancia

Los tres servicios comparten instancia de PostgreSQL pero **no comparten datos**. Cada uno se conecta con su propio usuario, con `GRANT` sólo sobre su schema.

```sql
GRANT USAGE ON SCHEMA wallet TO wallet_svc;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA wallet TO wallet_svc;
-- wallet_svc no tiene ningún grant sobre credit ni sobre auth
```

Si `wallet_svc` intenta leer `credit.installments`, PostgreSQL responde `42501 insufficient_privilege`. La frontera la impone el motor, no la disciplina de quien escribe el repositorio. Hay 8 tests en `test/db/aislamiento.test.ts` que lo verifican.

**Alternativa descartada:** database-per-service puro. Es microservicios de libro, pero el Ejercicio 3 pide una función que mueva dinero entre dos wallets en una transacción ACID, y el Ejercicio 2 pide reportes que cruzan usuarios, wallets y créditos. Con bases separadas la función no puede existir tal como se especifica y los reportes dejan de ser un JOIN. Se habría roto la mitad del examen para satisfacer una restricción que nadie pidió.

**Cuándo cambiaría:** cuando un dominio necesite escalar o desplegarse por separado del resto. Cada servicio ya está aislado a nivel de permisos, así que mover un schema a su propia instancia es un cambio de cadena de conexión, no una
reescritura.

## 2. Separación entre datos personales y crediticios

El enunciado pide "usuarios con información personal y crediticia". Se parte en dos: la PII vive en `auth.users`, el perfil crediticio en `credit.credit_profiles`.

Un analista de riesgo necesita ver scores, ingresos y comportamiento de pago. No necesita ver números de documento, teléfonos ni fechas de nacimiento. Con los datos en la misma tabla, cualquier consulta de riesgo arrastra la PII y toda fuga de ese servicio la expone. Separados, `credit_svc` no tiene permiso para leer `auth` en absoluto.

## 3. El saldo es una columna, no un `SUM()`

`wallets.balance` está materializado. La alternativa —calcular el saldo sumando el historial en cada consulta— siempre es correcta pero se degrada linealmente con el volumen: una wallet con un millón de movimientos tarda un millón de filas en decir cuánto dinero tiene. El criterio de evaluación 5 pide estrategias para alto volumen.

El riesgo de materializar es la desincronización. Se cubre con tres capas:

| Capa                     | Qué protege                                             |
| ------------------------ | ------------------------------------------------------- |
| `CHECK (balance >= 0)`   | El motor no admite el estado inválido, pase lo que pase |
| `procesar_transaccion()` | Saldo y movimiento se escriben en la misma transacción  |
| `wallet.reconciliar()`   | Audita la desviación contra el `SUM()` del libro        |

`reconciliar()` es la parte que suele faltar: si materializas un valor derivado, debes poder demostrar en cualquier momento que sigue cuadrando. Devuelve las wallets desviadas; vacío significa que el libro y los saldos coinciden.

**Alternativa descartada:** ledger de partida doble. Es lo correcto en un sistema financiero de producción y sería la evolución natural de este diseño. Se descartó porque el examen pide "transacciones financieras" con depósitos, retiros y transferencias, y un ledger contable completo añade una capa de abstracción que el enunciado no evalúa.

## 4. Defensa en profundidad sobre el mismo invariante

El Ejercicio 3 pide una función que verifique balances **y** un trigger que impida retiros sin fondos. La redundancia es intencional y es la respuesta a "¿por qué las dos cosas?":

- **La función** es la puerta principal: valida antes de tocar nada, devuelve unerror limpio y controla el flujo.
- **El trigger** es la red de seguridad: tarde o temprano alguien inserta en `transactions` sin pasar por la función — un admin con `psql`, un script de migración, un servicio nuevo escrito con prisa. El dinero tiene que seguir cuadrando igual.
- **El `CHECK`** es el último recurso: aunque fallen las dos capas anteriores, el motor no admite un saldo negativo.

Los tests del trigger insertan por fuera de la función a propósito, porque es exactamente el escenario que justifica que exista.

## 5. Orden determinista de bloqueo

`procesar_transaccion` bloquea las wallets **por id ascendente**, no en el orden de los argumentos:

```sql
v_first  := LEAST(wallet_origen, wallet_destino);
v_second := GREATEST(wallet_origen, wallet_destino);
PERFORM 1 FROM wallet.wallets WHERE id = v_first  FOR UPDATE;
PERFORM 1 FROM wallet.wallets WHERE id = v_second FOR UPDATE;
```

Sin esto, dos transferencias cruzadas concurrentes se abrazan: T1 (A→B) bloquea A y pide B mientras T2 (B→A) bloquea B y pide A. PostgreSQL detecta el deadlock y aborta una. En desarrollo no se ve nunca; en producción aparece como transferencias que fallan al azar cuando sube el tráfico.

Son dos sentencias separadas a propósito: con un solo `WHERE id IN (...) ORDER BY id FOR UPDATE` el motor no garantiza el orden de adquisición de los locks y el deadlock vuelve.

El test de 100 transferencias cruzadas en paralelo es lo que fija este contrato. Verificado invirtiéndolo: con el orden mal, ese test falla con `40P01 deadlock detected` mientras los otros siete siguen pasando.

## 6. Identificadores: entero interno, UUID público

El examen fija la firma `procesar_transaccion(wallet_origen INTEGER, ...)`, así que `wallets.id` **tiene** que ser entero. Pero exponer enteros secuenciales en la API permite enumerar recursos ajenos: pides `/wallets/1/balance`, `/wallets/2/balance`, y vas leyendo saldos de otros. Es un IDOR de manual.

|                | Interno                            | Público          |
| -------------- | ---------------------------------- | ---------------- |
| `wallets`      | `id INTEGER` (PK, FKs, la función) | `public_id UUID` |
| `transactions` | `id BIGINT`                        | `public_id UUID` |
| `credit.*`     | `id INTEGER`                       | `public_id UUID` |
| `auth.users`   | `id UUID`                          | el mismo UUID    |

El entero es la llave real: más compacto en índices y FKs, y compatible con la firma exigida. El UUID es lo único que sale por la API. `auth.users` es la excepción y usa UUID como PK real: no participa en la firma del examen y sus filas son las más sensibles.

## 7. `NUMERIC`, nunca `FLOAT`

Todo importe es `NUMERIC(19,4)`. El punto flotante no puede representar 0.1 exactamente; en dinero eso es un bug con fecha de vencimiento, no una imprecisión aceptable. Cuatro decimales dejan margen para intereses y prorrateos sin perder centavos en el camino.

El mismo criterio aplica al plan de pagos: las primeras `n-1` cuotas llevan la cuota redondeada y **la última liquida el saldo exacto**. Sin eso, $1000 a 3 meses da tres cuotas de $333.33 que suman $999.99 y dejan un centavo huérfano.

## 8. El libro es inmutable

`wallet.transactions` sólo admite `INSERT`. `wallet_svc` no tiene `DELETE` sobre el schema. Un movimiento erróneo se corrige con un contra-movimiento, no borrándolo: así el historial sigue explicando cómo se llegó al saldo actual, que es justamente lo que se le pide a un sistema financiero cuando alguien pregunta.

## 9. Idempotencia como requisito de corrección

`transactions.idempotency_key` es `UNIQUE`. Los servicios se comunican por RabbitMQ, que entrega **al menos una vez**: si el broker reintenta un mensaje de depósito que ya se procesó, sin esta llave se duplica dinero.

```sql
INSERT INTO wallet.transactions (..., idempotency_key)
VALUES (..., $1)
ON CONFLICT (idempotency_key) DO NOTHING
RETURNING *;
```

Si no devuelve filas, la operación ya ocurrió: se busca la original y se responde con ella. En este diseño la idempotencia no es una casilla del checklist, es lo que impide que un reintento del broker cree dinero de la nada.

## 10. Errores con SQLSTATE propio

Las funciones no lanzan errores genéricos:

```sql
RAISE EXCEPTION 'Fondos insuficientes en wallet %', wallet_origen
  USING ERRCODE = 'WL001';
```

| Código  | Significado          | HTTP  |
| ------- | -------------------- | ----- |
| `WL001` | Fondos insuficientes | `422` |
| `WL002` | Monto no positivo    | `400` |
| `WL003` | Wallet inexistente   | `404` |
| `CR001` | Crédito no aprobado  | `409` |
| `CR002` | El plan ya existe    | `409` |
| `CR003` | Crédito inexistente  | `404` |

El driver entrega el código en `error.code` y un filtro de NestJS lo traduce. La regla de negocio se define una vez, en la base, y no se re-implementa en TypeScript. Un fallo con código es un diagnóstico; uno sin código es una adivinanza.

## 11. `reporting_svc`: la grieta deliberada

El Ejercicio 2 pide "balance por usuario mostrando todas sus wallets": un JOIN entre `auth.users` y `wallet.wallets`. Pero `wallet_svc` no tiene permisos sobre `auth`, justamente por diseño. La frontera que protege también estorba.

La salida no es romperla, es reconocer que **analítica y transaccional son casos de uso distintos**. `reporting_svc` tiene `SELECT` sobre los tres schemas y **ningún permiso de escritura en ninguno**. Es lo que hace un data warehouse: leer a través de dominios sin poder tocar nada.

Es la única excepción al aislamiento de la decisión 1, es de sólo lectura, y está verificada por tests que comprueban que no puede escribir.

## 12. Índices justificados uno por uno

Cada índice responde a una consulta concreta de esta aplicación. Un índice que nadie usa no es gratis: ocupa disco y encarece cada `INSERT`.

Dos que merecen explicación:

- `idx_tx_wallet_fecha (wallet_id, created_at DESC)` — el historial siempre se pide del más reciente al más viejo. El `DESC` evita que PostgreSQL ordene el resultado después de leerlo.
- `idx_cuotas_venc_estado ... WHERE status IN ('pending','overdue','partial')` — índice **parcial**. La morosidad sólo mira cuotas vivas; las pagadas son la mayoría del volumen histórico y no interesan para ese cálculo, así que se quedan fuera y el índice se mantiene pequeño.
