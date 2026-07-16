import { Injectable } from '@nestjs/common';
import { PgService } from '@app/database';
import { PublicUser, UserRole } from '@app/contracts';

/** Fila cruda de auth.users. Incluye el hash, así que nunca sale de este servicio. */
export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  first_name: string;
  last_name: string;
  role: UserRole;
  status: 'active' | 'suspended';
  created_at: Date;
}

/** Proyección de la fila a lo que la API puede devolver. Sin hash. */
export const toPublicUser = (row: UserRow): PublicUser => ({
  id: row.id,
  email: row.email,
  firstName: row.first_name,
  lastName: row.last_name,
  role: row.role,
  status: row.status,
  createdAt: row.created_at,
});

@Injectable()
export class UsersRepository {
  constructor(private readonly db: PgService) {}

  findByEmail(email: string): Promise<UserRow | null> {
    // Sin LOWER(): email es CITEXT, la comparación ya es case-insensitive y el
    // índice UNIQUE se usa tal cual.
    return this.db.queryOne<UserRow>('SELECT * FROM auth.users WHERE email = $1', [email]);
  }

  findById(id: string): Promise<UserRow | null> {
    return this.db.queryOne<UserRow>('SELECT * FROM auth.users WHERE id = $1', [id]);
  }

  async create(data: {
    email: string;
    passwordHash: string;
    firstName: string;
    lastName: string;
    documentType: string;
    documentNumber: string;
    phone?: string;
    birthDate?: string;
  }): Promise<UserRow> {
    const row = await this.db.queryOne<UserRow>(
      `INSERT INTO auth.users
         (email, password_hash, first_name, last_name, document_type, document_number, phone, birth_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        data.email,
        data.passwordHash,
        data.firstName,
        data.lastName,
        data.documentType,
        data.documentNumber,
        data.phone ?? null,
        data.birthDate ?? null,
      ],
    );
    return row!;
  }

  /**
   * El refresh token se guarda hasheado: si la tabla se filtra, los tokens no
   * son utilizables. Guardarlos —en vez de confiar sólo en la firma del JWT—
   * es lo que permite revocarlos.
   */
  async saveRefreshToken(userId: string, tokenHash: string, expiresAt: Date): Promise<void> {
    await this.db.query(
      `INSERT INTO auth.refresh_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)`,
      [userId, tokenHash, expiresAt],
    );
  }

  findValidRefreshToken(tokenHash: string): Promise<{ id: string; user_id: string } | null> {
    return this.db.queryOne(
      `SELECT id, user_id FROM auth.refresh_tokens
        WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()`,
      [tokenHash],
    );
  }

  async revokeRefreshToken(id: string): Promise<void> {
    await this.db.query(`UPDATE auth.refresh_tokens SET revoked_at = now() WHERE id = $1`, [id]);
  }

  async revokeAllForUser(userId: string): Promise<void> {
    await this.db.query(
      `UPDATE auth.refresh_tokens SET revoked_at = now()
        WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId],
    );
  }
}
