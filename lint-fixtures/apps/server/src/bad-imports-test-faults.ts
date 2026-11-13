// NEGATIVE FIXTURE: production source must not import test-only fault injection. `npm run lint:selftest` requires this to fail.
import { createFaultDb } from '../../../../apps/server/test/db/faults';
export const leaked = createFaultDb;
