#!/usr/bin/env node
/**
 * Genera el .env con secretos aleatorios reales.
 *
 * Existe porque "copia el ejemplo y acuérdate de cambiar el secreto" es una
 * instrucción que la mitad de la gente no sigue —y con razón: el comentario va
 * en la misma línea del comando, así que copiar y pegar el bloque se salta el
 * aviso—. Generarlos aquí hace que el camino fácil sea también el correcto.
 *
 * No sobrescribe un .env existente: nadie quiere perder su configuración por
 * ejecutar el arranque dos veces.
 */
const { randomBytes } = require('crypto');
const { existsSync, writeFileSync } = require('fs');
const { join } = require('path');

const RAIZ = join(__dirname, '..');
const DESTINO = join(RAIZ, '.env');

if (existsSync(DESTINO)) {
  console.log('  .env ya existe, no se toca. Bórralo si quieres regenerarlo.');
  process.exit(0);
}

const secreto = (bytes = 16) => randomBytes(bytes).toString('hex');

const env = `# Generado por: npm run setup
# Secretos aleatorios de desarrollo. En producción vendrían de un gestor de
# secretos, no de un archivo.

POSTGRES_DB=fintech
POSTGRES_USER=postgres
POSTGRES_PASSWORD=${secreto()}

# Un usuario de base de datos por servicio: cada uno sólo alcanza su schema.
AUTH_DB_PASSWORD=${secreto()}
WALLET_DB_PASSWORD=${secreto()}
CREDIT_DB_PASSWORD=${secreto()}
REPORTING_DB_PASSWORD=${secreto()}

POSTGRES_HOST=localhost
POSTGRES_PORT=5432
AUTH_DB_USER=auth_svc
WALLET_DB_USER=wallet_svc
CREDIT_DB_USER=credit_svc
REPORTING_DB_USER=reporting_svc

RABBITMQ_URL=amqp://guest:guest@localhost:5672
REDIS_HOST=localhost
REDIS_PORT=6379
PORT=3000

# 32 bytes. Los servicios se niegan a arrancar si esto es un valor de ejemplo.
JWT_SECRET=${secreto(32)}
`;

writeFileSync(DESTINO, env);
console.log('  .env generado con secretos aleatorios');
