import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { WALLET_QUEUE } from '@app/contracts';
import { RpcErrorFilter, validarEntorno } from '@app/common';
import { AppModule } from './app.module';

async function bootstrap() {
  // Antes de nada: arrancar con un secreto de ejemplo es peor que no arrancar.
  validarEntorno();

  // App híbrida: escucha rabbit y además expone /health en un puerto interno.
  //
  // El puerto NO se publica en docker-compose, así que sigue sin ser accesible
  // desde fuera: sólo lo alcanza el healthcheck del propio contenedor. La regla
  // de "los servicios de dominio no exponen puerto al exterior" se mantiene.
  const app = await NestFactory.create(AppModule, { logger: ['log', 'error', 'warn'] });

  // Antes de connectMicroservice: inheritAppConfig hereda lo que esté
  // registrado en este punto.
  app.useGlobalFilters(new RpcErrorFilter());

  app.connectMicroservice<MicroserviceOptions>({
    transport: Transport.RMQ,
    options: {
      urls: [process.env.RABBITMQ_URL ?? 'amqp://guest:guest@localhost:5672'],
      queue: WALLET_QUEUE,
      queueOptions: { durable: true },
      // Ver la explicación en auth-service/src/main.ts: con noAck:false NestJS
      // no hace ack solo y el consumidor se bloquea al llegar a prefetchCount.
      noAck: true,
      prefetchCount: 10,
    },
  },
  // inheritAppConfig — sin esto, useGlobalFilters sólo cubre el contexto HTTP y
  // los handlers de rabbit se quedan sin filtro: los SQLSTATE de las funciones
  // PL/pgSQL pierden su código por el camino y 'fondos insuficientes' llega al
  // cliente como un 500 en vez de un 422.
  //
  // Es exactamente lo que ocurrió al convertir esto en app híbrida para el
  // healthcheck: un cambio de infraestructura rompió una regla de negocio, y sólo
  // lo cazó el e2e que exige el 422.
  { inheritAppConfig: true });

  await app.startAllMicroservices();
  await app.listen(process.env.HEALTH_PORT ?? 3002);
  Logger.log(`wallet-service escuchando en la cola ${WALLET_QUEUE}`, 'Bootstrap');
}
bootstrap();
