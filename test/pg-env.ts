import { config } from 'dotenv';

// Las credenciales son la fuente de verdad del .env, no un literal en el test.
// Hardcodearlas fue lo que rompió la suite cuando `npm run setup` pasó a generar
// passwords aleatorias: los tests seguían intentando 'postgres_dev_only'. El
// fallback deja correr los tests si alguien no generó el .env todavía.
config();

const pw = (envVar: string, fallback: string): string => process.env[envVar] ?? fallback;

const PASSWORDS: Record<string, string> = {
  postgres: pw('POSTGRES_PASSWORD', 'postgres_dev_only'),
  auth_svc: pw('AUTH_DB_PASSWORD', 'auth_dev_only'),
  wallet_svc: pw('WALLET_DB_PASSWORD', 'wallet_dev_only'),
  credit_svc: pw('CREDIT_DB_PASSWORD', 'credit_dev_only'),
  reporting_svc: pw('REPORTING_DB_PASSWORD', 'reporting_dev_only'),
};

/** Config de conexión para un usuario de servicio, con la password del .env. */
export const pgConfig = (user: keyof typeof PASSWORDS | string) => ({
  host: process.env.POSTGRES_HOST ?? 'localhost',
  port: Number(process.env.POSTGRES_PORT ?? 5432),
  database: process.env.POSTGRES_DB ?? 'fintech',
  user,
  password: PASSWORDS[user] ?? `${user}_dev_only`,
});
