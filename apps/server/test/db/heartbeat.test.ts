import { uuidv7 } from '@pgg/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AnotherServerRunning, EXIT_SLOT_LOST, beat, claimServerSlot, liveServers, slotStillOwned, startHeartbeat } from '../../src/heartbeat';
import { startHarness, type Harness } from './harness';
import { refundKit } from './refund-kit';
// heartbeat (task 27.1, design 8.3 and 8.7, S6 amendments 3 and 4): only the server writes a heartbeat, a second live server is refused unless the environment is in MAINTENANCE, a
// clean stop removes the row, and a stale row never blocks a start. MAINTENANCE is set with a library-level transition (the reset CLI arrives in 27.2).
let h: Harness;
let k: ReturnType<typeof refundKit>;
beforeAll(async () => {
  h = await startHarness();
  k = refundKit(h);
});
beforeEach(async () => {
  await h.owner('delete from process_heartbeats');
});
afterEach(async () => {
  await k.govern(`update system_state set mode = 'NORMAL'`);
});
afterAll(async () => {
  await h.owner('delete from process_heartbeats');
  await h.close();
});
const rows = () => h.owner<{ instance_id: string; heartbeat_at: Date }>('select instance_id, heartbeat_at from process_heartbeats order by started_at');
describe('the server heartbeat', () => {
  it('claims a slot by writing its own row; the same instance may claim again', async () => {
    const a = uuidv7();
    await claimServerSlot(h.db, a);
    await claimServerSlot(h.db, a);
    expect((await rows()).map((r) => r.instance_id)).toEqual([a]);
    expect((await liveServers(h.db)).map((r) => r.instance_id)).toEqual([a]);
  });
  it('refuses a second live server, naming how long to wait, and writes nothing for it', async () => {
    const a = uuidv7();
    await claimServerSlot(h.db, a);
    const b = uuidv7();
    await expect(claimServerSlot(h.db, b)).rejects.toBeInstanceOf(AnotherServerRunning);
    await expect(claimServerSlot(h.db, b)).rejects.toThrow(/second live server is not supported/);
    expect((await rows()).map((r) => r.instance_id)).toEqual([a]);
  });
  it('two servers starting at the same moment: exactly one is admitted', async () => {
    const results = await Promise.allSettled([uuidv7(), uuidv7(), uuidv7()].map((id) => claimServerSlot(h.db, id)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected').every((r) => (r as PromiseRejectedResult).reason instanceof AnotherServerRunning)).toBe(true);
    expect(await rows()).toHaveLength(1);
  });
  it('a stale heartbeat (a stopped process) does not block a start, and is removed', async () => {
    const a = uuidv7();
    await claimServerSlot(h.db, a);
    await h.owner(`update process_heartbeats set heartbeat_at = now() - interval '5 minutes'`);
    const b = uuidv7();
    await claimServerSlot(h.db, b);
    expect((await rows()).map((r) => r.instance_id)).toEqual([b]);
  });
  it('in MAINTENANCE a second server may start (it comes up restricted, design 8.6)', async () => {
    const a = uuidv7();
    await claimServerSlot(h.db, a);
    await k.govern(`update system_state set mode = 'MAINTENANCE'`);
    const b = uuidv7();
    await claimServerSlot(h.db, b);
    expect((await rows()).map((r) => r.instance_id).sort()).toEqual([a, b].sort());
  });
  it('the writer moves the heartbeat time forward, and a clean stop removes only its own row', async () => {
    const mine = uuidv7();
    await claimServerSlot(h.db, mine);
    const other = uuidv7();
    await h.owner(`insert into process_heartbeats (process, instance_id) values ('server', '${other}')`);
    const first = (await rows()).find((r) => r.instance_id === mine)!.heartbeat_at;
    const hb = startHeartbeat(h.db, mine, { intervalMs: 30 });
    await new Promise((r) => setTimeout(r, 400));
    const later = (await rows()).find((r) => r.instance_id === mine)!.heartbeat_at;
    expect(new Date(later).getTime()).toBeGreaterThan(new Date(first).getTime());
    await hb.stop();
    expect((await rows()).map((r) => r.instance_id)).toEqual([other]);
    // Update-only: a renewal after the row is gone reports the lost slot and never re-creates the row.
    expect(await beat(h.db, mine)).toBe(false);
    expect((await rows()).map((r) => r.instance_id)).toEqual([other]);
  });
  it('the application role can neither forge another kind of process nor change anything but the heartbeat time', async () => {
    await expect(h.db.insertInto('process_heartbeats').values({ process: 'agent' as 'server', instance_id: uuidv7() }).execute()).rejects.toThrow(/process_heartbeats_process_check/);
    const a = uuidv7();
    await claimServerSlot(h.db, a);
    await expect(h.db.updateTable('process_heartbeats').set({ started_at: new Date(0) }).where('instance_id', '=', a).execute()).rejects.toThrow(/permission denied/);
    await expect(h.db.updateTable('process_heartbeats').set({ instance_id: uuidv7() }).where('instance_id', '=', a).execute()).rejects.toThrow(/permission denied/);
  });
});

// Connection-timeout reliability, first increment: the renewal is update-only, a missing row means the slot was lost, and the
// row is never written back after another server has claimed the slot.
describe('update-only renewal and slot loss', () => {
  it('beat renews its own row and reports success; it inserts nothing', async () => {
    const a = uuidv7();
    await claimServerSlot(h.db, a);
    await h.owner(`update process_heartbeats set heartbeat_at = now() - interval '10 seconds'`);
    const before = (await rows())[0]!.heartbeat_at;
    expect(await beat(h.db, a)).toBe(true);
    const after = await rows();
    expect(after.map((r) => r.instance_id)).toEqual([a]);
    expect(new Date(after[0]!.heartbeat_at).getTime()).toBeGreaterThan(new Date(before).getTime());
    expect(await beat(h.db, uuidv7())).toBe(false); // an instance without a row: nothing is inserted
    expect(await rows()).toHaveLength(1);
  });
  it('after another server claimed the stale slot, beat returns false and never writes the row back', async () => {
    const a = uuidv7();
    await claimServerSlot(h.db, a);
    await h.owner(`update process_heartbeats set heartbeat_at = now() - interval '5 minutes'`);
    const b = uuidv7();
    await claimServerSlot(h.db, b); // removes a's stale row
    expect(await beat(h.db, a)).toBe(false);
    expect(await beat(h.db, a)).toBe(false);
    expect((await rows()).map((r) => r.instance_id)).toEqual([b]);
  });
  it('the writer reports a lost slot once, stops writing, and its clean stop leaves the other server row in place', async () => {
    const a = uuidv7();
    await claimServerSlot(h.db, a);
    const lost: number[] = [];
    const states: string[] = [];
    const hb = startHeartbeat(h.db, a, { intervalMs: 30, onSlotLost: () => lost.push(EXIT_SLOT_LOST), onStateChange: (c) => states.push(c.to) });
    await new Promise((r) => setTimeout(r, 150));
    expect(hb.state()).toBe('normal');
    // What another server's successful claim leaves behind (its own row, this one's removed), set directly: the running writer
    // keeps renewing, so making the row stale first would race with it.
    const b = uuidv7();
    await h.owner(`insert into process_heartbeats (process, instance_id) values ('server', '${b}')`);
    await h.owner(`delete from process_heartbeats where instance_id = '${a}'`);
    await new Promise((r) => setTimeout(r, 400));
    expect(lost).toEqual([3]); // reported once; the bootstrap turns it into a clean shutdown with exit code 3
    expect(hb.state()).toBe('slot_lost');
    expect(hb.isFenced()).toBe(true);
    expect(states.at(-1)).toBe('slot_lost');
    await new Promise((r) => setTimeout(r, 200));
    expect((await rows()).map((r) => r.instance_id)).toEqual([b]); // never written back
    await hb.stop();
    expect((await rows()).map((r) => r.instance_id)).toEqual([b]); // the clean stop removes only its own (absent) row
  });
  it('the recovery ownership check: alone owned; another live server not owned; in MAINTENANCE owned (the startup exception, no wider)', async () => {
    const a = uuidv7();
    await claimServerSlot(h.db, a);
    expect(await slotStillOwned(h.db, a)).toBe(true);
    const other = uuidv7();
    await h.owner(`insert into process_heartbeats (process, instance_id) values ('server', '${other}')`);
    expect(await slotStillOwned(h.db, a)).toBe(false);
    await h.owner(`update process_heartbeats set heartbeat_at = now() - interval '5 minutes' where instance_id = '${other}'`);
    expect(await slotStillOwned(h.db, a)).toBe(true); // a stale row is not a live server
    await h.owner(`update process_heartbeats set heartbeat_at = now() where instance_id = '${other}'`);
    await k.govern(`update system_state set mode = 'MAINTENANCE'`);
    expect(await slotStillOwned(h.db, a)).toBe(true);
  });
});
