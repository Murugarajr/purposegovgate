// NEGATIVE FIXTURE: must fail lint (rule: no database driver in apps/agent).
import { Kysely } from 'kysely';
export const k = Kysely;
