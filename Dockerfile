# Imagen común a los cuatro servicios. Cuál se arranca lo decide el ARG SERVICE.
#
# Un solo Dockerfile y no cuatro casi idénticos: comparten dependencias y
# proceso de build, y el monorepo compila los libs una vez para todos. Cuatro
# archivos con una línea distinta serían cuatro sitios donde olvidarse de
# actualizar algo.

# ---------- build ----------
FROM node:24-alpine AS builder

WORKDIR /app

# argon2 trae binding nativo: sin toolchain, npm ci falla compilándolo.
RUN apk add --no-cache python3 make g++

COPY package*.json ./
RUN npm ci

COPY tsconfig.json nest-cli.json ./
COPY libs ./libs
COPY apps ./apps

ARG SERVICE
RUN npx nest build ${SERVICE}

# ---------- runtime ----------
FROM node:24-alpine AS runtime

WORKDIR /app
ENV NODE_ENV=production

RUN apk add --no-cache python3 make g++ \
 && addgroup -S app && adduser -S app -G app

COPY package*.json ./
# Sin devDependencies: la imagen final no necesita jest, ts-jest ni el CLI de
# nest. Recorta la imagen y la superficie de ataque.
RUN npm ci --omit=dev && apk del python3 make g++ && npm cache clean --force

COPY --from=builder /app/dist ./dist

# credit-service lee los .sql de los reportes en tiempo de ejecución. Son un
# entregable del examen y viven fuera del bundle a propósito: se revisan como
# SQL, no como cadenas dentro de TypeScript.
COPY db/queries ./db/queries

# No corre como root: si alguien escapa del proceso, no es administrador del
# contenedor.
USER app

ARG SERVICE
ENV SERVICE=${SERVICE}

# Forma exec vía sh -c porque la ruta depende de una variable de entorno.
CMD ["sh", "-c", "node dist/apps/${SERVICE}/src/main.js"]
