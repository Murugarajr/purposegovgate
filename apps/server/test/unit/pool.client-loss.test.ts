import net from 'node:net';
import { sql } from 'kysely';
import pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { classifyDbError } from '../../src/db/errors';
import { createDb, guardCheckedOutClients } from '../../src/db/pool';

// A checked-out connection that the server ends must reject the transaction without taking the process down. These tests run against a
// stand-in server that speaks just enough of the PostgreSQL wire protocol (simple queries only), so no database is needed. The client,
// the pool and Kysely are the real installed ones. test/db/pool.connection-loss.test.ts repeats the case against a real PostgreSQL.

const i32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeInt32BE(n);
  return b;
};
const cstr = (s: string) => Buffer.from(`${s}\0`, 'utf8');
const frame = (type: string, body: Buffer) => Buffer.concat([Buffer.from(type, 'latin1'), i32(body.length + 4), body]);
const ready = (status: 'I' | 'T') => frame('Z', Buffer.from(status));
const complete = (tag: string) => frame('C', cstr(tag));
// What PostgreSQL sends before it closes a session that sat idle in a transaction too long (SQLSTATE 25P03).
const FATAL = frame('E', Buffer.concat([Buffer.from('S'), cstr('FATAL'), Buffer.from('V'), cstr('FATAL'), Buffer.from('C'), cstr('25P03'), Buffer.from('M'), cstr('terminating connection due to idle-in-transaction timeout'), Buffer.from([0])]));

/** `statement`: the server answers the statement that contains "fault" with FATAL and closes. `idle`: it does so right after BEGIN, while no statement is running. Only the first connection is faulted. */
type Fault = 'statement' | 'idle' | 'none';
interface FakePg {
  url: string;
  /** Connections accepted so far. */
  accepted: () => number;
  /** For every BEGIN the server saw, the number of the connection it arrived on. */
  begunOn: number[];
  stop: () => Promise<void>;
}

async function startFakePg(fault: Fault): Promise<FakePg> {
  const sockets = new Set<net.Socket>();
  const begunOn: number[] = [];
  let accepted = 0;
  const server = net.createServer((socket) => {
    const id = ++accepted;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    let buf = Buffer.alloc(0);
    let started = false;
    let inTx = false;
    const faulted = id === 1 && fault !== 'none';
    const onQuery = (text: string) => {
      if (/^(begin|start transaction)/i.test(text)) {
        inTx = true;
        begunOn.push(id);
        socket.write(Buffer.concat([complete('START TRANSACTION'), ready('T')]));
        if (faulted && fault === 'idle') setTimeout(() => socket.end(FATAL), 10);
      } else if (faulted && fault === 'statement' && text.includes('fault')) {
        socket.end(FATAL);
      } else if (/^rollback/i.test(text)) {
        inTx = false;
        socket.write(Buffer.concat([complete('ROLLBACK'), ready('I')]));
      } else if (/^commit/i.test(text)) {
        inTx = false;
        socket.write(Buffer.concat([complete('COMMIT'), ready('I')]));
      } else {
        socket.write(Buffer.concat([complete('SELECT 0'), ready(inTx ? 'T' : 'I')]));
      }
    };
    socket.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        if (!started) {
          if (buf.length < 4 || buf.length < buf.readInt32BE(0)) return;
          buf = buf.subarray(buf.readInt32BE(0)); // startup packet: no type byte
          started = true;
          socket.write(Buffer.concat([frame('R', i32(0)), frame('K', Buffer.concat([i32(1000 + id), i32(1)])), ready('I')]));
          continue;
        }
        if (buf.length < 5 || buf.length < 1 + buf.readInt32BE(1)) return;
        const type = String.fromCharCode(buf[0]!);
        const len = buf.readInt32BE(1);
        const body = buf.subarray(5, 1 + len);
        buf = buf.subarray(1 + len);
        if (type === 'Q') onQuery(body.toString('utf8', 0, body.length - 1));
        else if (type === 'X') socket.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  return {
    url: `postgres://pgg_app@127.0.0.1:${port}/fake`,
    accepted: () => accepted,
    begunOn,
    stop: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!().catch(() => undefined);
});
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Records anything that would have crashed the process, and removes its listeners when the test ends. */
function watchProcess() {
  const seen: unknown[] = [];
  const onUncaught = (e: unknown) => void seen.push(e);
  process.on('uncaughtException', onUncaught);
  process.on('unhandledRejection', onUncaught);
  cleanups.push(async () => {
    process.off('uncaughtException', onUncaught);
    process.off('unhandledRejection', onUncaught);
  });
  return seen;
}

describe('a checked-out connection that the server ends', () => {
  it.each([
    ['while a statement is running', 'statement' as const],
    ['while the transaction is idle between statements', 'idle' as const],
  ])('rejects the transaction, keeps the process alive and does not reuse the connection (%s)', async (_label, fault) => {
    const seen = watchProcess();
    const fake = await startFakePg(fault);
    cleanups.push(fake.stop);
    const db = createDb(fake.url, { max: 2 });
    cleanups.push(() => db.destroy());

    let reached = false;
    const failure = await db
      .transaction()
      .execute(async (trx) => {
        await sql`select 'first'`.execute(trx);
        if (fault === 'idle') await settle(150); // the server ends the session during this wait
        await sql`select 'fault'`.execute(trx);
        reached = true;
      })
      .then(() => undefined, (e: unknown) => e);

    // The failure is reported to the caller; it was not turned into a success.
    expect(reached).toBe(false);
    expect(failure).toBeInstanceOf(Error);
    expect(classifyDbError(failure).kind).toBe('CONNECTION_LOST');

    // pg emits its `error` event on the client once the socket closes, which can be after the query has already rejected.
    await settle(300);
    expect(seen).toEqual([]);

    // A later transaction succeeds, on a different physical connection.
    const ok = await db.transaction().execute(async (trx) => {
      await sql`select 'second'`.execute(trx);
      return 'committed';
    });
    expect(ok).toBe('committed');
    expect(fake.begunOn).toEqual([1, 2]);
    expect(fake.accepted()).toBe(2);
  });
});

describe('the listener on checked-out clients', () => {
  const connect = async (guarded: boolean) => {
    const fake = await startFakePg('none');
    cleanups.push(fake.stop);
    const pool = new pg.Pool({ connectionString: fake.url, max: 1 });
    pool.on('error', () => undefined);
    if (guarded) guardCheckedOutClients(pool);
    cleanups.push(() => pool.end());
    return pool;
  };

  it('is needed: without it, pg-pool leaves a checked-out client with no error listener and an `error` event throws', async () => {
    const pool = await connect(false);
    const client = await pool.connect();
    expect(client.listenerCount('error')).toBe(0);
    expect(() => client.emit('error', new Error('connection lost'))).toThrow('connection lost');
    client.release(true);
  });

  it('is attached once per physical connection and does not accumulate across checkouts', async () => {
    const pool = await connect(true);
    const first = await pool.connect();
    expect(first.listenerCount('error')).toBe(1);
    expect(() => first.emit('error', new Error('connection lost'))).not.toThrow();
    first.release(true); // the client above was reported as failed, so the pool discards it

    const second = await pool.connect();
    expect(second).not.toBe(first); // a failed client is not handed out again
    second.release();
    for (let i = 0; i < 3; i++) {
      const again = await pool.connect();
      expect(again).toBe(second); // a healthy client is reused...
      expect(again.listenerCount('error')).toBe(1); // ...with the same single listener while checked out
      again.release();
    }
    expect(second.listenerCount('error')).toBe(2); // idle again: pg-pool's own idle listener plus ours
  });

  it('leaves the pool idle-error handling in place', async () => {
    const pool = await connect(true);
    const errors: unknown[] = [];
    pool.on('error', (e) => void errors.push(e));
    const client = await pool.connect();
    client.release();
    client.emit('error', new Error('idle drop'));
    expect(errors).toHaveLength(1); // the idle listener still reports to pool.on('error') and drops the client
  });
});
