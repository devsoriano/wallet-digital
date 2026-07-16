import { readFileSync } from 'fs';
import { join } from 'path';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RpcException } from '@nestjs/microservices';
import { Pool } from 'pg';
import { ReportName } from '@app/contracts';

/** Los 4 del ejercicio 2. El mapa es una lista blanca: el nombre viene de la URL. */
const REPORTES: Record<ReportName, string> = {
  'balance-por-usuario': '01-balance-por-usuario.sql',
  'transacciones-mensuales': '02-transacciones-mensuales.sql',
  'dashboard-creditos': '03-dashboard-creditos.sql',
  'comportamiento-crediticio': '04-comportamiento-crediticio.sql',
};

/**
 * Sirve los reportes del ejercicio 2 leyendo los .sql de db/queries.
 *
 * Usa su propio pool con el rol reporting_svc, no el de credit_svc: los
 * reportes cruzan auth, wallet y credit, y credit_svc no alcanza los otros dos
 * schemas —por diseño—. reporting_svc es de sólo lectura sobre los tres, que es
 * exactamente lo que hace un data warehouse: leer a través de dominios sin
 * poder escribir en ninguno.
 *
 * Que los SQL sean archivos y no cadenas embebidas tiene un motivo: son un
 * entregable del examen y se revisan por separado. Aquí sólo se ejecutan.
 */
@Injectable()
export class ReportsService {
  private readonly logger = new Logger(ReportsService.name);
  private readonly pool: Pool;
  private readonly cache = new Map<ReportName, string>();

  constructor(config: ConfigService) {
    this.pool = new Pool({
      host: config.get<string>('POSTGRES_HOST', 'localhost'),
      port: config.get<number>('POSTGRES_PORT', 5432),
      database: config.get<string>('POSTGRES_DB', 'fintech'),
      user: config.getOrThrow<string>('REPORTING_DB_USER'),
      password: config.getOrThrow<string>('REPORTING_DB_PASSWORD'),
      max: 4,
      // Los reportes agregan sobre todo el histórico: son lentos por
      // naturaleza. El tope evita que uno pesado deje colgado al servicio.
      statement_timeout: 30_000,
    });
  }

  async run(nombre: ReportName): Promise<unknown[]> {
    const archivo = REPORTES[nombre];

    // Lista blanca, no concatenación: el nombre llega de la URL y sin esto
    // sería una ruta que el cliente controla.
    if (!archivo) {
      throw new RpcException({ status: 404, message: `El reporte "${nombre}" no existe` });
    }

    const sql = this.cache.get(nombre) ?? readFileSync(join(process.cwd(), 'db', 'queries', archivo), 'utf8');
    this.cache.set(nombre, sql);

    const { rows } = await this.pool.query(sql);
    this.logger.log(`reporte ${nombre}: ${rows.length} filas`);
    return rows;
  }
}
