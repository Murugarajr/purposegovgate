import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const SESSION_ADVISORY = /pg_(try_)?advisory_(lock|unlock)/;
// Test-only code (fault injection, child-process helpers) must never reach a production artifact. Any production source file that
// imports from a test directory is an error, and so is a relative import that climbs into one.
const TEST_ONLY = { group: ['**/test/**', '**/test', '**/*.test', '**/faults', '**/fixtures/test-*'], message: 'Production code must not import test-only code (fault injection and helpers live under test/).' };

const SESSION_LOCK_SELECTORS = [
  { selector: `Literal[value=${SESSION_ADVISORY}]`, message: 'Session-level advisory locks are forbidden. Use transaction-scoped pg_advisory_xact_lock(_shared).' },
  { selector: `TemplateElement[value.raw=${SESSION_ADVISORY}]`, message: 'Session-level advisory locks are forbidden. Use transaction-scoped pg_advisory_xact_lock(_shared).' },
];
export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '.local/**',
      'coverage/**',
      'playwright-report/**',
      'test-results/**',
      'lint-fixtures/**',
      '.kiro/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
  // Plain Node scripts (no TypeScript, so no type-aware global resolution).
  {
    files: ['**/*.mjs'],
    languageOptions: { globals: { process: 'readonly', console: 'readonly', setTimeout: 'readonly' } },
  },
  // Rule 1: no session-level advisory locks anywhere (design 3.2.1). Only transaction-scoped locks.
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.mjs'],
    rules: { 'no-restricted-syntax': ['error', ...SESSION_LOCK_SELECTORS] },
  },
  // Rule 1b: no shared-to-exclusive L1 upgrade (design 3.2.3). A governance mutation is never started inside an execution transaction.
  // This is a SYNTACTIC check only: it sees a direct call inside the callback, not one hidden behind a helper function. The other layers
  // are the runtime nesting guard (NestedGovernedTransactionError, tx.helpers tests), the exclusive-L1 trigger on governance tables (C-10),
  // and the race tests. None of the three proves every lock-order property alone.
  {
    files: ['**/apps/server/src/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...SESSION_LOCK_SELECTORS,
        {
          selector: "CallExpression[callee.name=/^(withExecutionTx|runSharedGovernance)$/] CallExpression[callee.name=/^(withGovernanceTx|runGovernance)$/]",
          message: 'A governance mutation must not be started inside an execution transaction: that would upgrade shared L1 to exclusive (design 3.2.3). Finish the execution transaction first, then start a separate governance transaction.',
        },
      ],
    },
  },
  // Rule 2: the MCP server and the demo agent have no database access (R22.2, design 2.6).
  {
    files: ['**/apps/mcp/**/*.ts', '**/apps/agent/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['pg', 'pg/*', 'kysely', 'kysely/*', '**/apps/server/**'],
              message: 'apps/mcp and apps/agent must not import a database driver or server internals.',
            },
            TEST_ONLY,
          ],
        },
      ],
    },
  },
  // Rule 3: the output-release module, the dispatch sweeper, reconciliation and governance have no import path to the model adapter (R32.14, design 3.7).
  {
    files: ['**/apps/server/src/release/**/*.ts', '**/apps/server/src/execute/release.ts', '**/apps/server/src/execute/dispatch-sweeper.ts', '**/apps/server/src/db/reconcile.ts', '**/apps/server/src/governance/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/model', '**/model/*', '**/model/**'],
              message: 'The release module must not import the model adapter.',
            },
            TEST_ONLY,
          ],
        },
      ],
    },
  },
  // Rule 3b (S5): the monitor, the read views, the read API and the token module never import the model adapter or anything in execute/ (the hosted call, the release path, the reservation). They
  // read recorded facts only. This is the first of two layers: the second is the database, because the same code runs as the narrower `pgg_view` role, which has no privilege on the stored model
  // output at all (an import rule cannot stop raw SQL; the role can). V-03 tests both.
  {
    files: ['**/apps/server/src/monitor/**/*.ts', '**/apps/server/src/views/**/*.ts', '**/apps/server/src/routes/read.ts', '**/apps/server/src/routes/views.ts', '**/apps/server/src/mcp-tokens.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['**/model', '**/model/*', '**/model/**'], message: 'Monitoring and the read side must not import the model adapter.' },
            { group: ['**/execute', '**/execute/*', '**/execute/**'], message: 'Monitoring and the read side must not import the hosted-call, reservation or release code: they never touch model output.' },
            TEST_ONLY,
          ],
        },
      ],
    },
  },
  // Rule 4: no production source imports test-only code. (Blocks 2 and 3 above carry the same pattern for their own files, because a
  // later block replaces an earlier one for the same rule.)
  {
    files: ['**/apps/*/src/**/*.{ts,tsx}', '**/packages/*/src/**/*.ts'],
    ignores: ['**/apps/agent/src/**', '**/apps/mcp/src/**', '**/apps/server/src/release/**', '**/apps/server/src/execute/release.ts', '**/apps/server/src/execute/dispatch-sweeper.ts', '**/apps/server/src/db/reconcile.ts', '**/apps/server/src/governance/**', '**/apps/server/src/monitor/**', '**/apps/server/src/views/**', '**/apps/server/src/routes/read.ts', '**/apps/server/src/routes/views.ts', '**/apps/server/src/mcp-tokens.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: [TEST_ONLY] }] },
  },
);
