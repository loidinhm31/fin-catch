import { describe, expect, it } from "vitest";
import type {
  CapitalImportDecision,
  CapitalTransaction,
  InvestmentFlow,
} from "../shared";
import {
  flowDateToUnixSeconds,
  reconcile,
} from "./capital-import-reconcile";
import { miFlowIgnoreDecisionId, miFlowRowId } from "./uuid-v5";

const NOW = 1_741_000_000;
const DAY = 86_400;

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

function makeRow(
  overrides: Partial<CapitalTransaction> = {},
): CapitalTransaction {
  return {
    id: overrides.id ?? "manual-1",
    type: overrides.type ?? "pay-in",
    amount: overrides.amount ?? 1_000_000,
    currency: overrides.currency ?? "VND",
    baseCurrencyAmount: overrides.baseCurrencyAmount ?? 1_000_000,
    date: overrides.date ?? flowDateToUnixSeconds("2025-03-01"),
    createdAt: overrides.createdAt ?? 1_740_805_200,
    syncVersion: overrides.syncVersion ?? 1,
    ...overrides,
  };
}

function makeDecision(
  overrides: Partial<CapitalImportDecision> = {},
): CapitalImportDecision {
  return {
    id: overrides.id ?? "dec-1",
    sourceRef: overrides.sourceRef ?? "leg-1",
    decision: overrides.decision ?? "ignored",
    decidedAt: overrides.decidedAt ?? NOW,
    syncVersion: overrides.syncVersion ?? 1,
    ...overrides,
  };
}

describe("flowDateToUnixSeconds", () => {
  it("converts 2025-03-01 to 1740805200 (12:00 Asia/Saigon = 05:00 UTC)", () => {
    expect(flowDateToUnixSeconds("2025-03-01")).toBe(1740805200);
  });

  it("rejects malformed or invalid calendar dates", () => {
    expect(() => flowDateToUnixSeconds("2025/03/01")).toThrow();
    expect(() => flowDateToUnixSeconds("2025-02-30")).toThrow();
    expect(() => flowDateToUnixSeconds("2025-13-01")).toThrow();
  });
});

describe("reconcile", () => {
  it("classifies N historical flows as new on a fresh capital ledger", async () => {
    const flows = [
      makeFlow({ legTxId: "leg-1", amount: 1_000_000 }),
      makeFlow({ legTxId: "leg-2", direction: "out", amount: 500_000 }),
    ];

    const res = await reconcile(flows, [], [], { now: NOW });

    expect(res.new).toHaveLength(2);
    expect(res.new[0].suggestions).toEqual([]);
    expect(res.new[1].suggestions).toEqual([]);
    expect(res.changed).toEqual([]);
    expect(res.gone).toEqual([]);
    expect(res.conflicts).toEqual([]);
    expect(res.linkedOk).toEqual([]);
    expect(res.ignored).toEqual([]);
    expect(res.fallbackManualByType).toEqual({ "pay-in": [], withdraw: [] });
  });

  it("suggests manual rows within ±0.5% and ±3d and populates fallbackManualByType outside window", async () => {
    const flowDateSec = flowDateToUnixSeconds("2025-03-01");
    const flow = makeFlow({
      legTxId: "leg-1",
      direction: "in",
      amount: 1_000_000,
      currency: "VND",
      date: "2025-03-01",
    });

    const exactMatch = makeRow({
      id: "m-exact",
      source: "manual",
      amount: 1_000_000,
      date: flowDateSec,
    });
    const edgeMatch = makeRow({
      id: "m-edge",
      // source omitted => legacy manual
      amount: 1_005_000, // +0.5%
      date: flowDateSec + 3 * DAY, // +3d
    });
    const outsideAmount = makeRow({
      id: "m-far-amt",
      source: "manual",
      amount: 1_006_000, // +0.6%
      date: flowDateSec,
    });
    const outsideDate = makeRow({
      id: "m-far-date",
      source: "manual",
      amount: 1_000_000,
      date: flowDateSec - 4 * DAY, // -4d
    });
    const wrongCurrency = makeRow({
      id: "m-usd",
      source: "manual",
      currency: "USD",
      amount: 1_000_000,
      date: flowDateSec,
    });
    const wrongType = makeRow({
      id: "m-withdraw",
      type: "withdraw",
      source: "manual",
      amount: 1_000_000,
      date: flowDateSec,
    });
    const alreadyLinked = makeRow({
      id: "m-linked",
      source: "money-insight",
      sourceRef: "other-leg",
      sourceFingerprint: "fp-x",
      amount: 1_000_000,
      date: flowDateSec,
    });
    const buyDeduction = makeRow({
      id: "m-buy",
      type: "buy-deduction",
      source: "manual",
      amount: 1_000_000,
      date: flowDateSec,
    });
    const deletedManual = makeRow({
      id: "m-deleted",
      source: "manual",
      deleted: true,
      amount: 1_000_000,
      date: flowDateSec,
    });

    const res = await reconcile(
      [flow],
      [
        edgeMatch,
        exactMatch,
        outsideAmount,
        outsideDate,
        wrongCurrency,
        wrongType,
        alreadyLinked,
        buyDeduction,
        deletedManual,
      ],
      [],
      { now: flowDateSec },
    );

    expect(res.new).toHaveLength(1);
    expect(res.new[0].suggestions.map((r) => r.id)).toEqual([
      "m-exact",
      "m-edge",
    ]);

    expect(res.fallbackManualByType["pay-in"].map((r) => r.id)).toEqual([
      "m-exact",
      "m-far-amt",
      "m-usd",
      "m-edge",
      "m-far-date",
    ]);
    expect(res.fallbackManualByType.withdraw.map((r) => r.id)).toEqual([
      "m-withdraw",
    ]);
  });

  it("classifies auto-imported matching row as linkedOk with isLinkedManual=false and variance=0", async () => {
    const flow = makeFlow({ legTxId: "leg-ok", fingerprint: "fp-ok" });
    const row = makeRow({
      id: await miFlowRowId("leg-ok"),
      source: "money-insight",
      sourceRef: "leg-ok",
      sourceFingerprint: "fp-ok",
      amount: 1_000_000,
    });

    const res = await reconcile([flow], [row], [], { now: NOW });

    expect(res.new).toEqual([]);
    expect(res.changed).toEqual([]);
    expect(res.gone).toEqual([]);
    expect(res.linkedOk).toHaveLength(1);
    expect(res.linkedOk[0].isLinkedManual).toBe(false);
    expect(res.linkedOk[0].linkedVariance).toBe(0);
  });

  it("classifies linked manual row with matching fingerprint as linkedOk with native or null cross-currency variance", async () => {
    const flowSame = makeFlow({
      legTxId: "leg-same",
      amount: 1_000_000,
      currency: "VND",
      fingerprint: "fp-same",
    });
    const manualSame = makeRow({
      id: "manual-same",
      source: "money-insight",
      sourceRef: "leg-same",
      sourceFingerprint: "fp-same",
      amount: 1_003_000,
      currency: "VND",
    });

    const flowCross = makeFlow({
      legTxId: "leg-cross",
      amount: 100,
      currency: "USD",
      fingerprint: "fp-cross",
    });
    const manualCross = makeRow({
      id: "manual-cross",
      source: "money-insight",
      sourceRef: "leg-cross",
      sourceFingerprint: "fp-cross",
      amount: 2_500_000,
      currency: "VND",
    });

    const res = await reconcile(
      [flowSame, flowCross],
      [manualSame, manualCross],
      [],
      { now: NOW },
    );

    expect(res.changed).toEqual([]);
    expect(res.linkedOk).toHaveLength(2);
    const sameItem = res.linkedOk.find((i) => i.flow.legTxId === "leg-same")!;
    expect(sameItem.isLinkedManual).toBe(true);
    expect(sameItem.linkedVariance).toBe(3_000);

    const crossItem = res.linkedOk.find((i) => i.flow.legTxId === "leg-cross")!;
    expect(crossItem.isLinkedManual).toBe(true);
    expect(crossItem.linkedVariance).toBeNull();
  });

  it("classifies fingerprint mismatch as changed with isLinkedManual flag", async () => {
    const flowAuto = makeFlow({ legTxId: "leg-auto", fingerprint: "fp-new" });
    const rowAuto = makeRow({
      id: await miFlowRowId("leg-auto"),
      source: "money-insight",
      sourceRef: "leg-auto",
      sourceFingerprint: "fp-old",
    });

    const flowManual = makeFlow({ legTxId: "leg-man", fingerprint: "fp-new" });
    const rowManual = makeRow({
      id: "manual-linked-1",
      source: "money-insight",
      sourceRef: "leg-man",
      sourceFingerprint: "fp-old",
    });

    const res = await reconcile(
      [flowAuto, flowManual],
      [rowAuto, rowManual],
      [],
      { now: NOW },
    );

    expect(res.changed).toHaveLength(2);
    expect(
      res.changed.find((c) => c.flow.legTxId === "leg-auto")?.isLinkedManual,
    ).toBe(false);
    expect(
      res.changed.find((c) => c.flow.legTxId === "leg-man")?.isLinkedManual,
    ).toBe(true);
  });

  it("classifies removed flows as gone with isLinkedManual flag (excluding deleted rows and manual rows)", async () => {
    const autoGone = makeRow({
      id: await miFlowRowId("leg-gone-auto"),
      source: "money-insight",
      sourceRef: "leg-gone-auto",
    });
    const manualGone = makeRow({
      id: "manual-gone-id",
      source: "money-insight",
      sourceRef: "leg-gone-manual",
    });
    const deletedGone = makeRow({
      id: await miFlowRowId("leg-gone-del"),
      source: "money-insight",
      sourceRef: "leg-gone-del",
      deleted: true,
    });
    const plainManual = makeRow({
      id: "plain-manual",
      source: "manual",
    });

    const res = await reconcile(
      [],
      [autoGone, manualGone, deletedGone, plainManual],
      [],
      { now: NOW },
    );

    expect(res.gone).toHaveLength(2);
    expect(res.gone.find((g) => g.row.id === autoGone.id)?.isLinkedManual).toBe(
      false,
    );
    expect(
      res.gone.find((g) => g.row.id === manualGone.id)?.isLinkedManual,
    ).toBe(true);
  });

  it("places ignored flows in ignored[] even when decision is older than 60 days, and ignores deleted decisions", async () => {
    const flowOldIgnore = makeFlow({ legTxId: "leg-old-ignore" });
    const flowUnignored = makeFlow({ legTxId: "leg-unignored" });
    const oldDecision = makeDecision({
      id: await miFlowIgnoreDecisionId("leg-old-ignore"),
      sourceRef: "leg-old-ignore",
      decidedAt: NOW - 120 * DAY,
    });
    const deletedDecision = makeDecision({
      id: await miFlowIgnoreDecisionId("leg-unignored"),
      sourceRef: "leg-unignored",
      deleted: true,
      decidedAt: NOW - DAY,
    });

    const res = await reconcile(
      [flowOldIgnore, flowUnignored],
      [],
      [oldDecision, deletedDecision],
      { now: NOW },
    );

    expect(res.ignored).toHaveLength(1);
    expect(res.ignored[0].flow.legTxId).toBe("leg-old-ignore");
    expect(res.ignored[0].decision.id).toBe(oldDecision.id);
    expect(res.new).toHaveLength(1);
    expect(res.new[0].flow.legTxId).toBe("leg-unignored");
  });

  it("detects two-device conflicts and prefers linked manual row, else earliest createdAt", async () => {
    const flowA = makeFlow({ legTxId: "leg-conf-a" });
    const autoRowA = makeRow({
      id: await miFlowRowId("leg-conf-a"),
      source: "money-insight",
      sourceRef: "leg-conf-a",
      createdAt: 100,
    });
    const manualRowA = makeRow({
      id: "device-a-manual",
      source: "money-insight",
      sourceRef: "leg-conf-a",
      createdAt: 200,
    });

    const flowB = makeFlow({ legTxId: "leg-conf-b" });
    const rowB1 = makeRow({
      id: "device-b-late",
      source: "money-insight",
      sourceRef: "leg-conf-b",
      createdAt: 500,
    });
    const rowB2 = makeRow({
      id: "device-b-early",
      source: "money-insight",
      sourceRef: "leg-conf-b",
      createdAt: 100,
    });

    const res = await reconcile(
      [flowA, flowB],
      [autoRowA, manualRowA, rowB1, rowB2],
      [],
      { now: NOW },
    );

    expect(res.conflicts).toHaveLength(2);
    expect(
      res.conflicts.find((c) => c.flow.legTxId === "leg-conf-a")
        ?.suggestedKeepId,
    ).toBe("device-a-manual");
    expect(
      res.conflicts.find((c) => c.flow.legTxId === "leg-conf-b")
        ?.suggestedKeepId,
    ).toBe("device-b-early");
  });
});
