import { DynamicModule, Global, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import { PG_POOL, PgService } from './pg.service';

export interface PgModuleOptions {
  /** Variable de entorno con el usuario de BD de ESTE servicio. */
  userEnv: string;
  passwordEnv: string;
}

/**
 * Cada servicio se conecta con su propio usuario de PostgreSQL, y ese usuario
 * sólo tiene GRANT sobre su schema (ver db/init/08-roles.sh).
 *
 * Aquí es donde el aislamiento deja de ser un diagrama: si auth-service
 * intentara leer wallet.wallets, el motor lo rechaza con 42501 sin importar lo
 * que diga el código.
 */
@Global()
@Module({})
export class PgModule {
  static forRoot(options: PgModuleOptions): DynamicModule {
    return {
      module: PgModule,
      imports: [ConfigModule],
      providers: [
        {
          provide: PG_POOL,
          inject: [ConfigService],
          useFactory: (config: ConfigService) =>
            new Pool({
              host: config.get<string>('POSTGRES_HOST', 'localhost'),
              port: config.get<number>('POSTGRES_PORT', 5432),
              database: config.get<string>('POSTGRES_DB', 'fintech'),
              user: config.getOrThrow<string>(options.userEnv),
              password: config.getOrThrow<string>(options.passwordEnv),
              max: config.get<number>('POSTGRES_POOL_MAX', 10),
              connectionTimeoutMillis: 5000,
              // Una query colgada esperando un lock muere con 57014 en vez de
              // agotar el pool y arrastrar al servicio entero.
              statement_timeout: 10000,
            }),
        },
        PgService,
      ],
      exports: [PgService],
    };
  }
}
