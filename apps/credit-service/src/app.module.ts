import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { PgModule } from '@app/database';
import { HealthModule } from '@app/common';
import { WALLET_QUEUE, WALLET_SERVICE } from '@app/contracts';
import { CreditController } from './credit/credit.controller';
import { CreditService } from './credit/credit.service';
import { CreditRepository } from './credit/credit.repository';
import { ReportsService } from './credit/reports.service';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    HealthModule,
    PgModule.forRoot({ userEnv: 'CREDIT_DB_USER', passwordEnv: 'CREDIT_DB_PASSWORD' }),
    // credit-service habla con wallet-service para desembolsar y cobrar cuotas.
    // No toca el schema wallet: no tiene permisos, y esa es la frontera.
    ClientsModule.registerAsync([
      {
        name: WALLET_SERVICE,
        imports: [ConfigModule],
        inject: [ConfigService],
        useFactory: (config: ConfigService) => ({
          transport: Transport.RMQ,
          options: {
            urls: [config.get<string>('RABBITMQ_URL', 'amqp://guest:guest@localhost:5672')],
            queue: WALLET_QUEUE,
            queueOptions: { durable: true },
          },
        }),
      },
    ]),
  ],
  controllers: [CreditController],
  providers: [CreditService, CreditRepository, ReportsService],
})
export class AppModule {}
