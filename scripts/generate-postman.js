#!/usr/bin/env node
/**
 * Genera la colección de Postman desde el OpenAPI que expone el gateway.
 *
 * Se genera, no se escribe a mano, por una razón práctica: una colección
 * escrita a mano se desincroniza del código en cuanto alguien añade un endpoint,
 * y nadie se entera hasta que el evaluador la abre y no funciona. Aquí la fuente
 * de verdad son los decoradores @ApiProperty de los DTOs.
 *
 * Lo que el conversor no sabe hacer y se añade aquí:
 *   - capturar el JWT del login y propagarlo solo
 *   - datos de ejemplo únicos, para que "Registro" se pueda correr dos veces
 *   - tests por request, para que la colección sea ejecutable con newman
 *
 * Uso:  node scripts/generate-postman.js
 */
const fs = require('fs');
const path = require('path');
const converter = require('openapi-to-postmanv2');

const RAIZ = path.join(__dirname, '..');
const OPENAPI = path.join(RAIZ, 'docs', 'openapi.json');
const SALIDA = path.join(RAIZ, 'postman', 'fintech.postman_collection.json');
const ENTORNO = path.join(RAIZ, 'postman', 'fintech.postman_environment.json');

/** Tests por operationId. La clave es el `name` que genera el conversor. */
const TESTS = {
  'POST /auth/register': `
pm.test("201 Created", () => pm.response.to.have.status(201));
pm.test("devuelve tokens", () => {
  const b = pm.response.json();
  pm.expect(b.tokens.accessToken).to.be.a("string");
  pm.expect(b.tokens.refreshToken).to.be.a("string");
});
pm.test("no filtra el hash de la contraseña", () => {
  pm.expect(pm.response.text()).to.not.include("argon2");
  pm.expect(pm.response.text()).to.not.include("password_hash");
});
// El token queda disponible para el resto de la colección.
const b = pm.response.json();
pm.environment.set("accessToken", b.tokens.accessToken);
pm.environment.set("refreshToken", b.tokens.refreshToken);
pm.environment.set("userId", b.user.id);
`,
  'POST /auth/login': `
pm.test("200 OK", () => pm.response.to.have.status(200));
pm.test("devuelve un access token", () => {
  pm.expect(pm.response.json().tokens.accessToken).to.be.a("string");
});
const b = pm.response.json();
pm.environment.set("accessToken", b.tokens.accessToken);
pm.environment.set("refreshToken", b.tokens.refreshToken);
`,
  'POST /auth/refresh': `
pm.test("200 OK", () => pm.response.to.have.status(200));
pm.test("emite un access nuevo", () => {
  pm.expect(pm.response.json().accessToken).to.be.a("string");
});
// El refresh es rotativo: el token viejo ya no sirve, hay que guardar el nuevo.
const b = pm.response.json();
pm.environment.set("accessToken", b.accessToken);
pm.environment.set("refreshToken", b.refreshToken);
`,
  'GET /auth/me': `
pm.test("200 OK", () => pm.response.to.have.status(200));
pm.test("es el usuario del token", () => {
  pm.expect(pm.response.json().id).to.eql(pm.environment.get("userId"));
});
`,
  'POST /auth/logout': `
pm.test("200 OK", () => pm.response.to.have.status(200));
`,
};

/**
 * Cada corrida registra un email y documento nuevos. Sin esto la colección sólo
 * funciona la primera vez: la segunda choca con el UNIQUE y devuelve 409, y
 * quien la abra pensará que está rota.
 */
const PRE_REQUEST_REGISTRO = `
const n = Date.now();
pm.environment.set("testEmail", \`postman-\${n}@fintech.test\`);
pm.environment.set("testDocumento", String(n).slice(-10));
`;

const nombreDe = (item) => {
  const m = item.request?.method ?? '';
  const p = '/' + (item.request?.url?.path ?? []).join('/');
  return `${m} ${p}`;
};

/** Recorre el árbol de la colección aplicando fn a cada request. */
const recorrer = (items, fn) => {
  for (const item of items ?? []) {
    if (item.item) recorrer(item.item, fn);
    else if (item.request) fn(item);
  }
};

const openapi = fs.readFileSync(OPENAPI, 'utf8');

converter.convert(
  { type: 'string', data: openapi },
  { folderStrategy: 'Tags', requestParametersResolution: 'Example' },
  (err, resultado) => {
    if (err || !resultado.result) {
      console.error('falló la conversión:', err ?? resultado.reason);
      process.exit(1);
    }

    const coleccion = resultado.output[0].data;
    coleccion.info.name = 'Wallet + Crédito';
    coleccion.info.description =
      'Generada desde el OpenAPI del gateway con scripts/generate-postman.js.\n\n' +
      'El token se captura solo: corre "Registro" o "Login" y el resto de peticiones ' +
      'ya van autenticadas. No hace falta copiar nada a mano.\n\n' +
      'Requiere el stack arriba: npm run stack:up';

    // El bearer se resuelve una vez a nivel de colección y lo heredan todas las
    // peticiones, en vez de repetir la cabecera en cada una.
    coleccion.auth = {
      type: 'bearer',
      bearer: [{ key: 'token', value: '{{accessToken}}', type: 'string' }],
    };
    coleccion.variable = [{ key: 'baseUrl', value: 'http://localhost:3000', type: 'string' }];

    let conTests = 0;
    recorrer(coleccion.item, (item) => {
      const nombre = nombreDe(item);

      // El conversor apunta a la url del server; se parametriza.
      if (item.request.url) {
        item.request.url.host = ['{{baseUrl}}'];
        item.request.url.raw = `{{baseUrl}}/${(item.request.url.path ?? []).join('/')}`;
      }

      if (['POST /auth/register', 'POST /auth/login', 'POST /auth/refresh'].includes(nombre)) {
        // Rutas públicas: no heredan el bearer de la colección.
        item.request.auth = { type: 'noauth' };
      } else {
        // El conversor mete un auth por petición con su propia {{bearerToken}},
        // que gana sobre el de la colección y manda un token vacío. Borrarlo es
        // lo que hace que hereden {{accessToken}}, el que los tests rellenan.
        delete item.request.auth;
      }

      const eventos = [];

      if (nombre === 'POST /auth/register') {
        eventos.push({
          listen: 'prerequest',
          script: { type: 'text/javascript', exec: PRE_REQUEST_REGISTRO.trim().split('\n') },
        });
        item.request.body = {
          mode: 'raw',
          raw: JSON.stringify(
            {
              email: '{{testEmail}}',
              password: 'Password123!',
              firstName: 'Rafael',
              lastName: 'Soriano',
              documentType: 'CC',
              documentNumber: '{{testDocumento}}',
              phone: '+573001234567',
            },
            null,
            2,
          ),
          options: { raw: { language: 'json' } },
        };
      }

      if (nombre === 'POST /auth/login') {
        item.request.body = {
          mode: 'raw',
          raw: JSON.stringify({ email: '{{testEmail}}', password: 'Password123!' }, null, 2),
          options: { raw: { language: 'json' } },
        };
      }

      if (nombre === 'POST /auth/refresh') {
        item.request.body = {
          mode: 'raw',
          raw: JSON.stringify({ refreshToken: '{{refreshToken}}' }, null, 2),
          options: { raw: { language: 'json' } },
        };
      }

      if (TESTS[nombre]) {
        eventos.push({
          listen: 'test',
          script: { type: 'text/javascript', exec: TESTS[nombre].trim().split('\n') },
        });
        conTests++;
      }

      if (eventos.length) item.event = eventos;
    });

    fs.writeFileSync(SALIDA, JSON.stringify(coleccion, null, 2));

    const entorno = {
      id: 'fintech-local',
      name: 'Fintech local',
      values: [
        { key: 'baseUrl', value: 'http://localhost:3000', enabled: true },
        // Los tokens se rellenan solos al correr Registro o Login.
        { key: 'accessToken', value: '', enabled: true },
        { key: 'refreshToken', value: '', enabled: true },
        { key: 'userId', value: '', enabled: true },
        { key: 'testEmail', value: '', enabled: true },
        { key: 'testDocumento', value: '', enabled: true },
      ],
      _postman_variable_scope: 'environment',
    };
    fs.writeFileSync(ENTORNO, JSON.stringify(entorno, null, 2));

    let total = 0;
    recorrer(coleccion.item, () => total++);
    console.log(`colección: ${total} peticiones, ${conTests} con tests`);
    console.log(`  ${path.relative(RAIZ, SALIDA)}`);
    console.log(`  ${path.relative(RAIZ, ENTORNO)}`);
  },
);
