# Diagrama Entidad-Relación

Entregable del Ejercicio 1. Las decisiones detrás de este modelo están en [decisiones.md](decisiones.md).

## Vista general

Tres schemas, uno por servicio. Cada uno se conecta con su propio usuario de PostgreSQL y sólo alcanza el suyo.

```mermaid
erDiagram
    users ||--o{ refresh_tokens : "tiene"
    users ||--o| credit_profiles : "tiene perfil"
    users ||--o{ wallets : "posee"
    wallets ||--o{ transactions : "registra"
    users ||--o{ credit_applications : "solicita"
    credit_applications ||--o{ installments : "se divide en"
    credit_applications ||--o{ payments : "recibe"
    installments ||--o{ payments : "se salda con"

    users {
        uuid id PK
        citext email UK "case-insensitive"
        text password_hash "Argon2id"
        text first_name
        text last_name
        text document_type UK
        text document_number UK
        text phone
        date birth_date
        enum role "user|analyst|admin"
        enum status "active|suspended"
    }

    refresh_tokens {
        uuid id PK
        uuid user_id FK
        text token_hash UK "hasheado: si se filtra, no sirve"
        timestamptz expires_at
        timestamptz revoked_at "permite revocar"
    }

    wallets {
        int id PK "INTEGER: lo fija la firma del examen"
        uuid public_id UK "lo unico que sale por la API"
        uuid user_id "sin FK: otro schema"
        char currency "UK con user_id"
        numeric balance "19,4 - CHECK >= 0"
        enum status "active|frozen|closed"
    }

    transactions {
        bigint id PK
        uuid public_id UK
        int wallet_id FK
        int related_wallet_id FK "la contraparte"
        enum type "deposit|withdrawal|transfer_in|transfer_out"
        numeric amount "CHECK > 0"
        numeric balance_after "saldo tras el movimiento"
        enum status "pending|completed|failed|reversed"
        uuid idempotency_key UK "un reintento no duplica dinero"
        jsonb metadata
    }

    credit_profiles {
        uuid user_id PK "sin FK: otro schema"
        int score "CHECK 300-850"
        numeric monthly_income
        enum risk_level "low|medium|high"
    }

    credit_applications {
        int id PK
        uuid public_id UK
        uuid user_id "sin FK: otro schema"
        numeric requested_amount "CHECK > 0"
        numeric approved_amount
        int term_months "CHECK 1-120"
        numeric interest_rate "6,4"
        text purpose
        enum status "8 estados"
        uuid approved_by
        timestamptz approved_at
        text rejection_reason
    }

    installments {
        int id PK
        uuid public_id UK
        int credit_id FK
        int installment_number "UK con credit_id"
        date due_date
        numeric principal
        numeric interest
        numeric total_amount
        numeric paid_amount "CHECK <= total_amount"
        enum status "pending|paid|overdue|partial"
        timestamptz paid_at
    }

    payments {
        int id PK
        uuid public_id UK
        int credit_id FK
        int installment_id FK
        numeric amount "CHECK > 0"
        bigint wallet_transaction_id "referencia logica, sin FK"
        timestamptz paid_at
    }
```

## Reparto por schema

| Schema   | Tablas                                                               | Dueño            |
| -------- | -------------------------------------------------------------------- | ---------------- |
| `auth`   | `users`, `refresh_tokens`                                            | `auth-service`   |
| `wallet` | `wallets`, `transactions`                                            | `wallet-service` |
| `credit` | `credit_profiles`, `credit_applications`, `installments`, `payments` | `credit-service` |

## Las relaciones que no son FK

Tres relaciones del diagrama **no existen como `FOREIGN KEY`** en la base:

- `users → wallets`
- `users → credit_applications`, `users → credit_profiles`
- `payments → transactions`

Cruzan schemas, y cada schema pertenece a un servicio distinto con su propio usuario de base de datos. Una FK cross-schema ataría los dominios dentro del motor: `credit_svc` necesitaría permisos de lectura sobre `auth.users` para que PostgreSQL valide la referencia, y eso abre exactamente el acceso que la separación busca cerrar. Además haría imposible extraer un servicio a su propia instancia el día que el volumen lo pida.

La integridad la sostiene el flujo: el JWT ya prueba que el usuario existe antes de que la petición llegue al servicio. Es el mismo trato que se hace en cualquier arquitectura de microservicios — se cambia una garantía del motor por independencia de despliegue — sólo que aquí es explícito y está documentado.

Dentro de cada schema, en cambio, las FK son estrictas: `installments →  credit_applications` tiene `ON DELETE CASCADE`, y `transactions → wallets` no permite huérfanos.

## Invariantes que sostiene el motor

Lo que no depende de que el código de aplicación se porte bien:

| Invariante                                        | Cómo se garantiza                          |
| ------------------------------------------------- | ------------------------------------------ |
| Una wallet nunca queda en rojo                    | `CHECK (balance >= 0)` + trigger + función |
| No hay dos wallets de la misma moneda por usuario | `UNIQUE (user_id, currency)`               |
| Un reintento no duplica dinero                    | `UNIQUE (idempotency_key)`                 |
| No se cobra más que la cuota                      | `CHECK (paid_amount <= total_amount)`      |
| No hay cuotas repetidas en un crédito             | `UNIQUE (credit_id, installment_number)`   |
| Un crédito aprobado tiene monto aprobado          | `CHECK` sobre `status` y `approved_amount` |
| Ningún movimiento por importe cero o negativo     | `CHECK (amount > 0)`                       |
| El score está en rango                            | `CHECK (score BETWEEN 300 AND 850)`        |
