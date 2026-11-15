#!/usr/bin/env bash
# Runs the same steps as .github/workflows/ci.yml locally. Needs the isolated local PostgreSQL running (test:db, test:e2e).
set -euo pipefail
npm run check:secrets
node scripts/check-secrets.mjs --selftest
npm run check:mcp-deps
node scripts/check-mcp-deps.mjs --selftest
npm run check:test-code
node scripts/check-test-code.mjs --selftest
npm run docs:check
npx tsx scripts/docs-check.ts --selftest
npm run perf -- --dry-run
npm run lint
npm run lint:selftest
npm run typecheck
npm test
npm run test:db
npm run build
npm run test:e2e
