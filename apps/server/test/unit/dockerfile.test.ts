import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// Task 29 (R9.9, R17.4, design 1.1, 8.7): the Dockerfile and .dockerignore checked WITHOUT Docker. The image was NOT built or run (S6 stops before any Docker build or run); these tests prove
// what can be proven from the text: no secret is baked in or sent to the build, the runtime user is not root, the pinned tsx matches the lock file, and every file the image copies is in the build context.
const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');
const dockerfile = read('Dockerfile');
const ignoreText = read('.dockerignore');

/** The instructions of a Dockerfile: comments dropped, continuation lines joined. */
function instructions(text: string): { op: string; args: string; line: string }[] {
  const out: { op: string; args: string; line: string }[] = [];
  let pending = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!pending && (line === '' || line.startsWith('#'))) continue;
    if (line.endsWith('\\')) {
      pending += `${line.slice(0, -1)} `;
      continue;
    }
    const full = (pending + line).trim();
    pending = '';
    const [op, ...rest] = full.split(/\s+/);
    out.push({ op: op!.toUpperCase(), args: rest.join(' '), line: full });
  }
  return out;
}
const ins = instructions(dockerfile);

/** A matcher for the .dockerignore forms this repository uses: a path or directory, `*`, `?`, `**`. It refuses negations, which it does not model. */
export function ignoredBy(patterns: string[], file: string): boolean {
  return patterns.some((p) => {
    if (p.startsWith('!')) throw new Error('this check does not model negated patterns; the repository .dockerignore uses none');
    const body = p.replace(/^\/+/, '').replace(/\/+$/, '');
    let re = '';
    for (let i = 0; i < body.length; i++) {
      const c = body[i]!;
      if (c === '*' && body[i + 1] === '*') {
        if (body[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
      } else if (c === '*') re += '[^/]*';
      else if (c === '?') re += '[^/]';
      else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp(`^${re}(?:/.*)?$`).test(file);
  });
}
const patterns = ignoreText.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
const inContext = tracked.filter((f) => !ignoredBy(patterns, f));

describe('the matcher used below (positive and negative controls)', () => {
  it('excludes what the patterns name and nothing else', () => {
    expect(ignoredBy(patterns, '.env')).toBe(true);
    expect(ignoredBy(patterns, 'apps/server/.env.local')).toBe(true);
    expect(ignoredBy(patterns, 'node_modules/x/index.js')).toBe(true);
    expect(ignoredBy(patterns, 'apps/web/node_modules/x')).toBe(true);
    expect(ignoredBy(patterns, '.local/logs/a.txt')).toBe(true);
    expect(ignoredBy(patterns, 'apps/server/test/db/x.ts')).toBe(true);
    expect(ignoredBy(patterns, 'apps/server/src/seed.test.ts')).toBe(true);
    expect(ignoredBy(patterns, 'keys/server.pem')).toBe(true);
    expect(ignoredBy(patterns, 'apps/web/dist/index.html')).toBe(true);
    for (const kept of ['apps/server/src/index.ts', 'apps/agent/src/index.ts', 'config/governance.seed.json', 'db/migrations/0001_roles.up.sql', 'packages/core/src/index.ts', 'package-lock.json', '.env.example.not-really']) {
      expect(ignoredBy(patterns, kept), kept).toBe(kept === '.env.example.not-really');
    }
  });
});

describe('.dockerignore keeps secrets, state, tests and tooling out of the build context', () => {
  it('names every secret and state pattern', () => {
    for (const required of ['.env', '.env.*', '**/.env', '*.pem', '*.key', '.local', 'exports', '.git', 'node_modules', '**/node_modules', '**/dist', '**/test', '**/*.test.ts', 'e2e', 'secrets', 'test-results']) {
      expect(patterns, required).toContain(required);
    }
  });
  it('no tracked file that would be sent to the build is a credential, a key, a local log or an environment file', () => {
    const risky = inContext.filter((f) => /(^|\/)\.env(\..*)?$/.test(f) || /\.(pem|key)$/.test(f) || /(^|\/)\.local(\/|$)/.test(f) || /(^|\/)exports(\/|$)/.test(f) || /\.evidence\.json$/.test(f));
    expect(risky).toEqual([]);
    expect(inContext.some((f) => /\.test\.tsx?$/.test(f) || /(^|\/)test(s)?\//.test(f))).toBe(false);
  });
});

describe('the Dockerfile', () => {
  const stages = ins.filter((i) => i.op === 'FROM');
  const runtimeStart = ins.findIndex((i) => i.op === 'FROM' && /\bAS\s+runtime$/i.test(i.args));
  const runtime = ins.slice(runtimeStart);
  it('has a build stage and a runtime stage from the same pinned major of Node as .nvmrc', () => {
    expect(stages).toHaveLength(2);
    const base = /^ARG NODE_IMAGE=(\S+)$/m.exec(dockerfile)![1]!;
    const major = read('.nvmrc').trim().replace(/^v/, '').split('.')[0];
    expect(base).toBe(`node:${major}-bookworm-slim`); // glibc: the argon2 prebuilt binary needs it
    expect(stages.every((s) => s.args.startsWith('${NODE_IMAGE} AS '))).toBe(true);
  });
  it('installs exactly the tsx version package-lock.json pins, and that satisfies package.json', () => {
    const lock = JSON.parse(read('package-lock.json')) as { packages: Record<string, { version: string }> };
    const pinned = lock.packages['node_modules/tsx']!.version;
    expect(/^ARG TSX_VERSION=(\S+)$/m.exec(dockerfile)![1]).toBe(pinned);
    const range = (JSON.parse(read('package.json')) as { devDependencies: Record<string, string> }).devDependencies.tsx!;
    expect(range.replace(/^[\^~]/, '').split('.')[0]).toBe(pinned.split('.')[0]);
    expect(runtime.some((i) => i.op === 'RUN' && i.args.includes('npm install --global') && i.args.includes('"tsx@${TSX_VERSION}"'))).toBe(true);
  });
  it('runs as a numeric non-root user, declared in the runtime stage before the command, and sets NODE_ENV=production', () => {
    const users = runtime.filter((i) => i.op === 'USER');
    expect(users).toHaveLength(1);
    const uid = Number(users[0]!.args.split(':')[0]);
    expect(Number.isInteger(uid) && uid > 0).toBe(true);
    expect(runtime.findIndex((i) => i.op === 'USER')).toBeLessThan(runtime.findIndex((i) => i.op === 'CMD'));
    expect(runtime.some((i) => i.op === 'ENV' && /^NODE_ENV=production$/.test(i.args))).toBe(true);
    expect(runtime.some((i) => i.op === 'RUN' && /useradd/.test(i.args) && /--shell \/usr\/sbin\/nologin/.test(i.args))).toBe(true);
  });
  it('declares no ENTRYPOINT instruction (under Docker\'s rules a start command then replaces the default command rather than being appended to an entrypoint)', () => {
    expect(ins.some((i) => i.op === 'ENTRYPOINT')).toBe(false);
  });
  it('declares one exec-form CMD, tsx running the server, as the last instruction, and the agent, operator and migration files a start command would name exist', () => {
    const cmds = runtime.filter((i) => i.op === 'CMD');
    expect(cmds).toHaveLength(1);
    // Exec form (a JSON array) means Docker starts tsx directly, without a /bin/sh -c wrapper. This test reads the Dockerfile only: whether
    // SIGTERM then reaches the server process through tsx, and through Render's start command, is not verified here.
    expect(cmds[0]!.args.startsWith('[')).toBe(true);
    const cmd = JSON.parse(cmds[0]!.args) as string[];
    expect(cmd).toEqual(['tsx', 'apps/server/src/index.ts']);
    expect(runtime.indexOf(cmds[0]!)).toBe(runtime.length - 1); // the last instruction
    for (const f of [cmd[1]!, 'apps/agent/src/index.ts', 'apps/server/src/operator.ts', 'apps/server/src/db/migrate-cli.ts']) expect(existsSync(path.join(ROOT, f)), f).toBe(true);
  });
  it('bakes in no credential: no ENV or ARG that names one, no .env copy, no download, no remote ADD, no sudo', () => {
    for (const i of ins.filter((x) => x.op === 'ENV' || x.op === 'ARG')) expect(i.args.split('=')[0], i.line).not.toMatch(/PASSWORD|SECRET|TOKEN|KEY|CREDENTIAL/i);
    expect(ins.some((i) => i.op === 'ADD')).toBe(false);
    const code = ins.map((i) => i.line).join('\n'); // instructions only: the comments may talk about .env
    expect(code).not.toMatch(/\b(curl|wget|sudo)\b/);
    expect(code).not.toMatch(/\.env\b/);
    expect(ins.filter((i) => i.op === 'COPY').some((i) => /\s\.\s+\.?\/?$|^\.\s/.test(i.args))).toBe(false); // never `COPY . .`
    expect(ins.some((i) => i.op === 'HEALTHCHECK')).toBe(false); // the server and the agent differ; the host defines it (docs/DEPLOY.md)
  });
  it('copies only files that are in the build context, and everything the server and agent need at run time is in it', () => {
    const sources = ins.filter((i) => i.op === 'COPY' && !i.args.startsWith('--from=')).flatMap((i) => i.args.split(/\s+/).slice(0, -1));
    expect(sources.length).toBeGreaterThan(8);
    for (const s of sources) {
      const clean = s.replace(/\/$/, '');
      expect(existsSync(path.join(ROOT, clean)), `${s} exists`).toBe(true);
      expect(ignoredBy(patterns, clean), `${s} is not excluded by .dockerignore`).toBe(false);
      // A copied directory brings every file under it that the ignore file does not remove.
      if (statSync(path.join(ROOT, clean)).isDirectory()) expect(inContext.some((f) => f.startsWith(`${clean}/`)), `${s} has files in the context`).toBe(true);
    }
    for (const needed of ['apps/server/src/index.ts', 'apps/server/src/operator.ts', 'apps/agent/src/index.ts', 'packages/core/src/index.ts', 'config/governance.seed.json', 'db/migrations/0001_roles.up.sql', 'db/migrations/0010_operations.up.sql', 'package-lock.json']) {
      expect(inContext, needed).toContain(needed);
    }
    expect(inContext.some((f) => /^apps\/server\/test\//.test(f))).toBe(false);
  });
  it('copies the workspace manifests before installing, and every workspace of package.json has one', () => {
    const workspaces = (JSON.parse(read('package.json')) as { workspaces: string[] }).workspaces;
    expect(workspaces).toEqual(['packages/*', 'apps/*']);
    for (const dir of ['apps/server', 'apps/agent', 'apps/mcp', 'apps/web', 'packages/core']) {
      expect(dockerfile, dir).toContain(`COPY ${dir}/package.json ${dir}/package.json`);
    }
    const firstInstall = ins.findIndex((i) => i.op === 'RUN' && i.args.startsWith('npm ci'));
    expect(ins.slice(0, firstInstall).filter((i) => i.op === 'COPY' && i.args.endsWith('/package.json')).length).toBeGreaterThanOrEqual(5);
  });
});
