# Wallet Digital + Sistema de Crédito

Prueba técnica backend: plataforma que combina wallet digital y sistema de
crédito, con PostgreSQL, funciones PL/pgSQL y API REST sobre microservicios
NestJS.

## Arranque

Requiere Docker. Nada más.

```bash
cp .env.example .env     # ajusta las contraseñas si quieres
npm install
npm run db:up
npm test
```

La base se construye sola: la imagen oficial de PostgreSQL ejecuta todo
`db/init/*.sql` en orden al primer arranque. No hay que restaurar ningún dump —
el SQL versionado **es** la fuente de verdad, y la base se deriva de él.

## Qué mirar

| | Dónde |
|---|---|
| Base de datos (UI web) | http://localhost:8080 — Adminer |
| Colas | http://localhost:15672 — RabbitMQ (`guest`/`guest`) |
| API | http://localhost:3000/docs — Swagger |

Credenciales de Adminer: sistema `PostgreSQL`, servidor `postgres`, usuario
`postgres`, contraseña `postgres_dev_only`, base `fintech`.

## Comandos

```bash
npm test              # toda la suite contra postgres real
npm run test:watch    # re-corre lo que tocas
npm test -- procesar  # filtra por nombre

npm run db:up         # levanta y espera a que postgres responda
npm run db:reset      # borra el volumen y reconstruye desde db/init
npm run db:psql       # consola SQL
npm run db:down       # baja los contenedores (los datos sobreviven)

npm run stack:up      # base + servicios compilados y arrancados
npm run stack:down    # para los servicios
npm run test:e2e      # e2e contra el stack real (requiere stack:up)
npm run test:all      # db y e2e, en serie

npm run postman       # regenera la colección desde el openapi del gateway
npm run postman:run   # la corre entera con newman
```

Los tests corren contra PostgreSQL real, no mocks. Si ves `ECONNREFUSED`, la
base no está arriba: `npm run db:up`.

## Entregables por ejercicio

| Ejercicio | Dónde |
|---|---|
| **1** — Modelado | `db/init/0[1-4]*.sql` · [docs/ER.md](docs/ER.md) · [docs/decisiones.md](docs/decisiones.md) |
| **2** — Consultas avanzadas | `db/queries/*.sql` + endpoints `/reports/*` |
| **3** — Funciones y triggers | `db/init/05-functions.sql` · `db/init/06-triggers.sql` |
| **4** — API REST | `apps/*` · Swagger en `/docs` · [postman/](postman/) |

## El flujo completo

```bash
# 1. Registro y wallet
POST /auth/register            -> tokens
POST /wallets                  -> wallet con saldo 0

# 2. Crédito
POST  /credits/applications                 -> pending
PATCH /credits/applications/:id/approve     -> [analyst] aprueba, genera cuotas
                                               y desembolsa a la wallet
GET   /wallets/:id/balance                  -> 5000.0000

# 3. Pago
GET  /credits/:id/installments   -> 12 cuotas, sistema francés
POST /credits/:id/payments       -> cobra de la wallet y marca la cuota
```

Aprobar cruza dos servicios: `credit-service` decide y `wallet-service` mueve el
dinero. Es una **saga**, no una transacción distribuida — cada servicio abre su
propia conexión a PostgreSQL, así que no hay un `BEGIN` que cubra a los dos. Si
el desembolso falla, la aprobación **no se revierte**: queda en
`approved_pending_disbursement` y se reintenta. Aprobar es una decisión de
negocio ya tomada; desembolsar es mecánica reintentable.

Para probar los endpoints de analista, promueve tu usuario:

```sql
UPDATE auth.users SET role = 'analyst' WHERE email = 'tu@correo.test';
```

Y vuelve a hacer login: el rol viaja dentro del JWT.

## Arquitectura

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

Los tres servicios comparten **instancia**, no **datos**: cada uno se conecta con
su propio usuario de PostgreSQL y sólo alcanza su schema. Si `wallet_svc` intenta
leer `credit`, el motor lo rechaza con `42501`. Hay tests que lo comprueban.

El razonamiento completo está en [docs/decisiones.md](docs/decisiones.md); el
diseño en [docs/superpowers/specs/](docs/superpowers/specs/).

## Probarlo a mano

```sql
-- Mueve dinero
SELECT wallet.procesar_transaccion(1, 2, 250.00, 'transfer');

-- Pide más de lo que hay: la función lo para
SELECT wallet.procesar_transaccion(1, 2, 999999.00, 'transfer');
-- ERROR: Fondos insuficientes en wallet 1 (WL001)

-- Sáltate la función: el trigger te para igual
INSERT INTO wallet.transactions (wallet_id, type, amount, balance_after)
VALUES (1, 'withdrawal', 999999.00, -999249.00);
-- ERROR: el movimiento deja saldo -999249.0000 (WL001)

-- Los saldos cuadran con el libro (vacío = todo bien)
SELECT * FROM wallet.reconciliar();
```

## Estado

**124 tests** en verde: 54 de la capa de datos, 70 e2e contra el stack real.

- [x] Esquema, roles y aislamiento por `GRANT`
- [x] Las 3 funciones del Ejercicio 3 + trigger + reconciliación
- [x] Seed de 6 meses con créditos en todos los estados
- [x] Los 4 reportes del Ejercicio 2
- [x] ER y decisiones de diseño
- [x] auth-service + gateway: JWT, roles, rate limiting en Redis
- [x] Swagger y colección Postman (26 peticiones, 37 aserciones, verificada con newman)
- [x] wallet-service: wallets, depósitos, retiros, transferencias e idempotencia
- [x] credit-service: solicitud, aprobación por rol, saga de desembolso, pago de cuotas
- [x] Los 4 reportes expuestos bajo rol analyst/admin
