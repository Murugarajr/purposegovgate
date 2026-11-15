// `npm run docs:check` (task 30): the submission documents exist, repeat the novelty statement and the limitations verbatim, make no unqualified overclaim, carry current third-party notices, report
// only measured numbers, and link to files that exist. `--final` also requires a LICENSE file (decision D-LIC is open). `--selftest` proves the scans detect what they are meant to detect.
import { fileURLToPath } from 'node:url';
import { checkDocs, scanClaims } from './docs-check-lib';

function selftest() {
  const must = (cond: boolean, what: string) => {
    if (!cond) throw new Error(`docs:check selftest: ${what}`);
  };
  // Unqualified claims are caught, whatever the wording around them.
  for (const bad of ['The audit trail is tamper-proof.', 'Delivery is exactly-once.', 'It is a compliant system.', 'The output is certified.', 'It prevents all harmful actions.', 'Production-ready for records management.', 'We guarantee delivery.', 'A universal safety score is shown.', 'Achieves regulatory compliance.']) {
    must(scanClaims('x.md', bad).length > 0, `missed an unqualified claim: ${bad}`);
  }
  // The negated forms the project must be able to write are allowed.
  for (const ok of ['Audit storage is append-only and is not tamper-proof.', 'It does not promise exactly-once provider execution.', 'No outcome is described as compliant or certified.', 'It does not claim to prevent all harmful actions.', 'It is not production-ready for audit retention.', 'There is no safety score.', 'This is not a guarantee.']) {
    must(scanClaims('x.md', ok).length === 0, `flagged a negated statement: ${ok}`);
  }
  // A negation in an earlier sentence does not excuse a later claim.
  must(scanClaims('x.md', 'It is not slow. It is tamper-proof.').length === 1, 'let a negation in a previous sentence excuse a claim');
  // Code fences are examples, not claims.
  must(scanClaims('x.md', '```\ncertified compliant\n```').length === 0, 'flagged text inside a code fence');
}
selftest();
if (process.argv.includes('--selftest')) {
  console.log('docs:check selftest OK');
  process.exit(0);
}
const root = fileURLToPath(new URL('..', import.meta.url));
const final = process.argv.includes('--final');
const findings = checkDocs({ root, final });
if (findings.length) {
  console.error(`docs:check FAILED (${findings.length}):\n${findings.map((f) => `  [${f.rule}] ${f.file}: ${f.message}`).join('\n')}`);
  process.exit(1);
}
console.log(`docs:check OK${final ? ' (final: LICENSE present)' : ' (LICENSE is still pending: use --final for the submission check)'}`);
