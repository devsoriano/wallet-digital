import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { AUTH_QUEUE } from '@app/contracts';
import { validarEntorno } from '@app/common';
import { AppModule } from './app.module';

async function bootstrap() {
  // Antes de nada: arrancar con un secreto de ejemplo es peor que no arrancar.
  validarEntorno();

  const url = process.env.RABBITMQ_URL ?? 'amqp://guest:guest@localhost:5672';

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
      urls: [url],
      queue: AUTH_QUEUE,
      queueOptions: { durable: true },

      // noAck:true — ack al entregar. Es lo correcto para request/response y no
      // un atajo:
      //
      // Con noAck:false, NestJS NO hace ack solo; espera que cada handler llame
      // a channel.ack(). Cualquier handler que se olvide deja el mensaje sin
      // confirmar, y al acumular prefetchCount RabbitMQ deja de entregar a ese
      // consumidor: el servicio se queda mudo para siempre.
      //
      // Y reencolar tampoco aportaría nada aquí: del otro lado hay un cliente
      // HTTP esperando la respuesta. Si este servicio muere a media petición,
      // ese cliente ya recibió su error y reintentará si quiere; reprocesar el
      // mensaje después respondería a una conexión que ya no existe.
      //
      // Los EVENTOS son otra historia: 'credit.approved' sí debe procesarse
      // aunque el servicio muera, y ahí el ack manual explícito es obligatorio.
      noAck: true,
      prefetchCount: 10,
    },
  });

  await app.startAllMicroservices();
  await app.listen(process.env.HEALTH_PORT ?? 3001);

  Logger.log(`auth-service escuchando en la cola ${AUTH_QUEUE}`, 'Bootstrap');
}
bootstrap();
