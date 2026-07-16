/**
 * Dos proyectos con necesidades distintas:
 *   db   sólo requiere postgres        -> npm run test:db
 *   e2e  requiere el stack completo    -> npm run test:e2e
 * Correrlos juntos exigiría tener todo arriba siempre; separarlos deja que la
 * capa de datos se verifique sola.
 */
const base = {
  // Explícito: dentro de `projects` cada proyecto resuelve rootDir por su
  // cuenta y los testMatch con <rootDir> no encuentran nada.
  rootDir: __dirname,
  preset: 'ts-jest',
  testEnvironment: 'node',
  testTimeout: 30000,
  verbose: true,
  reporters: ['default'],
  moduleNameMapper: {
    '^@app/contracts(|/.*)$': '<rootDir>/libs/contracts/src$1',
    '^@app/database(|/.*)$': '<rootDir>/libs/database/src$1',
    '^@app/common(|/.*)$': '<rootDir>/libs/common/src$1',
  },
};

module.exports = {
  // maxWorkers es global: dentro de un `project` se ignora en silencio.
  // Todas las suites comparten una única base, así que en paralelo se pisan —
  // una truncaba wallet mientras otra restauraba el seed, y el error salía en
  // sitios que no tenían nada que ver con la causa.
  maxWorkers: 1,

  projects: [
    {
      ...base,
      displayName: 'db',
      testMatch: ['<rootDir>/test/db/**/*.test.ts'],
      // Parte de un estado conocido: los e2e dejan usuarios reales que no
      // tienen perfil crediticio y romperían los tests del seed.
      globalSetup: '<rootDir>/test/db/global-setup.ts',
    },
    { ...base, displayName: 'e2e', testMatch: ['<rootDir>/test/e2e/**/*.e2e-spec.ts'] },
    {
      ...base,
      displayName: 'unit',
      testMatch: ['<rootDir>/apps/**/*.spec.ts', '<rootDir>/libs/**/*.spec.ts'],
      // Los únicos que no necesitan nada levantado: todo va mockeado.
      maxWorkers: '50%',
    },
  ],

  // La cobertura se mide SÓLO sobre los servicios de dominio, y hay que
  // entender por qué el número no lo dice todo:
  //
  // Los 124 tests de db y e2e prueban el sistema de verdad, pero corren contra
  // el código que vive DENTRO de los contenedores — otro proceso. Jest no puede
  // instrumentarlo, así que no suma ni una línea a este informe. Medir el
  // proyecto entero daría ~9% y sugeriría que no hay tests, cuando son los que
  // más confianza dan.
  //
  // Así que esto mide lo que los unitarios pueden medir: la lógica de negocio
  // de los tres servicios. Controladores, guards y decoradores quedan fuera
  // porque los cubren los e2e atravesándolos de verdad, y mockearlos para subir
  // un porcentaje sería trabajar para la métrica en vez de para la confianza.
  collectCoverageFrom: [
    'apps/auth-service/src/auth/auth.service.ts',
    'apps/wallet-service/src/wallet/wallet.service.ts',
    'apps/credit-service/src/credit/credit.service.ts',
  ],
  coverageThreshold: {
    global: { statements: 80, branches: 70, functions: 80, lines: 80 },
  },
  coverageReporters: ['text-summary', 'text', 'lcov'],
};
