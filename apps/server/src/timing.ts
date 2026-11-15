import { createWriteStream } from 'node:fs';
import path from 'node:path';
// Server-side timing for the performance run (task 28, R26, S6 amendment 9). When `PGG_TIMING_LOG` names a file, the server appends ONE JSON line per measured step:
//   {"ts":"2026-11-13T10:00:00.000Z","name":"evaluate","ms":1.234}
// A line holds a step name from the closed list below, a time and a duration. It never holds a payload, an identifier, a credential or a request field, and no route exposes it. Unset (the
// default) means nothing is measured and nothing is written. The file is created with mode 0600. A write failure is swallowed: measuring can never fail or slow a request.

/** The steps measured. `evaluate` is the policy evaluation alone; `intake_tx` is the whole intake transaction (lock wait, reads, evaluation, writes, commit), without any provider call. */
export const TIMING_NAMES = ['evaluate', 'intake_tx'] as const;
export type TimingName = (typeof TIMING_NAMES)[number];

export interface TimingSink {
  record(name: TimingName, ms: number): void;
  close(): Promise<void>;
}

export function createTimingSink(file: string): TimingSink {
  const out = createWriteStream(path.resolve(file), { flags: 'a', mode: 0o600 });
  out.on('error', () => undefined);
  return {
    record(name, ms) {
      if (!Number.isFinite(ms) || ms < 0) return;
      out.write(`${JSON.stringify({ ts: new Date().toISOString(), name, ms: Math.round(ms * 1000) / 1000 })}\n`);
    },
    close: () => new Promise<void>((resolve) => out.end(() => resolve())),
  };
}

/** Times an async step. With no sink it is exactly `fn()`. */
export async function timed<T>(sink: TimingSink | undefined, name: TimingName, fn: () => Promise<T>): Promise<T> {
  if (!sink) return fn();
  const t = performance.now();
  try {
    return await fn();
  } finally {
    sink.record(name, performance.now() - t);
  }
}
/** Times a synchronous step. With no sink it is exactly `fn()`. */
export function timedSync<T>(sink: TimingSink | undefined, name: TimingName, fn: () => T): T {
  if (!sink) return fn();
  const t = performance.now();
  try {
    return fn();
  } finally {
    sink.record(name, performance.now() - t);
  }
}
