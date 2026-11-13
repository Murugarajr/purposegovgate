import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const SESSION_ADVISORY = /pg_(try_)?advisory_(lock|unlock)/;
// Test-only code (fault injection, child-process helpers) must never reach a production artifact. Any production source file that
// imports from a test directory is an error, and so is a relative import that climbs into one.
const TEST_ONLY = { group: ['**/test/**', '**/test', '**/*.test', '**/faults', '**/fixtures/test-*'], message: 'Production code must not import test-only code (fault injection and helpers live under test/).' };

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
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: `Literal[value=${SESSION_ADVISORY}]`,
          message: 'Session-level advisory locks are forbidden. Use transaction-scoped pg_advisory_xact_lock(_shared).',
        },
        {
          selector: `TemplateElement[value.raw=${SESSION_ADVISORY}]`,
          message: 'Session-level advisory locks are forbidden. Use transaction-scoped pg_advisory_xact_lock(_shared).',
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
  // Rule 3: the output-release module has no import path to the model adapter (R32.14, design 3.7).
  {
    files: ['**/apps/server/src/release/**/*.ts'],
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
  // Rule 4: no production source imports test-only code. (Blocks 2 and 3 above carry the same pattern for their own files, because a
  // later block replaces an earlier one for the same rule.)
  {
    files: ['**/apps/*/src/**/*.{ts,tsx}', '**/packages/*/src/**/*.ts'],
    ignores: ['**/apps/agent/src/**', '**/apps/mcp/src/**', '**/apps/server/src/release/**'],
    rules: { 'no-restricted-imports': ['error', { patterns: [TEST_ONLY] }] },
  },
);
