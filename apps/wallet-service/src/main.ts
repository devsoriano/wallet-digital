import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { WALLET_QUEUE } from '@app/contracts';
import { RpcErrorFilter } from '@app/common';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.createMicroservice<MicroserviceOptions>(AppModule, {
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

  app.useGlobalFilters(new RpcErrorFilter());
  await app.listen();
  Logger.log(`wallet-service escuchando en la cola ${WALLET_QUEUE}`, 'Bootstrap');
}
bootstrap();
