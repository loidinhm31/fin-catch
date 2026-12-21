import "fake-indexeddb/auto";
import Dexie from "dexie";
import { beforeEach, describe, expect, it } from "vitest";
import {
  deleteCurrentDb,
  FinCatchDatabase,
  getDb,
  initDb,
} from "./database";
import { IndexedDBCapitalAdapter } from "./IndexedDBCapitalAdapter";
import { IndexedDBSyncStorage } from "./sync/IndexedDBSyncStorage";
import type { CapitalTransaction, PullRecord } from "../../shared";

function makeTx(
  overrides: Partial<CapitalTransaction> = {},
): CapitalTransaction {
  return {
    id: overrides.id ?? "cap-1",
    type: overrides.type ?? "pay-in",
    amount: overrides.amount ?? 1000000,
    currency: overrides.currency ?? "VND",
    baseCurrencyAmount: overrides.baseCurrencyAmount ?? 1000000,
    date: overrides.date ?? 1700000000,
    createdAt: overrides.createdAt ?? 1700000000,
    syncVersion: overrides.syncVersion ?? 0,
    ...overrides,
  };
}

describe("Dexie v3 -> v4 upgrade & IndexedDBSyncStorage integration", () => {
  beforeEach(async () => {
    await deleteCurrentDb();
    await Dexie.delete("FinCatchUpgradeTestDB");
  });

  it("opens an existing v3 DB as v4 with all rows intact and adds sourceRef index and capitalImportDecisions", async () => {
    const legacyDb = new Dexie("FinCatchUpgradeTestDB");
    legacyDb.version(3).stores({
      portfolios: "id, createdAt, syncVersion, syncedAt, deleted",
      portfolioEntries:
        "id, portfolioId, assetType, symbol, createdAt, syncVersion, syncedAt, deleted",
      couponPayments: "id, entryId, paymentDate, syncVersion, syncedAt, deleted",
      sellTransactions:
        "id, entryId, portfolioId, sellDate, syncVersion, syncedAt, deleted",
      capitalTransactions:
        "id, type, date, referenceId, syncVersion, syncedAt, deleted",
      _syncMeta: "key",
      _pendingChanges: "++id, tableName, rowId",
    });
    await legacyDb.open();
    await legacyDb.table("capitalTransactions").add({
      id: "legacy-1",
      type: "pay-in",
      amount: 5000000,
      currency: "VND",
      baseCurrencyAmount: 5000000,
      notes: "Before v4",
      date: 1700000000,
      createdAt: 1700000000,
      syncVersion: 3,
      syncedAt: 1700000100,
      deleted: false,
      deletedAt: null,
    });
    legacyDb.close();

    const upgradedDb = new FinCatchDatabase("FinCatchUpgradeTestDB");
    await upgradedDb.open();
    expect(upgradedDb.verno).toBe(4);

    const existing = await upgradedDb.capitalTransactions.get("legacy-1");
    expect(existing).toEqual({
      id: "legacy-1",
      type: "pay-in",
      amount: 5000000,
      currency: "VND",
      baseCurrencyAmount: 5000000,
      notes: "Before v4",
      date: 1700000000,
      createdAt: 1700000000,
      syncVersion: 3,
      syncedAt: 1700000100,
      deleted: false,
      deletedAt: null,
    });

    // sourceRef index and capitalImportDecisions table work
    await upgradedDb.capitalImportDecisions.put({
      id: "dec-1",
      sourceRef: "mi-1",
      decision: "ignored",
      decidedAt: 1700000200,
      syncVersion: 1,
      deleted: false,
      deletedAt: null,
    });
    const byRef = await upgradedDb.capitalTransactions
      .where("sourceRef")
      .equals("non-existent")
      .toArray();
    expect(byRef).toEqual([]);
    expect(await upgradedDb.capitalImportDecisions.get("dec-1")).toBeDefined();

    upgradedDb.close();
    await Dexie.delete("FinCatchUpgradeTestDB");
  });

  it("sync storage pushes, counts, marks synced, and applies remote capitalTransactions & capitalImportDecisions without NotFoundError", async () => {
    await initDb("test-user-sync");
    const adapter = new IndexedDBCapitalAdapter();
    const storage = new IndexedDBSyncStorage();

    await adapter.upsertCapitalTransaction(
      makeTx({
        id: "cap-mi-1",
        source: "money-insight",
        sourceRef: "mi-leg-1",
        sourceFingerprint: "v1|pay-in|1000000|VND|1700000000",
      }),
    );
    await adapter.ignoreImport("mi-leg-2", "dec-mi-2");

    expect(await storage.getPendingChangesCount()).toBe(2);
    const pending = await storage.getPendingChanges();
    expect(pending).toHaveLength(2);

    const capPending = pending.find((p) => p.tableName === "capitalTransactions");
    expect(capPending?.data).toMatchObject({
      source: "money-insight",
      sourceRef: "mi-leg-1",
      sourceFingerprint: "v1|pay-in|1000000|VND|1700000000",
    });

    const decPending = pending.find(
      (p) => p.tableName === "capitalImportDecisions",
    );
    expect(decPending).toEqual({
      tableName: "capitalImportDecisions",
      rowId: "dec-mi-2",
      data: {
        sourceRef: "mi-leg-2",
        decision: "ignored",
        decidedAt: expect.any(Number),
      },
      version: 1,
      deleted: false,
    });

    await storage.markSynced([
      { tableName: "capitalTransactions", rowId: "cap-mi-1" },
      { tableName: "capitalImportDecisions", rowId: "dec-mi-2" },
    ]);
    expect(await storage.getPendingChangesCount()).toBe(0);

    // Apply remote create/update and remote delete including null optional fields
    const pullRecords: PullRecord[] = [
      {
        tableName: "capitalTransactions",
        rowId: "cap-remote-1",
        data: {
          type: "withdraw",
          amount: 200000,
          currency: "VND",
          baseCurrencyAmount: 200000,
          source: "manual",
          sourceRef: null,
          sourceFingerprint: null,
          date: 1700000500,
          createdAt: 1700000500,
        },
        version: 2,
        syncedAt: "2026-12-19T00:00:00Z",
        deleted: false,
      },
      {
        tableName: "capitalImportDecisions",
        rowId: "dec-remote-1",
        data: {
          sourceRef: "mi-leg-3",
          decision: "ignored",
          decidedAt: 1700000600,
        },
        version: 1,
        syncedAt: "2026-12-19T00:00:00Z",
        deleted: false,
      },
      {
        tableName: "capitalImportDecisions",
        rowId: "dec-mi-2",
        data: {},
        version: 2,
        syncedAt: "2026-12-19T00:00:00Z",
        deleted: true,
      },
    ];

    await storage.applyRemoteChanges(pullRecords);

    const remoteCap = await getDb().capitalTransactions.get("cap-remote-1");
    expect(remoteCap?.source).toBe("manual");
    expect("sourceRef" in (remoteCap ?? {})).toBe(false);
    expect("sourceFingerprint" in (remoteCap ?? {})).toBe(false);

    expect(await getDb().capitalImportDecisions.get("dec-mi-2")).toBeUndefined();
    const remoteDec = await getDb().capitalImportDecisions.get("dec-remote-1");
    expect(remoteDec?.sourceRef).toBe("mi-leg-3");
    expect(remoteDec?.decision).toBe("ignored");
    expect("createdAt" in (remoteDec ?? {})).toBe(false);
  });
});

describe("IndexedDBCapitalAdapter", () => {
  let adapter: IndexedDBCapitalAdapter;
  let storage: IndexedDBSyncStorage;

  beforeEach(async () => {
    await deleteCurrentDb();
    await initDb("test-user-capital");
    adapter = new IndexedDBCapitalAdapter();
    storage = new IndexedDBSyncStorage();
  });

  it("upsertCapitalTransaction twice with same id leaves one row, latest values, and pending change queued", async () => {
    const id = await adapter.upsertCapitalTransaction(
      makeTx({
        id: "det-uuid-1",
        amount: 1000000,
        baseCurrencyAmount: 1000000,
        notes: "Initial",
        source: "money-insight",
        sourceRef: "mi-leg-1",
        sourceFingerprint: "fp-1",
        createdAt: 1700000001,
      }),
    );
    expect(id).toBe("det-uuid-1");

    await adapter.upsertCapitalTransaction(
      makeTx({
        id: "det-uuid-1",
        amount: 1500000,
        baseCurrencyAmount: 1500000,
        notes: "Updated",
        source: "money-insight",
        sourceRef: "mi-leg-1",
        sourceFingerprint: "fp-2",
        createdAt: 1700000999,
      }),
    );

    const all = await adapter.listCapitalTransactions();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      id: "det-uuid-1",
      amount: 1500000,
      baseCurrencyAmount: 1500000,
      notes: "Updated",
      source: "money-insight",
      sourceRef: "mi-leg-1",
      sourceFingerprint: "fp-2",
      createdAt: 1700000001,
      syncVersion: 2,
      syncedAt: undefined,
      deleted: false,
      deletedAt: null,
    });

    const pending = await storage.getPendingChanges();
    expect(pending).toHaveLength(1);
    expect(pending[0].version).toBe(2);
  });

  it("deleting a deterministic row then re-upserting before sync clears stale delete in _pendingChanges and bumps syncVersion", async () => {
    await adapter.upsertCapitalTransaction(
      makeTx({
        id: "det-uuid-2",
        source: "money-insight",
        sourceRef: "mi-leg-2",
        sourceFingerprint: "fp-1",
      }),
    );

    // Delete before sync — queues pending delete at version 2
    await adapter.deleteCapitalTransaction("det-uuid-2");
    expect(await adapter.listCapitalTransactions()).toHaveLength(0);

    const deletesBeforeReupsert = await getDb()
      ._pendingChanges.where({ tableName: "capitalTransactions", rowId: "det-uuid-2" })
      .toArray();
    expect(deletesBeforeReupsert).toHaveLength(1);
    expect(deletesBeforeReupsert[0].operation).toBe("delete");
    expect(deletesBeforeReupsert[0].version).toBe(2);

    // Re-upsert before sync — clears stale delete and bumps syncVersion > 2
    await adapter.upsertCapitalTransaction(
      makeTx({
        id: "det-uuid-2",
        amount: 2000000,
        baseCurrencyAmount: 2000000,
        source: "money-insight",
        sourceRef: "mi-leg-2",
        sourceFingerprint: "fp-2",
      }),
    );

    const pendingAfter = await getDb()
      ._pendingChanges.where({ tableName: "capitalTransactions", rowId: "det-uuid-2" })
      .toArray();
    expect(pendingAfter).toHaveLength(0);

    const row = await getDb().capitalTransactions.get("det-uuid-2");
    expect(row?.syncVersion).toBe(3);
    expect(row?.syncedAt).toBeUndefined();
    expect(row?.deleted).toBe(false);

    const syncRecords = await storage.getPendingChanges();
    expect(syncRecords).toHaveLength(1);
    expect(syncRecords[0].deleted).toBe(false);
    expect(syncRecords[0].version).toBe(3);
  });

  it("linkCapitalTransaction and unlinkCapitalTransaction update source fields, preserve id/amount/date, and queue sync", async () => {
    await adapter.createCapitalTransaction(
      makeTx({
        id: "manual-1",
        amount: 3000000,
        baseCurrencyAmount: 3000000,
        date: 1700001111,
        source: "manual",
      }),
    );
    await storage.markSynced([
      { tableName: "capitalTransactions", rowId: "manual-1" },
    ]);

    await adapter.linkCapitalTransaction("manual-1", {
      sourceRef: "mi-leg-9",
      sourceFingerprint: "fp-9",
    });

    const linked = await adapter.getCapitalTransactionsBySourceRef("mi-leg-9");
    expect(linked).toHaveLength(1);
    expect(linked[0]).toMatchObject({
      id: "manual-1",
      amount: 3000000,
      date: 1700001111,
      source: "money-insight",
      sourceRef: "mi-leg-9",
      sourceFingerprint: "fp-9",
      syncVersion: 2,
      syncedAt: undefined,
    });

    await storage.markSynced([
      { tableName: "capitalTransactions", rowId: "manual-1" },
    ]);

    await adapter.unlinkCapitalTransaction("manual-1");

    expect(await adapter.getCapitalTransactionsBySourceRef("mi-leg-9")).toEqual(
      [],
    );
    const unlinked = await getDb().capitalTransactions.get("manual-1");
    expect(unlinked?.source).toBe("manual");
    expect(unlinked?.sourceRef).toBeUndefined();
    expect(unlinked?.sourceFingerprint).toBeUndefined();
    expect(unlinked?.syncVersion).toBe(3);
    expect(unlinked?.syncedAt).toBeUndefined();

    const pending = await storage.getPendingChanges();
    expect(pending).toHaveLength(1);
    expect(pending[0].data).toMatchObject({
      source: "manual",
      sourceRef: null,
      sourceFingerprint: null,
    });
  });

  it("ignoreImport, listImportDecisions, unignoreImport, and re-ignore before sync keep _pendingChanges consistent", async () => {
    await adapter.ignoreImport("mi-leg-10", "ignore-uuid-10");
    // Seed a soft-deleted decision directly to verify listImportDecisions filters deleted rows
    await getDb().capitalImportDecisions.put({
      id: "ignore-deleted",
      sourceRef: "mi-leg-deleted",
      decision: "ignored",
      decidedAt: 1700000000,
      syncVersion: 1,
      deleted: true,
      deletedAt: 1700000005,
    });

    const listed = await adapter.listImportDecisions();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      id: "ignore-uuid-10",
      sourceRef: "mi-leg-10",
      decision: "ignored",
      syncVersion: 1,
    });

    // Unignore before sync -> local row deleted, tombstone queued at version 2
    await adapter.unignoreImport("ignore-uuid-10");
    expect(await adapter.listImportDecisions()).toHaveLength(0);

    const pendingDelete = await getDb()
      ._pendingChanges.where({
        tableName: "capitalImportDecisions",
        rowId: "ignore-uuid-10",
      })
      .toArray();
    expect(pendingDelete).toHaveLength(1);
    expect(pendingDelete[0].operation).toBe("delete");
    expect(pendingDelete[0].version).toBe(2);

    // Re-ignore before sync -> clears pending delete and sets syncVersion = 3
    await adapter.ignoreImport("mi-leg-10", "ignore-uuid-10");

    const pendingAfterReignore = await getDb()
      ._pendingChanges.where({
        tableName: "capitalImportDecisions",
        rowId: "ignore-uuid-10",
      })
      .toArray();
    expect(pendingAfterReignore).toHaveLength(0);

    const reignored = await adapter.listImportDecisions();
    expect(reignored).toHaveLength(1);
    expect(reignored[0].syncVersion).toBe(3);
    expect(reignored[0].syncedAt).toBeUndefined();
    expect(reignored[0].deleted).toBe(false);

    // Only one pending operation per row after delete
    await adapter.unignoreImport("ignore-uuid-10");
    const afterSecondUnignore = await getDb()
      ._pendingChanges.where({
        tableName: "capitalImportDecisions",
        rowId: "ignore-uuid-10",
      })
      .toArray();
    expect(afterSecondUnignore).toHaveLength(1);
    expect(afterSecondUnignore[0].operation).toBe("delete");
    expect(afterSecondUnignore[0].version).toBe(4);
  });

  it("rejects empty/whitespace arguments and missing/deleted rows, and no-ops cleanly on missing deletes", async () => {
    await expect(
      adapter.linkCapitalTransaction("", {
        sourceRef: "mi-1",
        sourceFingerprint: "fp-1",
      }),
    ).rejects.toThrow(/id must be a non-empty string/i);
    await expect(
      adapter.linkCapitalTransaction("manual-1", {
        sourceRef: "   ",
        sourceFingerprint: "fp-1",
      }),
    ).rejects.toThrow(/sourceRef must be a non-empty string/i);
    await expect(
      adapter.linkCapitalTransaction("manual-1", {
        sourceRef: "mi-1",
        sourceFingerprint: "",
      }),
    ).rejects.toThrow(/sourceFingerprint must be a non-empty string/i);
    await expect(
      adapter.linkCapitalTransaction("does-not-exist", {
        sourceRef: "mi-1",
        sourceFingerprint: "fp-1",
      }),
    ).rejects.toThrow(/Capital transaction not found: does-not-exist/);

    await expect(adapter.unlinkCapitalTransaction("")).rejects.toThrow(
      /id must be a non-empty string/i,
    );
    await expect(
      adapter.unlinkCapitalTransaction("does-not-exist"),
    ).rejects.toThrow(/Capital transaction not found: does-not-exist/);

    // Soft-deleted row should also be rejected by link/unlink
    await getDb().capitalTransactions.put(
      makeTx({
        id: "soft-deleted-1",
        deleted: true,
        deletedAt: 1700000010,
      }),
    );
    await expect(
      adapter.linkCapitalTransaction("soft-deleted-1", {
        sourceRef: "mi-1",
        sourceFingerprint: "fp-1",
      }),
    ).rejects.toThrow(/Capital transaction not found: soft-deleted-1/);
    await expect(
      adapter.unlinkCapitalTransaction("soft-deleted-1"),
    ).rejects.toThrow(/Capital transaction not found: soft-deleted-1/);

    await expect(adapter.ignoreImport("", "dec-1")).rejects.toThrow(
      /sourceRef must be a non-empty string/i,
    );
    await expect(adapter.ignoreImport("mi-1", "  ")).rejects.toThrow(
      /id must be a non-empty string/i,
    );

    // Missing delete/unignore should be safe no-ops with zero _pendingChanges
    await adapter.deleteCapitalTransaction("missing-cap-id");
    await adapter.unignoreImport("missing-dec-id");
    expect(await getDb()._pendingChanges.count()).toBe(0);
  });
});
