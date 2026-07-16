import { Module } from '@nestjs/common';
import { HealthController } from './health.controller';

/** PgModule es @Global, así que PgService ya está disponible aquí. */
@Module({ controllers: [HealthController] })
export class HealthModule {}
