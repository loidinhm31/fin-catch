import "fake-indexeddb/auto";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetServices, setCapitalService } from "../adapters/factory";
import { deleteCurrentDb, initDb } from "../adapters/web/database";
import { IndexedDBCapitalAdapter } from "../adapters/web/IndexedDBCapitalAdapter";
import {
  InvestmentFlowsError,
  type CapitalTransaction,
  type InvestmentFlow,
  type InvestmentFlowsResponse,
} from "../shared";
import { flowDateToUnixSeconds } from "../utils/capital-import-reconcile";
import { miFlowRowId } from "../utils/uuid-v5";

vi.mock("../services", () => ({
  fetchInvestmentFlows: vi.fn(),
}));

vi.mock("../utils/currency", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils/currency")>();
  return {
    ...actual,
    convertCurrency: vi.fn(async (amount: number) => amount),
  };
});

import { fetchInvestmentFlows } from "../services";
import { convertCurrency } from "../utils/currency";
import { useCapitalImport } from "./useCapitalImport";

const mockedFetchFlows = fetchInvestmentFlows as ReturnType<typeof vi.fn>;
const mockedConvertCurrency = convertCurrency as ReturnType<typeof vi.fn>;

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

function makeResponse(
  flows: InvestmentFlow[],
  overrides: Partial<InvestmentFlowsResponse> = {},
): InvestmentFlowsResponse {
  return {
    version: 1,
    generatedAt: "2026-12-19T00:00:00Z",
    flows,
    nonTransferTotals: [{ currency: "VND", income: 100_000, expense: 20_000 }],
    initialBalanceTotals: [{ currency: "VND", amount: 5_000_000 }],
    ...overrides,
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
    date: overrides.date ?? flowDateToUnixSeconds("2025-03-01"),
    source: "manual",
    createdAt: overrides.createdAt ?? 1_740_805_000,
    syncVersion: 1,
    ...overrides,
  };
}

describe("useCapitalImport", () => {
  let adapter: IndexedDBCapitalAdapter;
  const onCapitalRefresh = vi.fn(async () => {});

  beforeEach(async () => {
    resetServices();
    await deleteCurrentDb();
    await initDb("hook-test-user");
    adapter = new IndexedDBCapitalAdapter();
    setCapitalService(adapter);
    mockedFetchFlows.mockReset();
    mockedConvertCurrency.mockReset();
    mockedConvertCurrency.mockImplementation(async (amount: number) => amount);
    onCapitalRefresh.mockClear();
  });

  it("refresh populates groups and flowsSummary on success", async () => {
    const flow = makeFlow({ legTxId: "leg-1" });
    mockedFetchFlows.mockResolvedValueOnce(makeResponse([flow]));

    const { result } = renderHook(() =>
      useCapitalImport("VND", onCapitalRefresh),
    );
    expect(result.current.status).toBe("idle");

    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.status).toBe("ready");
    expect(result.current.error).toBeNull();
    expect(result.current.errorCode).toBeNull();
    expect(result.current.groups.new).toHaveLength(1);
    expect(result.current.flowsSummary).toEqual({
      generatedAt: "2026-12-19T00:00:00Z",
      flows: [flow],
      nonTransferTotals: [{ currency: "VND", income: 100_000, expense: 20_000 }],
      initialBalanceTotals: [{ currency: "VND", amount: 5_000_000 }],
    });
  });

  it("refresh failure clears groups and flowsSummary, surfaces typed errorCode, and preserves existing rows", async () => {
    const existingManual = makeManualRow({ id: "existing-manual", amount: 777_000 });
    await adapter.createCapitalTransaction(existingManual);
    const flow = makeFlow({ legTxId: "leg-initial" });
    mockedFetchFlows.mockResolvedValueOnce(makeResponse([flow]));

    const { result } = renderHook(() =>
      useCapitalImport("VND", onCapitalRefresh),
    );

    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.groups.new).toHaveLength(1);

    const beforeError = await adapter.listCapitalTransactions();
    mockedFetchFlows.mockRejectedValueOnce(
      new InvestmentFlowsError("FLOWS_FORBIDDEN", "Access denied", 403),
    );
    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.status).toBe("error");
    expect(result.current.errorCode).toBe("FLOWS_FORBIDDEN");
    expect(result.current.error).toBe("Access denied");
    expect(result.current.groups.new).toEqual([]);
    expect(result.current.groups.gone).toEqual([]);
    expect(result.current.flowsSummary).toBeNull();
    expect(await adapter.listCapitalTransactions()).toEqual(beforeError);
    expect(onCapitalRefresh).not.toHaveBeenCalled();
  });

  it("supports importOne, ignoreOne, unignoreOne, and importAllWithoutSuggestions without refetching", async () => {
    const suggestedFlow = makeFlow({ legTxId: "leg-sug", amount: 1_000_000 });
    const plainFlow = makeFlow({ legTxId: "leg-plain", amount: 500_000 });
    const ignoreFlow = makeFlow({ legTxId: "leg-ign", amount: 300_000 });
    const unsupportedFlow = makeFlow({
      legTxId: "leg-btc",
      amount: 1,
      currency: "BTC",
    });

    await adapter.createCapitalTransaction(
      makeManualRow({ id: "man-sug", amount: 1_002_000 }),
    );
    mockedFetchFlows.mockResolvedValueOnce(
      makeResponse([suggestedFlow, plainFlow, ignoreFlow, unsupportedFlow]),
    );

    const { result } = renderHook(() =>
      useCapitalImport("VND", onCapitalRefresh),
    );
    await act(async () => {
      await result.current.refresh();
    });
    expect(mockedFetchFlows).toHaveBeenCalledTimes(1);

    // Ignore and then unignore
    let refreshCalls = 0;
    await act(async () => {
      await result.current.ignoreOne(ignoreFlow);
    });
    expect(result.current.groups.ignored).toHaveLength(1);
    expect(result.current.groups.new).toHaveLength(3);
    expect(onCapitalRefresh).toHaveBeenCalledTimes(++refreshCalls);

    const decisionId = result.current.groups.ignored[0].decision.id;
    await act(async () => {
      await result.current.unignoreOne(decisionId);
    });
    expect(result.current.groups.ignored).toHaveLength(0);
    expect(result.current.groups.new).toHaveLength(4);
    expect(onCapitalRefresh).toHaveBeenCalledTimes(++refreshCalls);

    // Import one explicitly
    await act(async () => {
      await result.current.importOne(ignoreFlow);
    });
    expect(result.current.groups.linkedOk).toHaveLength(1);
    expect(onCapitalRefresh).toHaveBeenCalledTimes(++refreshCalls);

    // importAllWithoutSuggestions skips suggestedFlow and unsupportedFlow
    await act(async () => {
      await result.current.importAllWithoutSuggestions();
    });
    expect(result.current.groups.linkedOk).toHaveLength(2);
    expect(result.current.groups.new.map((i) => i.flow.legTxId)).toEqual([
      "leg-sug",
      "leg-btc",
    ]);
    expect(onCapitalRefresh).toHaveBeenCalledTimes(++refreshCalls);

    // Unsupported currency surfaces errorCode without wiping groups or triggering refresh
    await act(async () => {
      await result.current.importOne(unsupportedFlow);
    });
    expect(result.current.errorCode).toBe("UNSUPPORTED_CURRENCY");
    expect(result.current.groups.new).toHaveLength(2);
    expect(onCapitalRefresh).toHaveBeenCalledTimes(refreshCalls);
    expect(mockedFetchFlows).toHaveBeenCalledTimes(1);
  });

  it("supports linkOne, unlinkOne, applyChangedKeepManual, applyChanged, applyAllChanged, applyGone, applyAllGone, and keepConflict", async () => {
    const flowLink = makeFlow({ legTxId: "leg-link", fingerprint: "fp-1" });
    const flowGone = makeFlow({ legTxId: "leg-gone", fingerprint: "fp-g" });
    const flowConflict = makeFlow({
      legTxId: "leg-conf",
      fingerprint: "fp-c",
    });

    await adapter.createCapitalTransaction(
      makeManualRow({ id: "man-link", amount: 1_000_000 }),
    );
    await adapter.createCapitalTransaction(
      makeManualRow({
        id: "gone-row-1",
        source: "money-insight",
        sourceRef: "leg-removed-1",
        sourceFingerprint: "fp-r1",
      }),
    );
    await adapter.createCapitalTransaction(
      makeManualRow({
        id: "gone-row-2",
        source: "money-insight",
        sourceRef: "leg-removed-2",
        sourceFingerprint: "fp-r2",
      }),
    );
    const confAutoId = await miFlowRowId("leg-conf");
    await adapter.createCapitalTransaction(
      makeManualRow({
        id: confAutoId,
        source: "money-insight",
        sourceRef: "leg-conf",
        sourceFingerprint: "fp-c",
      }),
    );
    await adapter.createCapitalTransaction(
      makeManualRow({
        id: "conf-manual",
        source: "money-insight",
        sourceRef: "leg-conf",
        sourceFingerprint: "fp-c",
      }),
    );

    mockedFetchFlows.mockResolvedValueOnce(
      makeResponse([flowLink, flowConflict]),
    );

    const { result } = renderHook(() =>
      useCapitalImport("VND", onCapitalRefresh),
    );
    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.groups.conflicts).toHaveLength(1);
    expect(result.current.groups.gone).toHaveLength(2);

    // Link manual row, then unlink it
    let refreshCalls = 0;
    await act(async () => {
      await result.current.linkOne(flowLink, "man-link");
    });
    expect(result.current.groups.linkedOk).toHaveLength(1);
    expect(onCapitalRefresh).toHaveBeenCalledTimes(++refreshCalls);

    await act(async () => {
      await result.current.unlinkOne("man-link");
    });
    expect(result.current.groups.linkedOk).toHaveLength(0);
    expect(result.current.groups.new).toHaveLength(1);
    expect(onCapitalRefresh).toHaveBeenCalledTimes(++refreshCalls);

    // Keep conflict
    await act(async () => {
      await result.current.keepConflict("leg-conf", "conf-manual");
    });
    expect(result.current.groups.conflicts).toHaveLength(0);
    expect(result.current.groups.linkedOk).toHaveLength(1);
    expect(onCapitalRefresh).toHaveBeenCalledTimes(++refreshCalls);

    // Gone: unlink one, remove all remaining
    await act(async () => {
      await result.current.applyGone("gone-row-1", "unlink");
    });
    expect(result.current.groups.gone).toHaveLength(1);
    expect(onCapitalRefresh).toHaveBeenCalledTimes(++refreshCalls);
    await act(async () => {
      await result.current.applyAllGone();
    });
    expect(result.current.groups.gone).toHaveLength(0);
    expect(onCapitalRefresh).toHaveBeenCalledTimes(++refreshCalls);

    // Changed flows: keep manual & overwrite all
    const flowLinkV2 = makeFlow({
      legTxId: "leg-link",
      amount: 1_100_000,
      fingerprint: "fp-2",
    });
    const flowGoneV2 = makeFlow({
      legTxId: "leg-gone",
      amount: 800_000,
      fingerprint: "fp-g2",
    });
    await adapter.linkCapitalTransaction("man-link", {
      sourceRef: "leg-link",
      sourceFingerprint: "fp-1",
    });
    await adapter.upsertCapitalTransaction(
      makeManualRow({
        id: await miFlowRowId("leg-gone"),
        source: "money-insight",
        sourceRef: "leg-gone",
        sourceFingerprint: "fp-g",
        amount: 700_000,
      }),
    );

    mockedFetchFlows.mockResolvedValueOnce(
      makeResponse([flowLinkV2, flowGoneV2]),
    );
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.groups.changed).toHaveLength(2);

    await act(async () => {
      await result.current.applyChangedKeepManual(flowLinkV2, "man-link");
    });
    expect(result.current.groups.changed).toHaveLength(1);
    expect(onCapitalRefresh).toHaveBeenCalledTimes(++refreshCalls);
    const keptRow = (await adapter.listCapitalTransactions()).find(
      (r) => r.id === "man-link",
    )!;
    expect(keptRow.amount).toBe(1_000_000);
    expect(keptRow.sourceFingerprint).toBe("fp-2");

    // Change flowGone again and call applyChanged / applyAllChanged
    await act(async () => {
      await result.current.applyChanged(
        flowGoneV2,
        await miFlowRowId("leg-gone"),
      );
    });
    expect(result.current.groups.changed).toHaveLength(0);
    expect(onCapitalRefresh).toHaveBeenCalledTimes(++refreshCalls);

    // Verify applyAllChanged overwrites remaining changed rows
    const flowGoneV3 = makeFlow({
      legTxId: "leg-gone",
      amount: 950_000,
      fingerprint: "fp-g3",
    });
    mockedFetchFlows.mockResolvedValueOnce(
      makeResponse([flowLinkV2, flowGoneV3]),
    );
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.groups.changed).toHaveLength(1);

    await act(async () => {
      await result.current.applyAllChanged();
    });
    expect(result.current.groups.changed).toHaveLength(0);
    expect(onCapitalRefresh).toHaveBeenCalledTimes(++refreshCalls);
    const overwritten = (await adapter.getCapitalTransactionsBySourceRef("leg-gone"))[0];
    expect(overwritten.amount).toBe(950_000);
    expect(overwritten.sourceFingerprint).toBe("fp-g3");

    // Ensure flowGone variable used cleanly
    expect(flowGone.legTxId).toBe("leg-gone");
  });

  it("serializes concurrent importOne calls so FX conversion and upsert run once", async () => {
    const flow = makeFlow({ legTxId: "leg-race", amount: 500_000 });
    mockedFetchFlows.mockResolvedValueOnce(makeResponse([flow]));

    let releaseConvert!: () => void;
    const convertGate = new Promise<void>((resolve) => {
      releaseConvert = resolve;
    });
    mockedConvertCurrency.mockImplementation(async (amount: number) => {
      await convertGate;
      return amount;
    });

    const { result } = renderHook(() =>
      useCapitalImport("VND", onCapitalRefresh),
    );
    await act(async () => {
      await result.current.refresh();
    });

    let p1!: Promise<void>;
    let p2!: Promise<void>;
    await act(async () => {
      p1 = result.current.importOne(flow);
      p2 = result.current.importOne(flow);
      releaseConvert();
      await Promise.all([p1, p2]);
    });

    expect(mockedConvertCurrency).toHaveBeenCalledTimes(1);
    const rows = await adapter.listCapitalTransactions();
    expect(rows).toHaveLength(1);
    expect(rows[0].syncVersion).toBe(1);
    expect(onCapitalRefresh).toHaveBeenCalledTimes(1);
  });

  it("skips reconciling against empty flows when mutating in idle or error state (no false gone rows)", async () => {
    await adapter.createCapitalTransaction(
      makeManualRow({
        id: await miFlowRowId("leg-live-1"),
        source: "money-insight",
        sourceRef: "leg-live-1",
        sourceFingerprint: "fp-1",
      }),
    );
    await adapter.createCapitalTransaction(
      makeManualRow({
        id: await miFlowRowId("leg-live-2"),
        source: "money-insight",
        sourceRef: "leg-live-2",
        sourceFingerprint: "fp-2",
      }),
    );

    const { result } = renderHook(() =>
      useCapitalImport("VND", onCapitalRefresh),
    );

    // Idle state: mutating should NOT classify leg-live-2 as gone
    await act(async () => {
      await result.current.unlinkOne(await miFlowRowId("leg-live-1"));
    });
    expect(result.current.status).toBe("idle");
    expect(result.current.groups.gone).toEqual([]);

    // Error state: mutating after failed refresh should NOT classify live MI rows as gone
    mockedFetchFlows.mockRejectedValueOnce(
      new InvestmentFlowsError("FLOWS_UNAVAILABLE", "Offline", 503),
    );
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.status).toBe("error");

    await act(async () => {
      await result.current.ignoreOne(makeFlow({ legTxId: "leg-ign-err" }));
    });
    expect(result.current.groups.gone).toEqual([]);
  });
});
