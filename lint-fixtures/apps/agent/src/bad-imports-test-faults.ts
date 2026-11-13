// NEGATIVE FIXTURE: the agent (which has its own rule block) must not import test-only code either.
import { createFaultDb } from '../../../../apps/server/test/db/faults';
export const leaked = createFaultDb;
