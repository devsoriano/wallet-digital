# Arquitectura

Documento de diseño del sistema: qué se construyó, por qué, y qué se descartó en el camino. Las decisiones puntuales de modelado están en [decisiones.md](decisiones.md); el modelo de datos, en [ER.md](ER.md).

## 1. Objetivo

Plataforma que combina wallet digital y sistema de crédito, resolviendo los cuatro ejercicios del examen: modelado de base de datos, consultas avanzadas, funciones y triggers en PL/pgSQL, y una API REST.

El examen permite cualquier lenguaje y exige PostgreSQL, Git y Postman. Añadimos por decisión propia: NestJS sobre TypeScript, arquitectura de microservicios y Docker para todo el stack.

### Criterios de evaluación declarados por el examen

Estos son los ejes contra los que se califica. Cada decisión de este documento se justifica contra uno de ellos:

1. Integridad referencial, manejo de transacciones, prevención de inconsistencias
2. Calidad del SQL: eficiencia, transacciones, características avanzadas
3. Funcionalidad: implementación correcta de los flujos financieros
4. Arquitectura API: diseño RESTful, manejo de estados, idempotencia
5. Rendimiento: operaciones de alto volumen, índices apropiados

## 2. Decisiones de arquitectura

Cinco decisiones que condicionan todo lo demás. Cada una lleva su justificación, la alternativa que se descartó y —donde aplica— la condición bajo la que habría que revisarla.

Se documentan las alternativas descartadas a propósito: una decisión sin su contexto se convierte, seis meses después, en una convención que nadie recuerda por qué existe y que el siguiente en llegar deshace sin saber qué rompe.

### 2.1 Una instancia PostgreSQL, un schema por servicio

**Decisión:** un solo contenedor PostgreSQL con schemas `auth`, `wallet` y `credit`. Cada microservicio se conecta con su propio usuario de base de datos, con `GRANT` únicamente sobre su schema.

**Por qué:** el Ejercicio 3 exige una función PL/pgSQL que mueva dinero entre dos wallets en una transacción ACID, y el Ejercicio 2 exige reportes que cruzan usuarios, wallets y créditos. Con database-per-service puro, esa función no puede existir tal como el examen la especifica y esos reportes dejan de ser un JOIN.

**Alternativa descartada:** database-per-service con sagas de compensación. Es microservicios de libro, pero rompe explícitamente los Ejercicios 2 y 3 para satisfacer una restricción que el examen nunca pidió.

**Qué hace real el aislamiento:** no la convención, sino el motor. Si `wallet_svc` intenta leer `credit.installments`, PostgreSQL lo rechaza. Los servicios comparten **instancia**, no **datos**, y cada uno es extraíble a su propia instancia cuando el volumen lo justifique.

### 2.2 TypeScript, no JavaScript puro

**Decisión:** TypeScript con `strict` activado.

**Por qué:** la inyección de dependencias de NestJS lee la metadata de tipos que emite el compilador de TypeScript (`emitDecoratorMetadata`). En JavaScript puro esa metadata no existe: haría falta `@Inject()` explícito en cada dependencia, Babel con decoradores legacy, y se pierde `class-validator` sobre los DTOs — justo el mecanismo con el que se cumple el requisito de "validación rigurosa de datos".

### 2.3 Driver `pg` + patrón repositorio, sin ORM

**Decisión:** `node-postgres` con SQL escrito a mano dentro de clases repositorio.

**Por qué:** el criterio de evaluación 2 califica el SQL, no el ORM. El esquema vive en `db/init/*.sql` como fuente de verdad, y un ORM que gestione sus propias migraciones crearía una segunda fuente de verdad compitiendo por el mismo esquema. Las funciones PL/pgSQL se invocan con `SELECT procesar_transaccion($1,$2,$3,$4)`. Las window functions del Ejercicio 2 se escriben a mano en cualquier caso.

**Alternativa descartada:** Prisma. Su `schema.prisma` quiere ser la fuente de verdad, las funciones y triggers viven fuera de su modelo, y todo lo avanzado termina en `$queryRaw`.

### 2.4 Gateway + 3 servicios + RabbitMQ + Redis

**Decisión:** siete contenedores. `api-gateway` es el único con puerto expuesto.

**Por qué:** el criterio 4 evalúa idempotencia, que solo se vuelve un problema real y demostrable cuando hay entrega at-least-once de por medio. Redis permite rate limiting que sobrevive al escalado horizontal del gateway.

### 2.5 Monorepo, no un repositorio por servicio

**Decisión:** un único repositorio Git, usando el modo monorepo nativo de NestJS
(`nest generate app`).

**Por qué:** microservicios es una propiedad de **despliegue**, no de control de versiones. Monolito y monorepo son cosas distintas: monolito es un proceso y un despliegue acoplados en runtime; monorepo es una decisión sobre dónde vive el código fuente. Los servicios siguen siendo independientes donde importa —proceso, Dockerfile, imagen, contenedor, escalado, usuario y schema de base de datos propios—. Se puede levantar `wallet-service` sin `credit-service`, escalarlo por separado y desplegar una versión nueva sin redesplegar los demás.

En este proyecto el polyrepo sería activamente peor por tres razones concretas:

1. `libs/contracts` (DTOs y message patterns compartidos) tendría que publicarse como paquete npm privado, versionarse y actualizarse en cuatro repos por cada cambio de contrato.
2. El evaluador tendría que clonar cuatro repos en orden, más un quinto de infraestructura para el `docker-compose.yml`, y garantizar versiones compatibles entre ellos. "Clona y corre un comando" se convierte en una página de instrucciones.
3. El beneficio del polyrepo —autonomía de equipos distintos, cadencias de release propias, permisos granulares— no aplica a un equipo de una persona con contratos que evolucionan juntos.

**Cuándo cambiaría la decisión:** equipos separados por dominio, con ciclos de release independientes y necesidad de permisos granulares por servicio. Ahí el costo de coordinación del monorepo empieza a superar su beneficio.

## 3. Topología

```
                    ┌──────────────┐
   cliente ────────▶│ api-gateway  │  :3000  JWT · rate limit · Swagger
                    └──────┬───────┘
                           │  RabbitMQ (RPC + eventos)
          ┌────────────────┼────────────────┐
          ▼                ▼                ▼
   ┌────────────┐   ┌────────────┐   ┌────────────┐
   │auth-service│   │wallet-svc  │   │credit-svc  │
   └─────┬──────┘   └─────┬──────┘   └─────┬──────┘
         │ schema auth    │ schema wallet  │ schema credit
         └────────────────┼────────────────┘
                          ▼
                 ┌──────────────────┐      ┌─────────┐
                 │  postgres:16     │      │ redis:7 │
                 └──────────────────┘      └─────────┘
```

Los tres servicios de dominio no exponen HTTP: solo escuchan RabbitMQ. La superficie de ataque se reduce a un único punto de entrada.

### Estructura del repositorio

Monorepo nativo de NestJS (`nest generate app`), sin Nx: menos configuración que justificar.

```
apps/{api-gateway,auth-service,wallet-service,credit-service}/
libs/
  contracts/    DTOs y message patterns compartidos
  database/     pool de pg, repositorio base, gestión de transacciones
  common/       filtro de excepciones, interceptores, logger
db/
  init/         01-schemas · 02-auth · 03-wallet · 04-credit
                05-functions · 06-triggers · 07-indexes · 08-seed
  queries/      Ejercicio 2: los cuatro reportes
docker-compose.yml · postman/ · docs/
```

### Docker: el SQL construye la base, no al revés

El script SQL es código fuente versionado. La imagen oficial de PostgreSQL ejecuta en orden alfabético todo `.sql` que encuentre en `/docker-entrypoint-initdb.d/` la primera vez que arranca contra un volumen vacío.

```yaml
postgres:
  image: postgres:16-alpine
  volumes:
    - ./db/init:/docker-entrypoint-initdb.d:ro # el SQL construye la BD
    - pgdata:/var/lib/postgresql/data # named volume: los datos persisten
```

El entregable del Ejercicio 1 existe antes de correr nada. `pg_dump` queda como herramienta de verificación y respaldo de datos, no como origen del entregable. El named volume sobrevive a `docker compose down`; solo se destruye con `down -v`.

## 4. Modelo de datos

### `auth` — identidad y PII

- `users`: uuid, email (`citext`, único), `password_hash` (Argon2id), nombre, tipo y número de documento, teléfono, fecha de nacimiento, rol (`user|analyst|admin`), estado (`active|suspended`), timestamps.
- `refresh_tokens`: token hasheado, expiración, revocación.

### `wallet` — el dinero

- `wallets`: `user_id`, `currency`, `balance NUMERIC(19,4)`, estado
  (`active|frozen|closed`). `UNIQUE(user_id, currency)`. `CHECK (balance >= 0)`.
- `transactions`: libro **inmutable**. Tipo
  (`deposit|withdrawal|transfer_in|transfer_out`), `amount`, `balance_after`,
  estado, `idempotency_key` (único), `related_wallet_id`, `metadata jsonb`.

### `credit`

- `credit_profiles`: `user_id`, score, ingresos mensuales, nivel de riesgo.
- `credit_applications`: monto solicitado, plazo, propósito, estado
  (`pending|under_review|approved|rejected|approved_pending_disbursement|disbursed|active|paid|defaulted`), tasa, monto aprobado, `approved_by`, motivo de rechazo.
- `installments`: número de cuota, vencimiento, capital, interés, total,pagado, estado (`pending|paid|overdue|partial`).
- `payments`: monto, cuota, `wallet_transaction_id`, fecha.

### Estrategia de identificadores

El examen fija la firma `procesar_transaccion(wallet_origen INTEGER, ...`, lo que obliga a que `wallets.id` sea entero. Pero exponer enteros secuenciales en la API permite enumerar recursos ajenos (IDOR). Se resuelve con doble identificador:

| Tabla                 | Interno                                                      | Expuesto en API         |
| --------------------- | ------------------------------------------------------------ | ----------------------- |
| `auth.users`          | `id UUID`                                                    | el mismo UUID           |
| `wallet.wallets`      | `id INTEGER GENERATED ALWAYS AS IDENTITY` (PK, FKs, función) | `public_id UUID UNIQUE` |
| `wallet.transactions` | `id BIGINT IDENTITY`                                         | `public_id UUID UNIQUE` |
| `credit.*`            | `id INTEGER IDENTITY`                                        | `public_id UUID UNIQUE` |

El entero es la llave real: más compacto en índices y FKs, y compatible con la firma exigida. El UUID es la superficie pública: no enumerable y estable. Las rutas (`/wallets/:id/balance`) resuelven `public_id → id` en el repositorio, y ninguna respuesta de la API filtra el entero.

`auth.users` es la excepción: usa UUID como PK real porque no participa en la firma del examen y sus filas son las más sensibles.

### Separación PII / crediticio

El examen pide "usuarios con información personal y crediticia". Se parte deliberadamente en dos: la PII vive en `auth`, el perfil crediticio en `credit`. Un analista de riesgo puede consultar scores sin acceder a números de documento. Es la justificación de seguridad que pide el Ejercicio 1.

### Balance materializado

`wallets.balance` es una columna, no un `SUM()` sobre el historial. Un `SUM()` siempre es correcto pero se degrada linealmente con el volumen, y el criterio 5 evalúa operaciones de alto volumen.

El riesgo de desincronización se cubre con tres capas:

1. `CHECK (balance >= 0)` — el motor no admite el estado inválido.
2. Toda escritura pasa por la función PL/pgSQL: saldo y transacción se actualizan en la misma transacción.
3. `wallet.reconciliar()` compara la columna contra el `SUM()` del libro y reporta desviaciones.

## 5. Capa PL/pgSQL

### 5.1 Defensa en profundidad

El examen pide una función que verifique balances **y** un trigger que impida retiros sin fondos. La aparente redundancia es intencional:

| Capa                             | Dónde                   | Qué protege                                     |
| -------------------------------- | ----------------------- | ----------------------------------------------- |
| `procesar_transaccion()`         | Puerta principal        | Valida temprano, error limpio, control de flujo |
| `verificar_fondos_suficientes()` | Trigger `BEFORE INSERT` | Inserciones que evitan la función               |
| `CHECK (balance >= 0)`           | Constraint              | El estado inválido es imposible                 |

El trigger existe porque un admin con `psql`, un script de migración o un bug futuro insertarán en `transactions` sin pasar por la función, y el dinero debe seguir cuadrando.

### 5.2 `procesar_transaccion` y el orden de bloqueo

Firma exigida por el examen:

```sql
CREATE OR REPLACE FUNCTION procesar_transaccion(
  wallet_origen INTEGER, wallet_destino INTEGER, monto DECIMAL, tipo VARCHAR
) RETURNS BOOLEAN
```

**El deadlock:** bloquear las wallets en el orden de los argumentos produce abrazo mortal bajo concurrencia. T1 (A→B) bloquea A y pide B; T2 (B→A) bloquea B y pide A. PostgreSQL detecta el deadlock y aborta una: las transferencias fallan de forma aleatoria e irreproducible bajo carga.

**La solución:** bloquear siempre en orden de id ascendente, sin importar el rol de cada wallet.

```sql
v_first  := LEAST(wallet_origen, wallet_destino);
v_second := GREATEST(wallet_origen, wallet_destino);

PERFORM 1 FROM wallet.wallets WHERE id = v_first  FOR UPDATE;
PERFORM 1 FROM wallet.wallets WHERE id = v_second FOR UPDATE;
```

Dos sentencias separadas, no `WHERE id IN (...) ORDER BY id FOR UPDATE`: con un solo statement PostgreSQL no garantiza el orden de adquisición de locks.

`LEAST`/`GREATEST` ignoran `NULL`, lo que cubre depósito (`wallet_origen IS NULL`) y retiro (`wallet_destino IS NULL`) sin ramas adicionales; el caso de una sola wallet se maneja con una guarda explícita para no bloquear dos veces la misma fila.

Se valida `monto > 0` antes de cualquier bloqueo.

### 5.3 `generar_plan_pagos` y el residuo de redondeo

Sistema francés, cuota fija:

```
cuota = P · i / (1 − (1+i)^−n)
```

**El centavo perdido:** $1,000 a 3 meses da $333.33 por cuota; tres cuotas suman $999.99. Ese centavo es un descuadre contable real. Las primeras `n-1` cuotas llevan la cuota redondeada y **la última absorbe el residuo**, calculada como el saldo pendiente exacto.

Todo en `NUMERIC`. Nunca `FLOAT`.

### 5.4 Errores con SQLSTATE propio

Las funciones no lanzan errores genéricos:

```sql
RAISE EXCEPTION 'Fondos insuficientes en wallet %', wallet_origen
  USING ERRCODE = 'WL001';
```

El driver `pg` entrega el código en `error.code` y un exception filter de NestJS lo traduce al HTTP correcto. La regla de negocio se define una vez, en la base, y no se re-implementa en TypeScript.

## 6. Reportes (Ejercicio 2)

### El rol `reporting_svc`

Consecuencia directa de la separación por schemas: "balance por usuario mostrando todas sus wallets" es un JOIN entre `auth.users` y `wallet.wallets`, pero `wallet_svc` no tiene permisos sobre `auth`.

La salida no es romper la frontera sino reconocer que analítica y transaccional son casos de uso distintos: un rol `reporting_svc` de **solo lectura** con `SELECT` sobre los tres schemas. Es lo que hace un data warehouse: leer a través de dominios sin poder escribir en ninguno.

Los reportes viven en `db/queries/*.sql` y se exponen bajo rol `analyst`/`admin`.

### Los cuatro

1. **Balance por usuario** — JOIN + agregación con `FILTER (WHERE currency = ...)`.
2. **Crecimiento mensual por tipo** — `date_trunc('month', ...)` + `LAG(volumen) OVER (PARTITION BY tipo ORDER BY mes)`, con el delta protegido por `NULLIF(..., 0)` contra división por cero en el primer mes.
3. **Dashboard de créditos** — CTE + `COUNT(*) FILTER (WHERE ...)` para montos por estado y porcentaje de morosidad en una sola pasada.
4. **Mejor comportamiento crediticio** — `RANK()`/`NTILE()` sobre pagos puntuales y créditos aprobados.

### El seed no es accesorio

El reporte 2 compara cada mes contra el anterior. Con datos de un solo día devuelve una fila y `LAG()` nulo: el ejercicio se ve roto aunque el SQL sea correcto.

El seed genera ~6 meses de historia, volúmenes variables, créditos en todos los estados (morosos incluidos) y usuarios con distinto comportamiento de pago.

## 7. API

```
POST   /auth/register · /auth/login · /auth/refresh      GET /auth/me
POST   /wallets              GET /wallets · /wallets/:id/balance
                             GET /wallets/:id/transactions   (paginado)
POST   /transactions/deposit · /withdraw · /transfer     [Idempotency-Key]
POST   /credits/applications                GET /credits/applications/:id
PATCH  /credits/applications/:id/approve · /reject       [analyst|admin]
GET    /credits/:id/installments            POST /credits/:id/payments
GET    /reports/*                                        [analyst|admin]
```

### Códigos HTTP

| Situación                        | Código | Criterio                               |
| -------------------------------- | ------ | -------------------------------------- |
| Campo ausente, monto no numérico | `400`  | Sintaxis: la petición no se entiende   |
| Fondos insuficientes             | `422`  | Semántica: se entiende pero no procede |
| Aprobar un crédito ya aprobado   | `409`  | Conflicto de estado                    |
| `Idempotency-Key` repetida       | `200`  | Devuelve el original, no duplica       |
| Token ausente o inválido         | `401`  |                                        |
| Rol insuficiente                 | `403`  |                                        |
| Rate limit excedido              | `429`  |                                        |

La distinción `400` / `422` separa sintaxis de semántica.

### Idempotencia

RabbitMQ entrega at-least-once: un reintento de un depósito ya procesado duplicaría dinero. La idempotencia es requisito de corrección, no adorno del checklist.

```sql
INSERT INTO wallet.transactions (..., idempotency_key)
VALUES (..., $1)
ON CONFLICT (idempotency_key) DO NOTHING
RETURNING *;
```

Si no retorna filas, se hace `SELECT` del original y se devuelve con `200`. El cliente envía `Idempotency-Key: <uuid>` en los `POST` que mueven dinero.

### Flujo cross-service: aprobación de crédito

```
credit-svc: aprueba + generar_plan_pagos()     ← ACID dentro de schema credit
     │ RPC (idempotency_key = credit_id)
     ▼
wallet-svc: deposita el desembolso             ← ACID dentro de schema wallet
     │
     ▼
credit-svc: status → disbursed
```

Si el desembolso falla **no se revierte la aprobación**: el estado queda en
`approved_pending_disbursement` y se reintenta. Aprobar es una decisión de negocio ya tomada; desembolsar es mecánica reintentable. Con `idempotency_key = credit_id`, el reintento nunca desembolsa dos veces.

**Esto es una saga, no una transacción distribuida.** Aunque ambos schemas viven en la misma instancia, cada servicio abre su propia conexión. Podría forzarse con `PREPARE TRANSACTION` (2PC), pero deja transacciones preparadas colgadas si un servicio muere y bloquea recursos indefinidamente. ACID donde el dinero se mueve dentro de un dominio; saga con reintento idempotente donde cruza dominios.

## 8. Seguridad

- **Argon2id** para contraseñas: ganador del Password Hashing Competition y recomendación actual de OWASP.
- **JWT de acceso corto (15 min) + refresh rotativo (7 días)** almacenado hasheado, para permitir revocación.
- **Guard de roles** por decorador `@Roles()`.
- **Rate limiting en Redis**, diferenciado por superficie de ataque:
  - `/auth/login`: 5 intentos / 15 min por IP **+ email** — el componente `email` frena el credential stuffing distribuido, donde cada intento llega de una IP distinta.
  - `/transactions/*`: límite estricto por usuario autenticado.
  - Resto: 100/min por IP.
- Helmet, CORS cerrado.
- Secretos solo por entorno, con `.env.example` versionado.
- Logging: nunca PII, nunca tokens, nunca montos junto a identificadores.

## 9. Testing

TDD: cada función PL/pgSQL se escribe después de su test. Objetivo de cobertura 80%.

- **Unit** (Jest): servicios con repositorios mockeados.
- **Integración** (Testcontainers): repositorios contra un PostgreSQL real y efímero, levantado con los scripts de `db/init`. Se prueba el SQL real — triggers, constraints, funciones — no un mock.
- **E2E** (supertest): contra el gateway.

**Test de concurrencia:** 100 transferencias cruzadas en paralelo; la suma total de dinero del sistema debe ser idéntica a la inicial. Si el orden de bloqueo de 5.2 estuviera mal, este test falla. Es la evidencia de que el diseño aguanta.

## 10. Entregables

| Ejercicio     | Artefacto                                                            |
| ------------- | -------------------------------------------------------------------- |
| 1 — Modelado  | `db/init/01-04*.sql` · `docs/ER.md` (Mermaid) · `docs/decisiones.md` |
| 2 — Consultas | `db/queries/*.sql` + endpoints `/reports`                            |
| 3 — Funciones | `db/init/05-functions.sql` · `06-triggers.sql` + tests               |
| 4 — API       | `apps/*` · Swagger en `/docs` · `postman/collection.json`            |

La colección de Postman se genera desde el OpenAPI de Swagger, con scripts que capturan el JWT del login y lo propagan automáticamente.

## 11. Orden de construcción

El sistema no se construyó en el orden en que el enunciado numera los ejercicios, y la diferencia no es capricho: **cada capa se levantó sobre otra ya verificada**.

Las funciones PL/pgSQL van antes que la API porque la API las consume: escribir los endpoints primero significaría probarlos contra una lógica de negocio que aún no existe, y descubrir en el último momento que la firma que fija el examen no encaja. Los reportes van después del seed porque un reporte sin datos con la forma correcta no se puede verificar — el de crecimiento mensual, sin varios meses de historia, devuelve una fila y `NULL`, y parece roto aunque el SQL sea perfecto.

| Orden | Capa                                         | Cómo se supo que estaba lista                             |
| ----- | -------------------------------------------- | --------------------------------------------------------- |
| 1     | Infraestructura: compose, monorepo           | Los contenedores arrancan sanos                           |
| 2     | **Ej. 1** — esquema, roles, `GRANT`, índices | `wallet_svc` recibe `42501` al leer `credit`              |
| 3     | **Ej. 3** — funciones y triggers             | 100 transferencias cruzadas en paralelo: el dinero cuadra |
| 4     | Seed de 6 meses                              | Créditos en los 8 estados, morosos incluidos              |
| 5     | **Ej. 2** — los cuatro reportes              | Cada uno devuelve filas con sentido sobre el seed         |
| 6     | auth-service + gateway                       | Corte vertical: registro → login → `/auth/me`             |
| 7     | wallet-service                               | Transferencia end-to-end, con idempotencia                |
| 8     | credit-service + saga                        | Aprobar genera plan y acredita la wallet                  |
| 9     | Transversales: rate limit, SQLSTATE→HTTP     | Fondos insuficientes responde `422`, no `500`             |
| 10    | Entregables: Postman, Swagger, docs          | Se clona y arranca con un comando                         |

La columna de la derecha es lo que importa: cada capa cerró con una **comprobación ejecutable**, no con una revisión visual. Es lo que permitió que un bug del orden de bloqueo apareciera en un test de concurrencia y no un viernes en producción.

## 12. Fuera de alcance

Declarado explícitamente para evitar deriva:

- Frontend de cualquier tipo.
- Pasarelas de pago o integraciones bancarias reales: los depósitos se simulan.
- Multi-moneda con conversión: el esquema soporta `currency`, pero no hay tasas de cambio.
- Kubernetes, CI/CD, despliegue en la nube. Docker Compose es el objetivo.
- Motor de scoring crediticio real: el score es un dato del seed, no algo calculado
  desde el comportamiento.
- Double-entry ledger contable. El libro `transactions` con `balance_after` cubre el requisito del examen; un ledger de partida doble sería lo correcto en un sistema real de producción, y se menciona en `docs/decisiones.md` como evolución natural.
