import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { deleteCurrentDb, initDb } from "../adapters/web/database";
import { IndexedDBCapitalAdapter } from "../adapters/web/IndexedDBCapitalAdapter";
import type { CapitalTransaction, InvestmentFlow } from "../shared";
import {
  applyChanged,
  applyChangedKeepManual,
  applyConflictKeep,
  applyGone,
  applyIgnore,
  applyImport,
  applyLink,
  applyUnignore,
  applyUnlink,
  CapitalImportError,
} from "./capital-import-apply";
import { flowDateToUnixSeconds, reconcile } from "./capital-import-reconcile";
import { miFlowIgnoreDecisionId, miFlowRowId } from "./uuid-v5";

const NOW = 1_741_000_000;

function makeFlow(overrides: Partial<InvestmentFlow> = {}): InvestmentFlow {
  return {
    legTxId: overrides.legTxId ?? "leg-1",
    transferId: overrides.transferId ?? "tr-1",
    direction: overrides.direction ?? "in",
    amount: overrides.amount ?? 1_000_000,
    currency: overrides.currency ?? "VND",
    date: overrides.date ?? "2025-03-01",
    accountId: overrides.accountId ?? "acc-1",
    accountName: overrides.accountName ?? "Brokerage",
    fingerprint: overrides.fingerprint ?? "fp-1",
  };
}

function makeManualRow(
  overrides: Partial<CapitalTransaction> = {},
): CapitalTransaction {
  return {
    id: overrides.id ?? "manual-1",
    type: overrides.type ?? "pay-in",
    amount: overrides.amount ?? 1_002_000,
    currency: overrides.currency ?? "VND",
    baseCurrencyAmount: overrides.baseCurrencyAmount ?? 1_002_000,
    date: overrides.date ?? flowDateToUnixSeconds("2025-03-02"),
    notes: overrides.notes ?? "My manual note",
    source: "manual",
    createdAt: overrides.createdAt ?? NOW - 100,
    syncVersion: 1,
    ...overrides,
  };
}

describe("capital-import-apply (with fake-indexeddb)", () => {
  let adapter: IndexedDBCapitalAdapter;
  const convertIdentity = vi.fn(async (amount: number) => amount * 1);

  beforeEach(async () => {
    await deleteCurrentDb();
    await initDb("test-user");
    adapter = new IndexedDBCapitalAdapter();
    convertIdentity.mockClear();
  });

  it("imports a flow with deterministic UUIDv5 and is idempotent on repeat calls", async () => {
    const flow = makeFlow({ legTxId: "leg-det" });
    const expectedId = await miFlowRowId("leg-det");

    const first = await applyImport(flow, "VND", adapter, {
      now: NOW,
      convertCurrencyFn: convertIdentity,
    });
    const second = await applyImport(flow, "VND", adapter, {
      now: NOW + 10,
      convertCurrencyFn: convertIdentity,
    });

    expect(first).toEqual({ applied: true, id: expectedId });
    expect(second).toEqual({ applied: false, id: expectedId });
    expect(convertIdentity).toHaveBeenCalledTimes(1);

    const rows = await adapter.listCapitalTransactions();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: expectedId,
      type: "pay-in",
      amount: 1_000_000,
      currency: "VND",
      baseCurrencyAmount: 1_000_000,
      date: 1740805200,
      source: "money-insight",
      sourceRef: "leg-det",
      sourceFingerprint: "fp-1",
      notes: "Money Insight: Brokerage",
    });

    const reconciled = await reconcile([flow], rows, [], { now: NOW });
    expect(reconciled.new).toHaveLength(0);
    expect(reconciled.changed).toHaveLength(0);
    expect(reconciled.gone).toHaveLength(0);
    expect(reconciled.linkedOk).toHaveLength(1);
  });

  it("throws UNSUPPORTED_CURRENCY without writing or converting when flow or base currency is unsupported", async () => {
    const unsupportedFlow = makeFlow({ legTxId: "leg-btc", currency: "BTC" });
    await expect(
      applyImport(unsupportedFlow, "VND", adapter, {
        now: NOW,
        convertCurrencyFn: convertIdentity,
      }),
    ).rejects.toMatchObject({
      code: "UNSUPPORTED_CURRENCY",
    });

    await expect(
      applyImport(makeFlow(), "AUD" as never, adapter, {
        now: NOW,
        convertCurrencyFn: convertIdentity,
      }),
    ).rejects.toBeInstanceOf(CapitalImportError);

    expect(convertIdentity).not.toHaveBeenCalled();
    expect(await adapter.listCapitalTransactions()).toHaveLength(0);
  });

  it("links a manual row while preserving manual amount/date/currency, then unlinks back to manual", async () => {
    const flow = makeFlow({
      legTxId: "leg-link",
      amount: 1_000_000,
      date: "2025-03-01",
      fingerprint: "fp-link",
    });
    const manual = makeManualRow({
      id: "man-link",
      amount: 1_002_000,
      baseCurrencyAmount: 1_002_000,
      date: flowDateToUnixSeconds("2025-03-02"),
      notes: "Bank transfer fee included",
    });
    await adapter.createCapitalTransaction(manual);

    const linkRes = await applyLink(flow, "man-link", adapter);
    expect(linkRes).toEqual({ applied: true, id: "man-link" });

    // Repeating link is a no-op
    expect(await applyLink(flow, "man-link", adapter)).toEqual({
      applied: false,
      id: "man-link",
    });

    let rows = await adapter.listCapitalTransactions();
    expect(rows[0]).toMatchObject({
      id: "man-link",
      amount: 1_002_000,
      baseCurrencyAmount: 1_002_000,
      date: flowDateToUnixSeconds("2025-03-02"),
      notes: "Bank transfer fee included",
      source: "money-insight",
      sourceRef: "leg-link",
      sourceFingerprint: "fp-link",
    });

    // Reconciles cleanly as linkedOk with variance = +2000
    const rec = await reconcile([flow], rows, [], { now: NOW });
    expect(rec.changed).toHaveLength(0);
    expect(rec.linkedOk).toHaveLength(1);
    expect(rec.linkedOk[0].isLinkedManual).toBe(true);
    expect(rec.linkedOk[0].linkedVariance).toBe(2_000);

    // Unlink restores source=manual and clears sourceRef/sourceFingerprint
    expect(await applyUnlink("man-link", adapter)).toEqual({
      applied: true,
      id: "man-link",
    });
    expect(await applyUnlink("man-link", adapter)).toEqual({
      applied: false,
      id: "man-link",
    });

    rows = await adapter.listCapitalTransactions();
    expect(rows[0].source).toBe("manual");
    expect(rows[0].sourceRef).toBeUndefined();
    expect(rows[0].sourceFingerprint).toBeUndefined();
  });

  it("rejects linking a row of mismatched type or already linked to another flow", async () => {
    await adapter.createCapitalTransaction(
      makeManualRow({ id: "man-wd", type: "withdraw" }),
    );
    await expect(
      applyLink(makeFlow({ direction: "in" }), "man-wd", adapter),
    ).rejects.toThrow("Cannot link withdraw row");

    await adapter.createCapitalTransaction(
      makeManualRow({
        id: "man-other",
        source: "money-insight",
        sourceRef: "other-flow",
        sourceFingerprint: "fp-other",
      }),
    );
    await expect(
      applyLink(makeFlow({ legTxId: "leg-new" }), "man-other", adapter),
    ).rejects.toThrow("already linked to another flow");
  });

  it("handles applyChanged (overwrite) and applyChangedKeepManual (preserve manual values)", async () => {
    const flowV1 = makeFlow({
      legTxId: "leg-chg",
      amount: 1_000_000,
      fingerprint: "fp-v1",
    });
    const flowV2 = makeFlow({
      legTxId: "leg-chg",
      amount: 1_200_000,
      date: "2025-03-05",
      fingerprint: "fp-v2",
    });

    // Guard unsupported currency on applyChanged before DB write or FX conversion
    const rowId = await miFlowRowId("leg-chg");
    await applyImport(flowV1, "VND", adapter, {
      now: NOW,
      convertCurrencyFn: convertIdentity,
    });
    const beforeBadCurrency = (await adapter.listCapitalTransactions())[0];
    convertIdentity.mockClear();
    await expect(
      applyChanged({ ...flowV2, currency: "XYZ" }, rowId, "VND", adapter, {
        convertCurrencyFn: convertIdentity,
      }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_CURRENCY" });
    expect(convertIdentity).not.toHaveBeenCalled();
    expect((await adapter.listCapitalTransactions())[0]).toEqual(
      beforeBadCurrency,
    );

    // Overwrite with MI
    const overwriteRes = await applyChanged(flowV2, rowId, "VND", adapter, {
      convertCurrencyFn: async (amount) => amount * 2,
    });
    expect(overwriteRes).toEqual({ applied: true, id: rowId });
    expect(
      await applyChanged(flowV2, rowId, "VND", adapter, {
        convertCurrencyFn: convertIdentity,
      }),
    ).toEqual({ applied: false, id: rowId });

    let row = (await adapter.listCapitalTransactions())[0];
    expect(row).toMatchObject({
      amount: 1_200_000,
      baseCurrencyAmount: 2_400_000,
      date: flowDateToUnixSeconds("2025-03-05"),
      sourceFingerprint: "fp-v2",
    });

    // Linked manual row: keep manual & update fingerprint
    await deleteCurrentDb();
    await initDb("test-user");
    adapter = new IndexedDBCapitalAdapter();
    await adapter.createCapitalTransaction(
      makeManualRow({
        id: "man-chg",
        amount: 999_000,
        baseCurrencyAmount: 999_000,
        date: flowDateToUnixSeconds("2025-03-01"),
      }),
    );
    await applyLink(flowV1, "man-chg", adapter);
    const keepRes = await applyChangedKeepManual(flowV2, "man-chg", adapter);
    expect(keepRes).toEqual({ applied: true, id: "man-chg" });
    expect(await applyChangedKeepManual(flowV2, "man-chg", adapter)).toEqual({
      applied: false,
      id: "man-chg",
    });

    row = (await adapter.listCapitalTransactions())[0];
    expect(row).toMatchObject({
      id: "man-chg",
      amount: 999_000,
      baseCurrencyAmount: 999_000,
      date: flowDateToUnixSeconds("2025-03-01"),
      sourceFingerprint: "fp-v2",
    });
  });

  it("ignores and unignores flows with deterministic decision IDs", async () => {
    const flow = makeFlow({ legTxId: "leg-ign" });
    const expectedDecId = await miFlowIgnoreDecisionId("leg-ign");

    expect(await applyIgnore(flow, adapter)).toEqual({
      applied: true,
      id: expectedDecId,
    });
    expect(await applyIgnore(flow, adapter)).toEqual({
      applied: false,
      id: expectedDecId,
    });

    const decisions = await adapter.listImportDecisions();
    expect(decisions).toHaveLength(1);
    let rec = await reconcile([flow], [], decisions, { now: NOW });
    expect(rec.ignored).toHaveLength(1);
    expect(rec.new).toHaveLength(0);

    expect(await applyUnignore(expectedDecId, adapter)).toEqual({
      applied: true,
      id: expectedDecId,
    });
    expect(await applyUnignore(expectedDecId, adapter)).toEqual({
      applied: false,
    });

    rec = await reconcile(
      [flow],
      [],
      await adapter.listImportDecisions(),
      { now: NOW },
    );
    expect(rec.ignored).toHaveLength(0);
    expect(rec.new).toHaveLength(1);
  });

  it("resolves gone rows via delete or unlink, and resolves conflicts leaving exactly one row", async () => {
    const flow = makeFlow({ legTxId: "leg-gone" });
    const autoId = await miFlowRowId("leg-gone");
    await applyImport(flow, "VND", adapter, {
      now: NOW,
      convertCurrencyFn: convertIdentity,
    });

    expect(await applyGone(autoId, adapter, "delete")).toEqual({
      applied: true,
      id: autoId,
    });
    expect(await applyGone(autoId, adapter, "delete")).toEqual({
      applied: false,
    });
    expect(await adapter.listCapitalTransactions()).toHaveLength(0);

    // Delete mode refuses to remove manual rows (explicit source and omitted source)
    await adapter.createCapitalTransaction(
      makeManualRow({ id: "man-safe-1", source: "manual" }),
    );
    await adapter.createCapitalTransaction(
      makeManualRow({ id: "man-safe-2", source: undefined }),
    );
    expect(await applyGone("man-safe-1", adapter, "delete")).toEqual({
      applied: false,
    });
    expect(await applyGone("man-safe-2", adapter, "delete")).toEqual({
      applied: false,
    });
    expect(
      (await adapter.listCapitalTransactions()).map((r) => r.id).sort(),
    ).toEqual(["man-safe-1", "man-safe-2"]);
    await adapter.deleteCapitalTransaction("man-safe-1");
    await adapter.deleteCapitalTransaction("man-safe-2");

    // Unlink mode on gone row preserves row as manual
    await adapter.createCapitalTransaction(
      makeManualRow({
        id: "man-gone",
        source: "money-insight",
        sourceRef: "leg-gone-2",
        sourceFingerprint: "fp-2",
      }),
    );
    expect(await applyGone("man-gone", adapter, "unlink")).toEqual({
      applied: true,
      id: "man-gone",
    });
    const afterUnlink = await adapter.listCapitalTransactions();
    expect(afterUnlink).toHaveLength(1);
    expect(afterUnlink[0].source).toBe("manual");
    expect(afterUnlink[0].sourceRef).toBeUndefined();

    // Two-device conflict resolution
    const conflictFlow = makeFlow({ legTxId: "leg-conf" });
    const importedId = await miFlowRowId("leg-conf");
    await applyImport(conflictFlow, "VND", adapter, {
      now: NOW,
      convertCurrencyFn: convertIdentity,
    });
    await adapter.createCapitalTransaction(
      makeManualRow({
        id: "device-a-manual",
        source: "money-insight",
        sourceRef: "leg-conf",
        sourceFingerprint: "fp-1",
      }),
    );

    const confRes = await applyConflictKeep(
      "leg-conf",
      "device-a-manual",
      adapter,
    );
    expect(confRes).toEqual({ applied: true, deletedIds: [importedId] });
    expect(
      await applyConflictKeep("leg-conf", "device-a-manual", adapter),
    ).toEqual({ applied: false, deletedIds: [] });

    const remaining =
      await adapter.getCapitalTransactionsBySourceRef("leg-conf");
    expect(remaining.map((r) => r.id)).toEqual(["device-a-manual"]);
  });
});
