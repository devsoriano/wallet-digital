import { SkipThrottle } from '@nestjs/throttler';

/**
 * Deja sólo el límite general (100/min por IP) y salta los del login.
 *
 * Hace falta porque los throttlers declarados en ThrottlerModule.forRoot se
 * aplican a TODAS las rutas: sin esto, los límites de 5 intentos por 15 minutos
 * pensados para el login estrangulaban la API entera. Un usuario normal hacía
 * cinco peticiones y se quedaba fuera un cuarto de hora.
 *
 * Va en todo controlador que no sea el de autenticación.
 */
export const SoloLimiteGlobal = () =>
  SkipThrottle({ 'login-ip': true, 'login-email': true });
