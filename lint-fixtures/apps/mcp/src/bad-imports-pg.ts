// NEGATIVE FIXTURE: must fail lint (rule: no database driver in apps/mcp).
import { Pool } from 'pg';
export const p = new Pool();
