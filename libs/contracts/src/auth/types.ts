export type UserRole = 'user' | 'analyst' | 'admin';

/** Lo que viaja dentro del JWT. Nunca PII: sólo lo que autoriza. */
export interface JwtPayload {
  sub: string;
  email: string;
  role: UserRole;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

/** El usuario tal como sale por la API. Sin password_hash, obviamente. */
export interface PublicUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: UserRole;
  status: 'active' | 'suspended';
  createdAt: Date;
}

export interface AuthResponse {
  user: PublicUser;
  tokens: AuthTokens;
}
