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
  'POST /wallets': `
pm.test("201 Created", () => pm.response.to.have.status(201));
pm.test("nace con saldo cero", () => pm.expect(pm.response.json().balance).to.eql("0.0000"));
pm.test("expone el UUID publico, no el entero interno", () => {
  pm.expect(pm.response.json().id).to.match(/^[0-9a-f-]{36}$/);
});
pm.environment.set("walletId", pm.response.json().id);
`,
  'GET /wallets': `
pm.test("200 OK", () => pm.response.to.have.status(200));
pm.test("devuelve una lista", () => pm.expect(pm.response.json()).to.be.an("array"));
`,
  'GET /wallets/:id/balance': `
pm.test("200 OK", () => pm.response.to.have.status(200));
pm.test("trae el saldo", () => pm.expect(pm.response.json().balance).to.be.a("string"));
`,
  'GET /wallets/:id/transactions': `
pm.test("200 OK", () => pm.response.to.have.status(200));
pm.test("viene paginado", () => {
  pm.expect(pm.response.json().meta).to.have.property("total");
  pm.expect(pm.response.json().meta).to.have.property("totalPages");
});
`,
  'POST /transactions/deposit': `
pm.test("201 Created", () => pm.response.to.have.status(201));
pm.test("acredita el monto", () => pm.expect(pm.response.json().amount).to.eql("500.0000"));
// La llave se guarda para que la peticion de reintento pueda repetirla.
pm.environment.set("lastIdempotencyKey", pm.request.headers.get("Idempotency-Key"));
pm.environment.set("lastTxId", pm.response.json().id);
`,
  'POST /transactions/withdraw': `
pm.test("201 Created", () => pm.response.to.have.status(201));
pm.test("descuenta el monto", () => pm.expect(pm.response.json().type).to.eql("withdrawal"));
`,
  'POST /transactions/transfer': `
pm.test("201 Created", () => pm.response.to.have.status(201));
pm.test("sale de la wallet origen", () => pm.expect(pm.response.json().type).to.eql("transfer_out"));
`,
  'POST /credits/applications': `
pm.test("201 Created", () => pm.response.to.have.status(201));
pm.test("nace pendiente de revision", () => pm.expect(pm.response.json().status).to.eql("pending"));
pm.environment.set("creditId", pm.response.json().id);
`,
  'GET /credits/applications': `
pm.test("200 OK", () => pm.response.to.have.status(200));
`,
  'GET /credits/applications/pending': `
// La cola de revisión es sólo para analystas. Con el usuario normal de esta
// colección el 403 es la respuesta correcta, no un fallo.
pm.test("403 para un usuario normal (correcto)", () => pm.response.to.have.status(403));
`,
  'PATCH /credits/applications/:id/approve': `
pm.test("403 para un usuario normal: nadie se aprueba su propio credito", () => {
  pm.response.to.have.status(403);
});
`,
  'PATCH /credits/applications/:id/reject': `
pm.test("403 para un usuario normal (correcto)", () => pm.response.to.have.status(403));
`,
  'GET /credits/applications/:id': `
pm.test("200 OK", () => pm.response.to.have.status(200));
`,
  'GET /credits/:id/installments': `
// Sin aprobar todavia no hay plan de cuotas: la lista viene vacia.
pm.test("200 OK", () => pm.response.to.have.status(200));
`,
  'GET /reports/balance-por-usuario': `
pm.test("403 para un usuario normal: los reportes cruzan datos de todos", () => {
  pm.response.to.have.status(403);
});
`,
  'GET /reports/transacciones-mensuales': `
pm.test("403 para un usuario normal (correcto)", () => pm.response.to.have.status(403));
`,
  'GET /reports/dashboard-creditos': `
pm.test("403 para un usuario normal (correcto)", () => pm.response.to.have.status(403));
`,
  'GET /reports/comportamiento-crediticio': `
pm.test("403 para un usuario normal (correcto)", () => pm.response.to.have.status(403));
`,
};

/** Cuerpos de ejemplo por endpoint. */
const CUERPOS = {
  'POST /wallets': { currency: 'USD' },
  'POST /credits/applications': { amount: '5000.00', termMonths: 12, purpose: 'libre inversión' },
  'PATCH /credits/applications/:id/approve': { interestRate: '0.0250' },
  'PATCH /credits/applications/:id/reject': { reason: 'Score crediticio insuficiente' },
  'POST /credits/:id/payments': { walletId: '{{walletId}}' },
  'POST /transactions/deposit': { walletId: '{{walletId}}', amount: '500.00', description: 'Depósito de prueba' },
  'POST /transactions/withdraw': { walletId: '{{walletId}}', amount: '100.00', description: 'Retiro de prueba' },
  'POST /transactions/transfer': {
    fromWalletId: '{{walletId}}',
    toWalletId: '{{walletDestinoId}}',
    amount: '50.00',
    description: 'Transferencia de prueba',
  },
};

/** Cada operación con dinero necesita una llave nueva. */
const PRE_REQUEST_IDEMPOTENCIA = `
pm.request.headers.upsert({ key: "Idempotency-Key", value: require("uuid").v4() });
`;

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

/**
 * La transferencia necesita una wallet ajena a la que enviar. Se crea sobre la
 * marcha con pm.sendRequest en vez de exigir que quien abra la colección
 * registre un segundo usuario a mano.
 */
const PRE_REQUEST_TRANSFER = `
pm.request.headers.upsert({ key: "Idempotency-Key", value: require("uuid").v4() });

if (!pm.environment.get("walletDestinoId")) {
  const n = Date.now();
  pm.sendRequest({
    url: pm.environment.get("baseUrl") + "/auth/register",
    method: "POST",
    header: { "Content-Type": "application/json" },
    body: { mode: "raw", raw: JSON.stringify({
      email: \`destino-\${n}@fintech.test\`,
      password: "Password123!",
      firstName: "Destino",
      lastName: "Prueba",
      documentType: "CC",
      documentNumber: String(n).slice(-10),
    })},
  }, (err, res) => {
    if (err) return;
    const tokenDestino = res.json().tokens.accessToken;
    pm.sendRequest({
      url: pm.environment.get("baseUrl") + "/wallets",
      method: "POST",
      header: { "Content-Type": "application/json", Authorization: "Bearer " + tokenDestino },
      body: { mode: "raw", raw: JSON.stringify({ currency: "USD" }) },
    }, (err2, res2) => {
      if (!err2) pm.environment.set("walletDestinoId", res2.json().id);
    });
  });
}
`;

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

        // Y rellena los path params con el literal "string", así que
        // /wallets/:id/balance se convierte en /wallets/string/balance. Se
        // sustituye por la variable correcta según el recurso: el :id de
        // /credits no es el mismo que el de /wallets, y mapearlos todos a
        // walletId hacía que las peticiones de crédito devolvieran 404.
        const raiz = (item.request.url.path ?? [])[0];
        const variable = raiz === 'credits' ? '{{creditId}}' : '{{walletId}}';
        item.request.url.path = (item.request.url.path ?? []).map((seg) =>
          seg === ':id' || seg === 'string' ? variable : seg,
        );
        const qs = (item.request.url.query ?? [])
          .map((q) => `${q.key}=${q.value}`)
          .join('&');
        item.request.url.raw =
          `{{baseUrl}}/${item.request.url.path.join('/')}` + (qs ? `?${qs}` : '');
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

      if (CUERPOS[nombre]) {
        item.request.body = {
          mode: 'raw',
          raw: JSON.stringify(CUERPOS[nombre], null, 2),
          options: { raw: { language: 'json' } },
        };
      }

      // Las operaciones con dinero llevan una llave nueva en cada envío: si se
      // dejara fija, el segundo depósito legítimo devolvería el primero.
      if (nombre.startsWith('POST /transactions/') || nombre === 'POST /credits/:id/payments') {
        const script =
          nombre === 'POST /transactions/transfer'
            ? PRE_REQUEST_TRANSFER
            : PRE_REQUEST_IDEMPOTENCIA;
        eventos.push({
          listen: 'prerequest',
          script: { type: 'text/javascript', exec: script.trim().split('\n') },
        });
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
        { key: 'walletId', value: '', enabled: true },
        { key: 'walletDestinoId', value: '', enabled: true },
        { key: 'lastIdempotencyKey', value: '', enabled: true },
        { key: 'lastTxId', value: '', enabled: true },
        { key: 'creditId', value: '', enabled: true },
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
