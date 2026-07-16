import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { PassportModule } from '@nestjs/passport';
import { ThrottlerModule } from '@nestjs/throttler';
import { ThrottlerStorageRedisService } from '@nest-lab/throttler-storage-redis';
import Redis from 'ioredis';
import {
  AUTH_QUEUE,
  AUTH_SERVICE,
  CREDIT_QUEUE,
  CREDIT_SERVICE,
  WALLET_QUEUE,
  WALLET_SERVICE,
} from '@app/contracts';
import { AuthController } from './auth/auth.controller';
import { WalletsController } from './wallet/wallets.controller';
import { TransactionsController } from './wallet/transactions.controller';
import { CreditsController } from './credit/credits.controller';
import { ReportsController } from './reports/reports.controller';
import { GatewayHealthController } from './common/health.controller';
import { JwtStrategy } from './common/jwt.strategy';
import { JwtAuthGuard } from './common/guards/jwt.guard';
import { RolesGuard } from './common/guards/roles.guard';
import { SmartThrottlerGuard } from './common/guards/throttler.guard';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PassportModule,

    ClientsModule.registerAsync([
      {
        name: AUTH_SERVICE,
        imports: [ConfigModule],
        inject: [ConfigService],
        useFactory: (config: ConfigService) => ({
          transport: Transport.RMQ,
          options: {
            urls: [config.get<string>('RABBITMQ_URL', 'amqp://guest:guest@localhost:5672')],
            queue: AUTH_QUEUE,
            queueOptions: { durable: true },
          },
        }),
      },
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
      {
        name: CREDIT_SERVICE,
        imports: [ConfigModule],
        inject: [ConfigService],
        useFactory: (config: ConfigService) => ({
          transport: Transport.RMQ,
          options: {
            urls: [config.get<string>('RABBITMQ_URL', 'amqp://guest:guest@localhost:5672')],
            queue: CREDIT_QUEUE,
            queueOptions: { durable: true },
          },
        }),
      },
    ]),

    // Rate limiting en Redis y no en memoria: con el límite en memoria, dos
    // réplicas del gateway dan al atacante el doble de intentos, y un reinicio
    // se los devuelve todos. El estado tiene que vivir fuera del proceso.
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        throttlers: [
          { name: 'default', ttl: 60_000, limit: 100 },
          // Dos ejes sobre el login: por IP y por cuenta atacada. Ver
          // SmartThrottlerGuard — con uno solo siempre queda una puerta.
          { name: 'login-ip', ttl: 15 * 60_000, limit: 5 },
          { name: 'login-email', ttl: 15 * 60_000, limit: 5 },
        ],
        storage: new ThrottlerStorageRedisService(
          new Redis({
            host: config.get<string>('REDIS_HOST', 'localhost'),
            port: config.get<number>('REDIS_PORT', 6379),
          }),
        ),
      }),
    }),
  ],
  controllers: [
    AuthController,
    WalletsController,
    TransactionsController,
    CreditsController,
    ReportsController,
    GatewayHealthController,
  ],
  providers: [
    JwtStrategy,
    // Orden importa: throttler primero (frena antes de gastar CPU en verificar
    // firmas), luego JWT, luego roles.
    { provide: APP_GUARD, useClass: SmartThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
