import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { AUTH_QUEUE } from '@app/contracts';
import { RpcErrorFilter } from '@app/common';
import { AppModule } from './app.module';

async function bootstrap() {
  const url = process.env.RABBITMQ_URL ?? 'amqp://guest:guest@localhost:5672';

  const app = await NestFactory.createMicroservice<MicroserviceOptions>(AppModule, {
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

  app.useGlobalFilters(new RpcErrorFilter());

  await app.listen();
  Logger.log(`auth-service escuchando en la cola ${AUTH_QUEUE}`, 'Bootstrap');
}
bootstrap();
