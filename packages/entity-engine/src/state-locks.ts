import { and, eq } from "drizzle-orm";
import { workflowStates, type DbOrTx } from "@platform/db";

/**
 * Holds a step for an item about to enter it (#1694). `current_state` has no foreign key, so a
 * step delete that counts the items in it cannot see one still being moved there. A key-share lock
 * conflicts with the delete's lock and with nothing else an edit takes, so either the delete waits
 * and then counts the item, or this waits and then finds the step gone. False when the workflow has
 * no step of that name. `db` must be a transaction for the lock to hold.
 */
export async function lockStateForEntry(
  db: DbOrTx,
  tenantId: string,
  workflowId: string,
  stateName: string,
): Promise<boolean> {
  // Twice: a canvas save may delete a step and add it again under the same name. The read that
  // waited for that save skips the old row and cannot see the new one; the next read can.
  for (let attempt = 0; attempt < 2; attempt++) {
    const [row] = await db
      .select({ id: workflowStates.id })
      .from(workflowStates)
      .where(
        and(
          eq(workflowStates.tenantId, tenantId),
          eq(workflowStates.workflowId, workflowId),
          eq(workflowStates.name, stateName),
        ),
      )
      .for("key share")
      .limit(1);
    if (row) return true;
  }
  return false;
}
