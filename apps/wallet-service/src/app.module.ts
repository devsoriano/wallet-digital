import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PgModule } from '@app/database';
import { HealthModule } from '@app/common';
import { WalletController } from './wallet/wallet.controller';
import { WalletService } from './wallet/wallet.service';
import { WalletRepository } from './wallet/wallet.repository';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    HealthModule,
    // wallet_svc: sólo el schema wallet, y sin DELETE — el libro es inmutable.
    PgModule.forRoot({ userEnv: 'WALLET_DB_USER', passwordEnv: 'WALLET_DB_PASSWORD' }),
  ],
  controllers: [WalletController],
  providers: [WalletService, WalletRepository],
})
export class AppModule {}
