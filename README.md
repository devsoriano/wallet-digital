# Wallet Digital + Sistema de Crédito

Prueba técnica backend: plataforma que combina wallet digital y sistema de crédito, con PostgreSQL, funciones PL/pgSQL y API REST sobre microservicios NestJS.

## Arranque

Requiere Docker. Nada más — ni Node, ni PostgreSQL, ni nada instalado en la máquina.

```bash
npm run setup        # genera el .env con secretos aleatorios
docker compose up -d
```

`npm run setup` existe porque «copia el ejemplo y acuérdate de cambiar el secreto» es una instrucción que nadie sigue: el aviso va en la misma línea del comando, así que copiar y pegar el bloque se lo salta. Aquí el camino fácil es también el correcto.

Si prefieres hacerlo a mano, `cp .env.example .env` y genera los valores con `openssl rand -hex 32`. Los servicios **se niegan a arrancar** con los valores de ejemplo: firmar tokens con un secreto publicado en el repositorio es peor que no arrancar.

Eso levanta los **8 contenedores**: los 4 microservicios, PostgreSQL, Redis, RabbitMQ y Adminer. Cuando `http://localhost:3000/docs` responde, el sistema
está listo.

La base se construye sola: la imagen oficial de PostgreSQL ejecuta todo `db/init/*.sql` en orden al primer arranque. No hay que restaurar ningún dump — el SQL versionado **es** la fuente de verdad, y la base se deriva de él.

Para correr los tests hace falta Node en la máquina (`npm install && npm run test:all`), porque el arnés de pruebas vive fuera de los contenedores y les habla por HTTP.

## Qué mirar

|               | Dónde                                                                        |
| ------------- | ---------------------------------------------------------------------------- |
| **API**       | http://localhost:3000/docs — Swagger: 24 endpoints, con sus códigos de error |
| Base de datos | http://localhost:8080 — Adminer                                              |
| Colas         | http://localhost:15672 — RabbitMQ (`guest`/`guest`)                          |

Credenciales de Adminer: sistema `PostgreSQL`, servidor `postgres`, usuario `postgres`, contraseña es la que se genere en POSTGRES_PASSWORD dentro del .env, base `fintech`.

## Comandos

```bash
docker compose up -d          # todo el stack
docker compose down           # parar (los datos sobreviven en el volumen)
docker compose down -v        # parar y borrar los datos
docker compose logs -f        # ver los logs

npm run test:db       # 54 tests de la capa de datos
npm run test:e2e      # 70 tests contra la API real
npm run test:all      # los dos, en serie
npm run db:psql       # consola SQL

npm run postman       # regenera la colección desde el openapi del gateway
npm run postman:run   # la corre entera con newman
```

Para desarrollar con recarga rápida, `npm run dev:up` deja la infra en Docker y los servicios en local: reconstruir una imagen por cada cambio sería insufrible.

Los tests corren contra PostgreSQL y la API reales, no mocks. Si ves `ECONNREFUSED`, el stack no está arriba: `docker compose up -d`.

## Entregables por ejercicio

| Ejercicio                    | Dónde                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------- |
| **1** — Modelado             | `db/init/0[1-4]*.sql` · [docs/ER.md](docs/ER.md) · [docs/decisiones.md](docs/decisiones.md) |
| **2** — Consultas avanzadas  | `db/queries/*.sql` + endpoints `/reports/*`                                                 |
| **3** — Funciones y triggers | `db/init/05-functions.sql` · `db/init/06-triggers.sql`                                      |
| **4** — API REST             | `apps/*` · Swagger en `/docs` · [postman/](postman/)                                        |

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

Aprobar cruza dos servicios: `credit-service` decide y `wallet-service` mueve el dinero. Es una **saga**, no una transacción distribuida — cada servicio abre su propia conexión a PostgreSQL, así que no hay un `BEGIN` que cubra a los dos. Si el desembolso falla, la aprobación **no se revierte**: queda en `approved_pending_disbursement` y se reintenta. Aprobar es una decisión de negocio ya tomada; desembolsar es mecánica reintentable.

### Usuarios de prueba

El seed trae 20 usuarios listos, todos con la contraseña `Password123!`:

| Email                    | Rol       | Para qué                         |
| ------------------------ | --------- | -------------------------------- |
| `user1@fintech.test`     | `admin`   | Aprobar créditos, ver reportes   |
| `user2@fintech.test`     | `analyst` | Aprobar créditos, ver reportes   |
| `user3..20@fintech.test` | `user`    | Solicitar créditos, mover dinero |

Todos vienen con 6 meses de movimientos y créditos en los 8 estados, así que los reportes tienen algo que enseñar desde el primer arranque.

El registro por API siempre crea rol `user`: mandar `"role"` en el cuerpo devuelve `400`. Promover a alguien es una operación administrativa, no de autoservicio.

## Arquitectura

Ocho contenedores, uno solo con puerto expuesto:

```
                    ┌──────────────┐
   cliente ────────▶│ api-gateway  │  :3000  JWT · rate limit · Swagger
                    └──────┬───────┘
                           │  RabbitMQ
          ┌────────────────┼────────────────┐
          ▼                ▼                ▼
   ┌────────────┐   ┌────────────┐   ┌────────────┐
   │auth-service│   │wallet-svc  │   │credit-svc  │
   └─────┬──────┘   └─────┬──────┘   └─────┬──────┘
         │ auth_svc       │ wallet_svc     │ credit_svc
         │ schema auth    │ schema wallet  │ schema credit
         └────────────────┼────────────────┘
                          ▼
                 ┌──────────────────┐      ┌─────────┐
                 │  postgres:16     │      │ redis:7 │
                 └──────────────────┘      └─────────┘
```

Los tres servicios de dominio **no exponen puerto**: sólo escuchan RabbitMQ. La
superficie de ataque es un único punto de entrada.

Los tres servicios comparten **instancia**, no **datos**: cada uno se conecta con su propio usuario de PostgreSQL y sólo alcanza su schema. Si `wallet_svc` intenta leer `credit`, el motor lo rechaza con `42501`. Hay tests que lo comprueban.

El razonamiento completo está en [docs/arquitectura.md](docs/arquitectura.md) y [docs/decisiones.md](docs/decisiones.md).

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

**191 tests** en verde: 63 unitarios, 55 de la capa de datos, 73 e2e contra el stack real.

Cobertura de la lógica de negocio: **95% statements, 89% branches, 97% lines** (`npm run test:cov`). Se mide sólo sobre los tres servicios de dominio: los tests de datos y e2e corren contra el código que vive **dentro de los contenedores**, otro proceso, y Jest no puede instrumentarlo. Medir el proyecto entero daría ~9% y sugeriría que no hay tests, cuando son precisamente los que más confianza dan.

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
