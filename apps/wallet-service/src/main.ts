import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { WALLET_QUEUE } from '@app/contracts';
import { validarEntorno } from '@app/common';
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
  });

  await app.startAllMicroservices();
  await app.listen(process.env.HEALTH_PORT ?? 3002);
  Logger.log(`wallet-service escuchando en la cola ${WALLET_QUEUE}`, 'Bootstrap');
}
bootstrap();
