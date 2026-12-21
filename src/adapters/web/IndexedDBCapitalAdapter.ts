import type { ICapitalService } from "../factory/interfaces";
import type { CapitalTransactionLink } from "../factory/interfaces/ICapitalService";
import type { CapitalImportDecision, CapitalTransaction } from "../../shared";
import { generateId, getCurrentTimestamp, getDb } from "./database";
import { withSyncTracking, trackDelete } from "./indexedDbHelpers";

function assertNonEmptyString(value: string, fieldName: string): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${fieldName} must be a non-empty string`);
  }
}

export class IndexedDBCapitalAdapter implements ICapitalService {
  /**
   * Read and remove any queued _pendingChanges entries for `(tableName, rowId)`,
   * returning the highest queued version so the next mutation stays strictly monotonic.
   */
  private async consumePendingChanges(
    tableName: string,
    rowId: string,
  ): Promise<number> {
    const db = getDb();
    const existingPending = await db._pendingChanges
      .where({ tableName, rowId })
      .toArray();
    let maxPendingVersion = 0;
    for (const entry of existingPending) {
      if (entry.version > maxPendingVersion) {
        maxPendingVersion = entry.version;
      }
    }
    if (existingPending.length > 0) {
      await db._pendingChanges.where({ tableName, rowId }).delete();
    }
    return maxPendingVersion;
  }

  async createCapitalTransaction(tx: CapitalTransaction): Promise<string> {
    const db = getDb();
    const newTx = withSyncTracking(tx);
    await db.transaction(
      "rw",
      [db.capitalTransactions, db.capitalImportDecisions, db._pendingChanges],
      async () => {
        await db.capitalTransactions.add(newTx);
      },
    );
    return newTx.id!;
  }

  async upsertCapitalTransaction(tx: CapitalTransaction): Promise<string> {
    const db = getDb();
    const rowId = tx.id || generateId();
    await db.transaction(
      "rw",
      [db.capitalTransactions, db.capitalImportDecisions, db._pendingChanges],
      async () => {
        const existingRow = await db.capitalTransactions.get(rowId);
        const maxPendingVersion = await this.consumePendingChanges(
          "capitalTransactions",
          rowId,
        );
        const now = getCurrentTimestamp();
        const record: CapitalTransaction = {
          ...tx,
          id: rowId,
          createdAt: existingRow?.createdAt || tx.createdAt || now,
          syncVersion:
            Math.max(
              existingRow?.syncVersion ?? 0,
              maxPendingVersion,
              tx.syncVersion ?? 0,
            ) + 1,
          syncedAt: undefined,
          deleted: false,
          deletedAt: null,
        };
        await db.capitalTransactions.put(record);
      },
    );
    return rowId;
  }

  async listCapitalTransactions(): Promise<CapitalTransaction[]> {
    const txs = await getDb().capitalTransactions
      .filter((t) => !t.deleted)
      .toArray();
    return txs.sort((a, b) => a.date - b.date);
  }

  async getCapitalTransactionsBySourceRef(
    sourceRef: string,
  ): Promise<CapitalTransaction[]> {
    const txs = await getDb().capitalTransactions
      .where("sourceRef")
      .equals(sourceRef)
      .filter((t) => !t.deleted)
      .toArray();
    return txs.sort((a, b) => a.date - b.date);
  }

  async linkCapitalTransaction(
    id: string,
    link: CapitalTransactionLink,
  ): Promise<void> {
    assertNonEmptyString(id, "id");
    assertNonEmptyString(link.sourceRef, "sourceRef");
    assertNonEmptyString(link.sourceFingerprint, "sourceFingerprint");

    const db = getDb();
    await db.transaction(
      "rw",
      [db.capitalTransactions, db.capitalImportDecisions, db._pendingChanges],
      async () => {
        const existing = await db.capitalTransactions.get(id);
        if (!existing || existing.deleted) {
          throw new Error(`Capital transaction not found: ${id}`);
        }
        const maxPendingVersion = await this.consumePendingChanges(
          "capitalTransactions",
          id,
        );
        const updated: CapitalTransaction = {
          ...existing,
          source: "money-insight",
          sourceRef: link.sourceRef,
          sourceFingerprint: link.sourceFingerprint,
          syncVersion:
            Math.max(existing.syncVersion || 0, maxPendingVersion) + 1,
          syncedAt: undefined,
          deleted: false,
          deletedAt: null,
        };
        await db.capitalTransactions.put(updated);
      },
    );
  }

  async unlinkCapitalTransaction(id: string): Promise<void> {
    assertNonEmptyString(id, "id");

    const db = getDb();
    await db.transaction(
      "rw",
      [db.capitalTransactions, db.capitalImportDecisions, db._pendingChanges],
      async () => {
        const existing = await db.capitalTransactions.get(id);
        if (!existing || existing.deleted) {
          throw new Error(`Capital transaction not found: ${id}`);
        }
        const maxPendingVersion = await this.consumePendingChanges(
          "capitalTransactions",
          id,
        );
        const updated: CapitalTransaction = {
          ...existing,
          source: "manual",
          syncVersion:
            Math.max(existing.syncVersion || 0, maxPendingVersion) + 1,
          syncedAt: undefined,
          deleted: false,
          deletedAt: null,
        };
        delete updated.sourceRef;
        delete updated.sourceFingerprint;
        await db.capitalTransactions.put(updated);
      },
    );
  }

  async deleteCapitalTransaction(id: string): Promise<void> {
    const db = getDb();
    await db.transaction(
      "rw",
      [db.capitalTransactions, db.capitalImportDecisions, db._pendingChanges],
      async () => {
        const tx = await db.capitalTransactions.get(id);
        if (!tx) return;
        const maxPendingVersion = await this.consumePendingChanges(
          "capitalTransactions",
          id,
        );
        await trackDelete(
          "capitalTransactions",
          id,
          Math.max(tx.syncVersion || 0, maxPendingVersion),
        );
        await db.capitalTransactions.delete(id);
      },
    );
  }

  async listImportDecisions(): Promise<CapitalImportDecision[]> {
    const decisions = await getDb().capitalImportDecisions
      .filter((d) => !d.deleted)
      .toArray();
    return decisions.sort((a, b) => a.decidedAt - b.decidedAt);
  }

  async ignoreImport(sourceRef: string, id: string): Promise<string> {
    assertNonEmptyString(sourceRef, "sourceRef");
    assertNonEmptyString(id, "id");

    const db = getDb();
    await db.transaction(
      "rw",
      [db.capitalTransactions, db.capitalImportDecisions, db._pendingChanges],
      async () => {
        const existingRow = await db.capitalImportDecisions.get(id);
        const maxPendingVersion = await this.consumePendingChanges(
          "capitalImportDecisions",
          id,
        );
        const record: CapitalImportDecision = {
          id,
          sourceRef,
          decision: "ignored",
          decidedAt: getCurrentTimestamp(),
          syncVersion:
            Math.max(existingRow?.syncVersion ?? 0, maxPendingVersion) + 1,
          syncedAt: undefined,
          deleted: false,
          deletedAt: null,
        };
        await db.capitalImportDecisions.put(record);
      },
    );
    return id;
  }

  async unignoreImport(id: string): Promise<void> {
    const db = getDb();
    await db.transaction(
      "rw",
      [db.capitalTransactions, db.capitalImportDecisions, db._pendingChanges],
      async () => {
        const existing = await db.capitalImportDecisions.get(id);
        if (!existing) return;
        const maxPendingVersion = await this.consumePendingChanges(
          "capitalImportDecisions",
          id,
        );
        await trackDelete(
          "capitalImportDecisions",
          id,
          Math.max(existing.syncVersion || 0, maxPendingVersion),
        );
        await db.capitalImportDecisions.delete(id);
      },
    );
  }
}
