/** Valores del .env.example. Sirven para documentar, no para arrancar. */
const PLACEHOLDERS = ['change_me', 'genera_uno_con__openssl_rand_-hex_32'];

const LONGITUD_MINIMA_SECRETO = 32;

/**
 * Carga el .env antes de validar.
 *
 * Esta comprobación corre antes de que exista la app, así que ConfigModule
 * todavía no ha leído el .env: sin esto, en local abortaría el arranque
 * quejándose de un JWT_SECRET que está perfectamente definido en el archivo.
 *
 * En Docker no hace falta —las variables vienen del compose y ya están en
 * process.env—, por eso no se exige que el archivo exista. dotenv no pisa lo
 * que ya está definido, así que el entorno real siempre gana sobre el .env.
 */
function cargarDotenvSiHaceFalta(): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    require('dotenv').config();
  } catch {
    // Sin dotenv (imagen de producción) las variables vienen del entorno.
  }
}

/**
 * Aborta el arranque si la configuración no es utilizable.
 *
 * Existe porque el fallo silencioso es peor que el ruidoso: sin esta
 * comprobación, copiar el .env.example y arrancar levanta un sistema que firma
 * tokens con un secreto que está publicado en el repositorio. Todo responde 200,
 * nada falla, y cualquiera que lea el .env.example puede fabricarse un JWT de
 * administrador.
 *
 * Un arranque que se niega es una molestia de treinta segundos. Un arranque que
 * miente es un incidente.
 */
export function validarEntorno(): void {
  cargarDotenvSiHaceFalta();

  const secreto = process.env.JWT_SECRET;
  const problemas: string[] = [];

  if (!secreto) {
    problemas.push('JWT_SECRET no está definido.');
  } else if (PLACEHOLDERS.includes(secreto)) {
    problemas.push(
      'JWT_SECRET tiene el valor de ejemplo del .env.example, que es público. ' +
        'Cualquiera podría firmar tokens de administrador.',
    );
  } else if (secreto.length < LONGITUD_MINIMA_SECRETO) {
    problemas.push(
      `JWT_SECRET tiene ${secreto.length} caracteres; hacen falta al menos ${LONGITUD_MINIMA_SECRETO}. ` +
        'Un secreto corto es forzable por fuerza bruta.',
    );
  }

  for (const [clave, valor] of Object.entries(process.env)) {
    if (clave.endsWith('_PASSWORD') && valor && PLACEHOLDERS.includes(valor)) {
      problemas.push(`${clave} tiene el valor de ejemplo del .env.example.`);
    }
  }

  if (problemas.length === 0) return;

  // console.error y no el Logger de Nest: esto corre antes de que exista la app,
  // y el mensaje tiene que llegar aunque el arranque no haya avanzado nada.
  console.error('\n  No se puede arrancar con esta configuración:\n');
  problemas.forEach((p) => console.error(`   · ${p}`));
  console.error('\n  Genera valores reales:\n');
  console.error('   openssl rand -hex 32     # para JWT_SECRET');
  console.error('   openssl rand -hex 16     # para cada _PASSWORD\n');
  console.error('  O deja que el script lo haga por ti:  npm run setup\n');

  process.exit(1);
}
