import { defineConfig } from 'vitest/config';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// Escapes every regex metacharacter, backslash included, for an exact match.
function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');
}

// Exact-match regexes: a plain string key is a prefix match, so '@evtivity/database'
// would also rewrite '@evtivity/database/src/lib/id.js' in projects that inherit it.
const packageAliases = Object.entries({
  '@evtivity/lib': 'packages/lib/src/index.ts',
  '@evtivity/database': 'packages/database/src/index.ts',
  '@evtivity/payments': 'packages/payments/src/index.ts',
  '@evtivity/payments/reservation-access': 'packages/payments/src/reservation-access.ts',
  '@evtivity/sim-providers': 'packages/sim-providers/src/index.ts',
  '@evtivity/payment-terminals': 'packages/payment-terminals/src/index.ts',
  '@evtivity/payment-terminals/testing': 'packages/payment-terminals/src/testing/index.ts',
  '@evtivity/configs': 'packages/configs/src/index.ts',
  '@evtivity/ocpp': 'packages/ocpp/src/index.ts',
  '@evtivity/octt': 'packages/octt/src/index.ts',
  '@evtivity/v2g-exi': 'packages/v2g-exi/src/index.ts',
}).map(([pkg, file]) => ({
  find: new RegExp(`^${escapeRegExp(pkg)}$`),
  replacement: path.resolve(import.meta.dirname, file),
}));

// One exact-match alias per @evtivity/ai subpath export, read from its package.json,
// so a test resolves the source file without a dist/ (CI installs without building).
const aiPackage = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, 'packages/ai/package.json'), 'utf8'),
) as { exports: Record<string, { import: string }> };
const aiAliases = Object.entries(aiPackage.exports).map(([subpath, target]) => ({
  find: new RegExp(`^${escapeRegExp(`@evtivity/ai/${subpath.slice(2)}`)}$`),
  replacement: path.resolve(import.meta.dirname, 'packages/ai', target.import),
}));
const workspaceAliases = [...packageAliases, ...aiAliases];

// Coverage instrumentation slows code several times over, so CPU time budgets
// measured in a coverage run say nothing about real speed.
const coverageRun = process.argv.some(
  (arg) =>
    arg === '--coverage' || arg === '--coverage.enabled' || arg === '--coverage.enabled=true',
);

export default defineConfig({
  resolve: {
    alias: workspaceAliases,
  },
  test: {
    provide: { coverageRun },
    // Nothing else changes in a coverage run: the same tests, with the time the measuring takes.
    ...(coverageRun ? { testTimeout: 120_000 } : {}),
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'html', 'json-summary'],
      exclude: [
        '**/generated/**',
        '**/database/**',
        '**/index.ts',
        '**/node_modules/**',
        '**/__tests__/**',
        '**/*.test.ts',
        '**/plugins/**',
        // Conformance scenarios: test code the OCTT runner executes against a live stack.
        '**/octt/src/tests/**',
        // React components and pages: covered by the Playwright E2E suites, not unit tests.
        '**/csms/src/**/*.tsx',
        '**/portal/src/**/*.tsx',
      ],
    },
    projects: [
      {
        test: {
          name: 'eslint-rules',
          root: 'eslint-rules',
          include: ['*.test.js'],
        },
      },
      {
        resolve: { alias: workspaceAliases },
        test: {
          name: '@evtivity/database',
          root: 'packages/database',
          include: ['src/**/*.test.ts'],
        },
      },
      {
        resolve: { alias: workspaceAliases },
        test: {
          name: '@evtivity/lib',
          root: 'packages/lib',
          include: ['src/**/*.test.ts'],
        },
      },
      {
        resolve: { alias: workspaceAliases },
        test: {
          name: '@evtivity/ai',
          root: 'packages/ai',
          include: ['src/**/*.test.ts'],
          exclude: ['src/**/*.live.test.ts'],
        },
      },
      {
        resolve: { alias: workspaceAliases },
        test: {
          name: '@evtivity/payments',
          root: 'packages/payments',
          include: ['src/**/*.test.ts'],
        },
      },
      {
        resolve: { alias: workspaceAliases },
        test: {
          name: '@evtivity/sim-providers',
          root: 'packages/sim-providers',
          include: ['src/**/*.test.ts'],
        },
      },
      {
        resolve: { alias: workspaceAliases },
        test: {
          name: '@evtivity/payment-terminals',
          root: 'packages/payment-terminals',
          include: ['src/**/*.test.ts'],
        },
      },
      {
        resolve: { alias: workspaceAliases },
        test: {
          name: '@evtivity/services',
          root: 'packages/services',
          include: ['src/**/*.test.ts'],
          exclude: ['src/**/*.validation.test.ts'],
        },
      },
      {
        resolve: { alias: workspaceAliases },
        test: {
          name: '@evtivity/v2g-exi',
          root: 'packages/v2g-exi',
          include: ['src/**/*.test.ts'],
        },
      },
      {
        resolve: { alias: workspaceAliases },
        test: {
          name: '@evtivity/codegen',
          root: 'packages/codegen',
          include: ['src/**/*.test.ts'],
        },
      },
      {
        resolve: { alias: workspaceAliases },
        test: {
          name: '@evtivity/load-rules',
          root: 'packages/load-rules',
          include: ['src/**/*.test.ts'],
        },
      },
      {
        resolve: { alias: workspaceAliases },
        test: {
          name: '@evtivity/ocpp-protocol',
          root: 'packages/ocpp-protocol',
          include: ['src/**/*.test.ts'],
        },
      },
      {
        resolve: { alias: workspaceAliases },
        test: {
          name: '@evtivity/ocpp',
          root: 'packages/ocpp',
          include: ['src/**/*.test.ts'],
          exclude: ['src/__integration__/**'],
          env: {
            OCPP_PORT: '8080',
            SETTINGS_ENCRYPTION_KEY: 'test-encryption-key-32chars!!!!!',
            DATABASE_URL: 'postgres://evtivity:evtivity@localhost:5433/evtivity',
            REDIS_URL: 'redis://localhost:6379',
          },
        },
      },
      {
        resolve: { alias: workspaceAliases },
        test: {
          name: '@evtivity/ocpi',
          root: 'packages/ocpi',
          include: ['src/**/*.test.ts'],
          exclude: ['src/__integration__/**'],
          env: {
            OCPI_PORT: '3002',
            SETTINGS_ENCRYPTION_KEY: 'test-encryption-key-32chars!!!!!',
            DATABASE_URL: 'postgres://evtivity:evtivity@localhost:5433/evtivity',
            REDIS_URL: 'redis://localhost:6379',
          },
        },
      },
      {
        resolve: { alias: workspaceAliases },
        test: {
          name: '@evtivity/api',
          root: 'packages/api',
          include: ['src/**/*.test.ts'],
          exclude: ['src/__integration__/**', 'src/**/*.live.test.ts'],
          setupFiles: [
            'src/__tests__/setup/driver-active.ts',
            'src/__tests__/setup/user-active.ts',
            'src/__tests__/setup/legal-acceptance-gate.ts',
            'src/__tests__/setup/portal-url.ts',
          ],
          env: {
            API_PORT: '3001',
            JWT_SECRET: 'test-secret-that-is-at-least-32-characters-long',
            CORS_ORIGIN: 'http://localhost',
            SETTINGS_ENCRYPTION_KEY: 'test-encryption-key-32chars!!!!!',
            REDIS_URL: 'redis://localhost:6379',
            DATABASE_URL: 'postgres://evtivity:evtivity@localhost:5433/evtivity',
          },
        },
      },
      {
        resolve: { alias: workspaceAliases },
        test: {
          name: '@evtivity/worker',
          root: 'packages/worker',
          include: ['src/**/*.test.ts'],
          exclude: ['src/__integration__/**'],
        },
      },
      {
        resolve: { alias: workspaceAliases },
        test: {
          name: '@evtivity/css',
          root: 'packages/css',
          include: ['src/**/*.test.ts'],
          testTimeout: 15_000,
        },
      },
      {
        test: {
          name: '@evtivity/ocpi-simulator',
          root: 'packages/ocpi-simulator',
          include: ['src/**/*.test.ts'],
        },
      },
      {
        resolve: {
          alias: [
            {
              find: '@evtivity/database/src/lib/id.js',
              replacement: path.resolve(import.meta.dirname, 'packages/database/src/lib/id.ts'),
            },
            ...workspaceAliases,
            {
              find: '@evtivity/css/ocpp-client',
              replacement: path.resolve(import.meta.dirname, 'packages/css/src/ocpp-client.ts'),
            },
            {
              find: '@evtivity/css/station-simulator',
              replacement: path.resolve(
                import.meta.dirname,
                'packages/css/src/station-simulator.ts',
              ),
            },
            {
              find: '@evtivity/css/iso15118-test-ev',
              replacement: path.resolve(
                import.meta.dirname,
                'packages/css/src/lib/iso15118-test-ev.ts',
              ),
            },
            {
              find: '@evtivity/css/signed-meter-values',
              replacement: path.resolve(
                import.meta.dirname,
                'packages/css/src/signed-meter-values.ts',
              ),
            },
          ],
        },
        test: {
          name: '@evtivity/octt',
          root: 'packages/octt',
          include: ['src/**/*.test.ts'],
        },
      },
      {
        resolve: {
          alias: [
            ...workspaceAliases,
            { find: '@', replacement: path.resolve(import.meta.dirname, 'packages/portal/src') },
          ],
        },
        test: {
          name: '@evtivity/portal',
          root: 'packages/portal',
          setupFiles: ['src/__tests__/setup/unmount.ts'],
          include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
          environment: 'jsdom',
          // A `?raw` stylesheet import returns the file (status-badge-contrast.test.ts); other CSS stays empty.
          css: { include: [/\.css\?raw$/] },
        },
      },
      {
        resolve: {
          alias: [
            ...workspaceAliases,
            { find: '@', replacement: path.resolve(import.meta.dirname, 'packages/csms/src') },
          ],
        },
        test: {
          name: '@evtivity/csms',
          root: 'packages/csms',
          setupFiles: ['src/__tests__/setup/unmount.ts'],
          include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
          environment: 'jsdom',
          // A `?raw` stylesheet import returns the file (print-css.test.ts); other CSS stays empty.
          css: { include: [/\.css\?raw$/] },
        },
      },
      // E-invoice files through the official validators (Java 11+, fetched into a cache by
      // scripts/einvoice-validators.mjs): only with EINVOICE_VALIDATION set (`npm run test:einvoice`).
      ...(process.env.EINVOICE_VALIDATION !== undefined && process.env.EINVOICE_VALIDATION !== ''
        ? [
            {
              resolve: { alias: workspaceAliases },
              test: {
                name: '@evtivity/einvoice-validation',
                root: 'packages/services',
                include: ['src/**/*.validation.test.ts'],
                testTimeout: 60_000,
              },
            },
          ]
        : []),
      // Live AI provider contract runs (TC-AI-P-LIVE-*): only with AI_LIVE set, never in
      // `npm test` or CI. Each file reads its own key and skips without it.
      ...(process.env.AI_LIVE !== undefined && process.env.AI_LIVE !== ''
        ? [
            {
              resolve: { alias: workspaceAliases },
              test: {
                name: '@evtivity/ai-live',
                root: 'packages/ai',
                include: ['src/**/*.live.test.ts'],
                testTimeout: 120_000,
              },
            },
          ]
        : []),
    ],
  },
});
