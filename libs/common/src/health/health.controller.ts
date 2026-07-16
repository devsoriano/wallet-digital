import { Controller, Get } from '@nestjs/common';
import { PgService } from '@app/database';

/**
 * Health check con sustancia: consulta la base de datos de verdad.
 *
 * Un check que sólo devuelve 200 responde "el proceso arrancó", que es
 * exactamente lo que docker ya sabe. La pregunta útil es otra: "¿puede este
 * servicio hacer su trabajo?". Si perdió la conexión a postgres, el proceso
 * sigue vivo y absolutamente inútil — y un check trivial diría que va bien.
 */
@Controller('health')
export class HealthController {
  constructor(private readonly db: PgService) {}

  @Get()
  async check(): Promise<{ status: string; db: string }> {
    await this.db.query('SELECT 1');
    return { status: 'ok', db: 'ok' };
  }
}
