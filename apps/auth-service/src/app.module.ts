import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PgModule } from '@app/database';
import { HealthModule } from '@app/common';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { UsersRepository } from './auth/users.repository';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    HealthModule,
    // auth_svc: sólo alcanza el schema auth. Si este servicio intentara leer
    // wallet, postgres lo rechaza con 42501.
    PgModule.forRoot({ userEnv: 'AUTH_DB_USER', passwordEnv: 'AUTH_DB_PASSWORD' }),
    JwtModule.register({}),
  ],
  controllers: [AuthController],
  providers: [AuthService, UsersRepository],
})
export class AppModule {}
