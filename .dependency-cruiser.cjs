/**
 * Module boundaries (brief section 4, rule 2). Checked in CI with `npm run boundaries`.
 *
 *  src/platform/shared      cross-cutting infrastructure; imports nothing above it
 *  src/platform/<engine>    a shared engine; may import shared and other engines' public-api.ts only
 *  src/platform/shared/{expression,form-runtime}  also compiled into the portal; imports nothing else
 *  src/modules/<module>     a business module (ITSM, CRM, CTS, Case Workflow); may import shared
 *                           and engines' public-api.ts, never another module
 */
module.exports = {
  forbidden: [
    {
      name: 'no-cross-module-imports',
      severity: 'error',
      comment: 'Business modules talk through services or events, never by importing each other.',
      from: { path: '^src/modules/([^/]+)/' },
      to: { path: '^src/modules/([^/]+)/', pathNot: '^src/modules/$1/' },
    },
    {
      name: 'engines-use-public-api-only',
      severity: 'error',
      comment: 'An engine or module may use another engine only through its public-api.ts.',
      from: { path: '^src/(platform|modules)/([^/]+)/', pathNot: '^src/platform/shared/' },
      to: {
        path: '^src/platform/([^/]+)/',
        pathNot: ['^src/platform/shared/', '^src/platform/$2/', '^src/platform/[^/]+/public-api\\.ts$'],
      },
    },
    {
      name: 'platform-does-not-know-modules',
      severity: 'error',
      comment: 'Engines never know request types (brief section 4, rule 1).',
      from: { path: '^src/platform/' },
      to: { path: '^src/modules/' },
    },
    {
      name: 'shared-is-the-bottom-layer',
      severity: 'error',
      from: { path: '^src/platform/shared/' },
      to: { path: '^src/(modules|platform/(?!shared/))' },
    },
    {
      name: 'browser-safe-shared-code',
      severity: 'error',
      comment: 'expression and form-runtime also run in the portal (web/): they may import only each other.',
      from: { path: '^src/platform/shared/(expression|form-runtime)/' },
      to: { pathNot: '^src/platform/shared/(expression|form-runtime)/' },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-test-code-in-src',
      severity: 'error',
      from: { path: '^src/' },
      to: { path: '^test/' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    exclude: { path: '\\.(spec|test)\\.ts$' },
  },
};
