import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { CREDIT_QUEUE } from '@app/contracts';
import { RpcErrorFilter } from '@app/common';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.createMicroservice<MicroserviceOptions>(AppModule, {
    transport: Transport.RMQ,
    options: {
      urls: [process.env.RABBITMQ_URL ?? 'amqp://guest:guest@localhost:5672'],
      queue: CREDIT_QUEUE,
      queueOptions: { durable: true },
      noAck: true,
      prefetchCount: 10,
    },
  });

  app.useGlobalFilters(new RpcErrorFilter());
  await app.listen();
  Logger.log(`credit-service escuchando en la cola ${CREDIT_QUEUE}`, 'Bootstrap');
}
bootstrap();
