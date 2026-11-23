import type { DatabaseSync } from "node:sqlite";

/**
 * Runs one synchronous SQLite write transaction.
 * Every read, guard and write inside the callback shares the same IMMEDIATE
 * transaction, so a failure rolls the whole unit back instead of leaving
 * half-applied state behind.
 */
export function inImmediateTransaction<T>(db: DatabaseSync, operation: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = operation();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* SQLite already closed the transaction (for example after a fatal error). */
    }
    throw error;
  }
}
