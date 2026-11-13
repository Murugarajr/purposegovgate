// NEGATIVE FIXTURE: must fail lint (rule: no session-level advisory locks).
export const sql1 = 'select pg_advisory_lock(1)';
export const sql2 = `select pg_try_advisory_lock(${1})`;
