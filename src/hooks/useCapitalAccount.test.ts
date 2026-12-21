import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CapitalTransaction, CurrencyCode } from "../shared";

const listCapitalTransactionsMock = vi.fn<() => Promise<CapitalTransaction[]>>();
const createCapitalTransactionMock = vi.fn();
const getExchangeRateMock = vi.fn<
  (from: CurrencyCode, to: CurrencyCode) => Promise<number>
>();
const convertCurrencyMock = vi.fn<
  (amount: number, from: CurrencyCode, to: CurrencyCode) => Promise<number>
>();

vi.mock("../services", () => ({
  listCapitalTransactions: () => listCapitalTransactionsMock(),
  createCapitalTransaction: (tx: CapitalTransaction) =>
    createCapitalTransactionMock(tx),
}));

vi.mock("../utils/currency", async () => {
  const actual =
    await vi.importActual<typeof import("../utils/currency")>(
      "../utils/currency",
    );
  return {
    ...actual,
    getExchangeRate: (from: CurrencyCode, to: CurrencyCode) =>
      getExchangeRateMock(from, to),
    convertCurrency: (amount: number, from: CurrencyCode, to: CurrencyCode) =>
      convertCurrencyMock(amount, from, to),
  };
});

import { computeCapitalSummary, useCapitalAccount } from "./useCapitalAccount";

const makeTx = (
  overrides: Partial<CapitalTransaction> = {},
): CapitalTransaction => ({
  id: "tx-1",
  type: "pay-in",
  amount: 10_000_000,
  currency: "VND",
  baseCurrencyAmount: 400, // stored when displayCurrency was USD
  source: "money-insight",
  date: 1764565200,
  createdAt: 1764565200,
  syncVersion: 1,
  ...overrides,
});

describe("computeCapitalSummary", () => {
  it("uses native amount for same-currency rows instead of stale baseCurrencyAmount", () => {
    const summary = computeCapitalSummary(
      [
        makeTx({
          id: "vnd-in",
          type: "pay-in",
          amount: 10_000_000,
          currency: "VND",
          baseCurrencyAmount: 400, // stale USD amount
        }),
        makeTx({
          id: "vnd-out",
          type: "withdraw",
          amount: 2_000_000,
          currency: "VND",
          baseCurrencyAmount: 80, // stale USD amount
        }),
      ],
      "VND",
    );

    expect(summary.baseCurrency).toBe("VND");
    expect(summary.totalPayIn).toBe(10_000_000);
    expect(summary.totalWithdraw).toBe(2_000_000);
    expect(summary.availableCapital).toBe(8_000_000);
    expect(summary.netCapitalFlow).toBe(8_000_000);
    expect(summary.unconvertedCount).toBe(0);
  });

  it("converts cross-currency rows using live ratesToBase and ignores stale baseCurrencyAmount", () => {
    const summary = computeCapitalSummary(
      [
        makeTx({
          id: "vnd-in",
          amount: 10_000_000,
          currency: "VND",
          baseCurrencyAmount: 999,
        }),
        makeTx({
          id: "usd-in",
          amount: 100,
          currency: "USD",
          baseCurrencyAmount: 100, // stored in USD
        }),
      ],
      "VND",
      { USD: 25_000 },
    );

    expect(summary.totalPayIn).toBe(12_500_000);
    expect(summary.availableCapital).toBe(12_500_000);
    expect(summary.unconvertedCount).toBe(0);
  });

  it("skips cross-currency rows without a valid FX rate and reports unconvertedCount", () => {
    const summary = computeCapitalSummary(
      [
        makeTx({
          id: "vnd-in",
          amount: 10_000_000,
          currency: "VND",
          baseCurrencyAmount: 400,
        }),
        makeTx({
          id: "usd-in",
          amount: 100,
          currency: "USD",
          baseCurrencyAmount: 100,
        }),
        makeTx({
          id: "deleted-row",
          amount: 500,
          currency: "USD",
          deleted: true,
        }),
      ],
      "VND",
      {},
    );

    expect(summary.totalPayIn).toBe(10_000_000);
    expect(summary.unconvertedCount).toBe(1);
  });

  it("ignores non-finite and deleted transactions", () => {
    const summary = computeCapitalSummary(
      [
        makeTx({ id: "nan", amount: Number.NaN, currency: "VND" }),
        makeTx({ id: "inf", amount: Number.POSITIVE_INFINITY, currency: "VND" }),
        makeTx({ id: "del", amount: 1_000_000, currency: "VND", deleted: true }),
      ],
      "VND",
    );

    expect(summary.totalPayIn).toBe(0);
    expect(summary.unconvertedCount).toBe(0);
  });
});

describe("useCapitalAccount", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getExchangeRateMock.mockImplementation(async (from, to) => {
      if (from === to) return 1;
      if (from === "VND" && to === "USD") return 1 / 25_000;
      if (from === "USD" && to === "VND") return 25_000;
      throw new Error(`No mock rate for ${from}->${to}`);
    });
    convertCurrencyMock.mockImplementation(async (amount, from, to) => {
      const rate = await getExchangeRateMock(from, to);
      return amount * rate;
    });
  });

  it("recomputes summary accurately when switching displayCurrency from USD to VND", async () => {
    listCapitalTransactionsMock.mockResolvedValue([
      makeTx({
        id: "mi-vnd",
        amount: 10_000_000,
        currency: "VND",
        baseCurrencyAmount: 400, // imported under default USD
      }),
      makeTx({
        id: "man-usd",
        amount: 100,
        currency: "USD",
        baseCurrencyAmount: 100,
        source: "manual",
      }),
    ]);

    const { result, rerender } = renderHook(
      ({ currency }: { currency: CurrencyCode }) => useCapitalAccount(currency),
      { initialProps: { currency: "USD" as CurrencyCode } },
    );

    await waitFor(() => {
      expect(result.current.summary?.baseCurrency).toBe("USD");
      expect(result.current.summary?.availableCapital).toBeCloseTo(500, 2);
    });

    // Switch to VND later
    await act(async () => {
      rerender({ currency: "VND" });
    });

    await waitFor(() => {
      expect(result.current.summary?.baseCurrency).toBe("VND");
      expect(result.current.summary?.availableCapital).toBe(12_500_000);
      expect(result.current.summary?.unconvertedCount).toBe(0);
      expect(result.current.ratesToBase).toEqual({ USD: 25_000 });
    });
  });

  it("exposes unconvertedCount without mixing stale baseCurrencyAmount when FX fetch fails", async () => {
    listCapitalTransactionsMock.mockResolvedValue([
      makeTx({
        id: "mi-vnd",
        amount: 10_000_000,
        currency: "VND",
        baseCurrencyAmount: 400,
      }),
      makeTx({
        id: "man-usd",
        amount: 100,
        currency: "USD",
        baseCurrencyAmount: 100,
        source: "manual",
      }),
    ]);
    getExchangeRateMock.mockRejectedValue(new Error("Offline"));

    const { result } = renderHook(() => useCapitalAccount("VND"));

    await waitFor(() => {
      expect(result.current.summary?.baseCurrency).toBe("VND");
      expect(result.current.summary?.availableCapital).toBe(10_000_000);
      expect(result.current.summary?.unconvertedCount).toBe(1);
      expect(result.current.isRatesLoading).toBe(false);
      expect(result.current.loadError).toBeNull();
    });
  });

  it("ignores stale out-of-order FX responses and tracks isRatesLoading across currency switches", async () => {
    listCapitalTransactionsMock.mockResolvedValue([
      makeTx({
        id: "mi-vnd",
        amount: 10_000_000,
        currency: "VND",
        baseCurrencyAmount: 400,
      }),
      makeTx({
        id: "man-usd",
        amount: 100,
        currency: "USD",
        baseCurrencyAmount: 100,
        source: "manual",
      }),
    ]);

    let resolveStaleUsd!: (rate: number) => void;
    let resolveFreshVnd!: (rate: number) => void;
    getExchangeRateMock.mockImplementation((from, to) => {
      if (from === "VND" && to === "USD") {
        return new Promise<number>((resolve) => {
          resolveStaleUsd = resolve;
        });
      }
      if (from === "USD" && to === "VND") {
        return new Promise<number>((resolve) => {
          resolveFreshVnd = resolve;
        });
      }
      return Promise.resolve(1);
    });

    const { result, rerender } = renderHook(
      ({ currency }: { currency: CurrencyCode }) => useCapitalAccount(currency),
      { initialProps: { currency: "USD" as CurrencyCode } },
    );

    await waitFor(() => {
      expect(resolveStaleUsd).toBeTypeOf("function");
    });

    // Switch to VND before USD FX resolves
    await act(async () => {
      rerender({ currency: "VND" });
    });

    await waitFor(() => {
      expect(resolveFreshVnd).toBeTypeOf("function");
    });

    // Resolve fresh VND request first
    await act(async () => {
      resolveFreshVnd(25_000);
    });

    await waitFor(() => {
      expect(result.current.summary?.baseCurrency).toBe("VND");
      expect(result.current.summary?.availableCapital).toBe(12_500_000);
      expect(result.current.isRatesLoading).toBe(false);
    });

    // Now resolve stale USD request — must not overwrite VND state
    await act(async () => {
      resolveStaleUsd(1 / 25_000);
    });

    expect(result.current.summary?.baseCurrency).toBe("VND");
    expect(result.current.summary?.availableCapital).toBe(12_500_000);
    expect(result.current.ratesToBase).toEqual({ USD: 25_000 });
  });

  it("sets loadError and clears isRatesLoading when listCapitalTransactions rejects on reload", async () => {
    listCapitalTransactionsMock.mockResolvedValueOnce([
      makeTx({
        id: "mi-vnd",
        amount: 10_000_000,
        currency: "VND",
        baseCurrencyAmount: 400,
      }),
    ]);

    const { result, rerender } = renderHook(
      ({ currency }: { currency: CurrencyCode }) => useCapitalAccount(currency),
      { initialProps: { currency: "USD" as CurrencyCode } },
    );

    await waitFor(() => {
      expect(result.current.summary?.baseCurrency).toBe("USD");
      expect(result.current.isRatesLoading).toBe(false);
    });

    listCapitalTransactionsMock.mockRejectedValueOnce(new Error("DB error"));

    await act(async () => {
      rerender({ currency: "VND" });
    });

    await waitFor(() => {
      expect(result.current.loadError).toBe("DB error");
      expect(result.current.isRatesLoading).toBe(false);
    });
  });

  it("filters non-positive and non-finite FX rates at fetch boundary", async () => {
    listCapitalTransactionsMock.mockResolvedValue([
      makeTx({
        id: "mi-vnd",
        amount: 10_000_000,
        currency: "VND",
        baseCurrencyAmount: 400,
      }),
      makeTx({
        id: "man-usd",
        amount: 100,
        currency: "USD",
        baseCurrencyAmount: 100,
        source: "manual",
      }),
    ]);
    getExchangeRateMock.mockResolvedValue(Number.POSITIVE_INFINITY);

    const { result } = renderHook(() => useCapitalAccount("VND"));

    await waitFor(() => {
      expect(result.current.summary?.baseCurrency).toBe("VND");
      expect(result.current.ratesToBase).toEqual({});
      expect(result.current.summary?.unconvertedCount).toBe(1);
    });
  });
});
