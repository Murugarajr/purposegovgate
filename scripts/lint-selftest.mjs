// Verifies that each lint boundary rule rejects its negative fixture (task 1.2).
import { ESLint } from 'eslint';

const expectations = {
  'lint-fixtures/apps/mcp/src/bad-imports-pg.ts': 'no-restricted-imports',
  'lint-fixtures/apps/agent/src/bad-imports-kysely.ts': 'no-restricted-imports',
  'lint-fixtures/apps/server/src/release/bad-imports-model.ts': 'no-restricted-imports',
  'lint-fixtures/apps/server/src/execute/dispatch-sweeper.ts': 'no-restricted-imports',
  'lint-fixtures/apps/server/src/monitor/bad-imports-model.ts': 'no-restricted-imports',
  'lint-fixtures/apps/server/src/views/bad-imports-execute.ts': 'no-restricted-imports',
  'lint-fixtures/apps/server/src/bad-session-lock.ts': 'no-restricted-syntax',
  'lint-fixtures/apps/server/src/bad-lock-upgrade.ts': 'no-restricted-syntax',
  'lint-fixtures/apps/server/src/bad-imports-test-faults.ts': 'no-restricted-imports',
  'lint-fixtures/apps/agent/src/bad-imports-test-faults.ts': 'no-restricted-imports',
};

const eslint = new ESLint({ ignore: false });
let failed = 0;
for (const [file, ruleId] of Object.entries(expectations)) {
  const [result] = await eslint.lintFiles([file]);
  const hit = result.messages.some((m) => m.ruleId === ruleId);
  console.log(`${hit ? 'PASS' : 'FAIL'}  ${file} -> expected ${ruleId}`);
  if (!hit) {
    failed++;
    console.log(JSON.stringify(result.messages, null, 1));
  }
}
if (failed) process.exit(1);
console.log('lint selftest: every rule rejects its negative fixture');
