import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'isPublic';

/**
 * El guard de JWT es global: por defecto TODO exige token. Abrir una ruta es un
 * acto explícito y visible en el código, no un olvido. El fallo inseguro sería
 * lo contrario: proteger ruta por ruta y que alguien olvide una.
 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
