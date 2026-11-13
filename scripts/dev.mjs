// `npm run dev`: builds the web app once, then runs the governance server and the demo agent, both bound to 127.0.0.1.
// Open http://localhost:4000 (use "localhost": the Origin check allows exactly the origins in PUBLIC_ORIGINS).
// It does not start the database. Start it first: `node scripts/db-local.mjs start` (or docker compose up -d db).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

if (!existsSync('.env')) {
  console.error('.env is missing. Run `npm run gen:secrets` first.');
  process.exit(1);
}
const build = spawnSync('npm', ['run', 'build', '-w', '@pgg/web'], { stdio: 'inherit' });
if (build.status !== 0) process.exit(build.status ?? 1);

const start = (name, file) => {
  const child = spawn('npx', ['tsx', '--env-file=.env', file], { stdio: 'inherit' });
  child.on('exit', (code) => {
    console.error(`${name} exited with code ${code}`);
    shutdown(code ?? 1);
  });
  return child;
};
const children = [start('agent', 'apps/agent/src/index.ts'), start('server', 'apps/server/src/index.ts')];
let closing = false;
function shutdown(code = 0) {
  if (closing) return;
  closing = true;
  for (const c of children) c.kill('SIGTERM');
  setTimeout(() => process.exit(code), 300);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
console.log('PurposeGovGate is starting. Open http://localhost:4000 and sign in as demo-requester (password in .env).');
