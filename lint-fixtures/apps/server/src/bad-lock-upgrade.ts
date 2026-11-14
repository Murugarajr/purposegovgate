// NEGATIVE FIXTURE: must be rejected by lint (rule 1b). Starting a governance mutation inside an execution transaction is a shared-to-exclusive upgrade.
declare function withExecutionTx(db: unknown, kind: string, fn: (trx: unknown) => Promise<void>): Promise<void>;
declare function withGovernanceTx(db: unknown, fn: (trx: unknown) => Promise<void>): Promise<void>;
export async function bad(db: unknown) {
  await withExecutionTx(db, 'intake', async () => {
    await withGovernanceTx(db, async () => {});
  });
}
