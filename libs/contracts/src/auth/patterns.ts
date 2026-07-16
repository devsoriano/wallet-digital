/**
 * Patrones de mensaje del auth-service.
 *
 * El gateway y el servicio acuerdan estas cadenas. Viven en una lib compartida
 * y no duplicadas en cada app: un cambio de contrato es un solo commit atómico,
 * que es exactamente el argumento del monorepo. En cuatro repos esto sería un
 * paquete npm publicado y cuatro despliegues coordinados a mano.
 */
export const AUTH_PATTERNS = {
  REGISTER: 'auth.register',
  LOGIN: 'auth.login',
  REFRESH: 'auth.refresh',
  LOGOUT: 'auth.logout',
  FIND_BY_ID: 'auth.find_by_id',
} as const;

export const AUTH_SERVICE = 'AUTH_SERVICE';
export const AUTH_QUEUE = 'auth_queue';
