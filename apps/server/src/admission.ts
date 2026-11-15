import { admission, type AdmissionOperation, type SystemMode } from '@pgg/core';
import type { Db } from './db/pool';
import type { Trx } from './db/tx';
// The server side of the admission function (S6 amendment 5). The table of what MAINTENANCE allows lives in `@pgg/core` (`admission`); this only reads the mode inside the caller's
// transaction, so the answer is the one in force when the caller holds its governance lock.
export { admission };
export type { AdmissionOperation, SystemMode };
/** The mode in force now, or undefined for an environment that has not been seeded. */
export async function currentMode(q: Db | Trx): Promise<SystemMode | undefined> {
  return (await (q as Db).selectFrom('system_state').select('mode').executeTakeFirst())?.mode;
}
/** True when `operation` may run now. An unseeded environment has no mode; the caller's own checks refuse it. */
export async function admittedNow(q: Db | Trx, operation: AdmissionOperation): Promise<boolean> {
  const mode = await currentMode(q);
  return mode === undefined || admission(mode, operation).admitted;
}
