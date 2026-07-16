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
  ],
};
