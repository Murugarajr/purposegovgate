// Negative fixture: the read views must not import the hosted-call or release code. The lint self-test requires this file to be rejected.
import { runRelease } from '../execute/release';
export const bad = runRelease;
