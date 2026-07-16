/** Tests de la capa de datos: corren contra el PostgreSQL real del compose. */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  testMatch: ['**/test/**/*.test.ts'],
  // El test de concurrencia satura el pool; en serie evitamos que suites
  // distintas compitan por conexiones y se contaminen entre sí.
  maxWorkers: 1,
  testTimeout: 30000,
};
