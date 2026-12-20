import { describe, expect, it } from "vitest";
import type {
  BondCouponPayment,
  CapitalTransaction,
  InvestmentFlow,
  SellTransaction,
} from "../shared";
import {
  collectReconciliationCurrencies,
  computeCapitalReconciliationSummary,
} from "./capital-reconciliation-summary";

const makeFlow = (overrides: Partial<InvestmentFlow> = {}): InvestmentFlow => ({
  legTxId: "leg-1",
  transferId: "tr-1",
  direction: "in",
  amount: 1000,
  currency: "USD",
  date: "2026-12-01",
  accountId: "acc-1",
  accountName: "IBKR",
  fingerprint: "fp-1",
  ...overrides,
});

const makeTx = (overrides: Partial<CapitalTransaction> = {}): CapitalTransaction => ({
  id: "tx-1",
  type: "pay-in",
  amount: 1000,
  currency: "USD",
  baseCurrencyAmount: 1000,
  date: 1764565200,
  createdAt: 1764565200,
  syncVersion: 1,
  ...overrides,
});

const makeSell = (overrides: Partial<SellTransaction> = {}): SellTransaction => ({
  id: "sell-1",
  entryId: "entry-1",
  portfolioId: "pf-1",
  sellPrice: 120,
  quantity: 10,
  sellDate: 1764565200,
  fees: 5,
  currency: "USD",
  realizedGainLoss: 195,
  costBasisPerUnit: 100,
  createdAt: 1764565200,
  syncVersion: 1,
  ...overrides,
});

const makeCoupon = (overrides: Partial<BondCouponPayment> = {}): BondCouponPayment => ({
  id: "cp-1",
  entryId: "entry-1",
  paymentDate: 1764565200,
  amount: 50,
  currency: "USD",
  createdAt: 1764565200,
  syncVersion: 1,
  ...overrides,
});

describe("computeCapitalReconciliationSummary", () => {
  it("matches exact imported pay-in and withdraw flows in base currency", () => {
    const summary = computeCapitalReconciliationSummary({
      baseCurrency: "USD",
      flowsSummary: {
        flows: [
          makeFlow({ legTxId: "l1", direction: "in", amount: 1000 }),
          makeFlow({ legTxId: "l2", direction: "out", amount: 300 }),
        ],
        nonTransferTotals: [],
        initialBalanceTotals: [],
      },
      capitalTransactions: [
        makeTx({
          id: "t1",
          type: "pay-in",
          amount: 1000,
          baseCurrencyAmount: 1000,
          source: "money-insight",
          sourceRef: "l1",
        }),
        makeTx({
          id: "t2",
          type: "withdraw",
          amount: 300,
          baseCurrencyAmount: 300,
          source: "money-insight",
          sourceRef: "l2",
        }),
        // buy-deduction and sell-credit must be ignored in transfer net
        makeTx({ id: "t3", type: "buy-deduction", amount: 500, baseCurrencyAmount: 500 }),
        makeTx({ id: "t4", type: "sell-credit", amount: 200, baseCurrencyAmount: 200 }),
      ],
      sellTransactions: [],
      couponPayments: [],
    });

    expect(summary.miTransferNetBase).toBe(700);
    expect(summary.fcImportedLinkedNetBase).toBe(700);
    expect(summary.linkedVarianceBase).toBe(0);
    expect(summary.fxDriftBase).toBe(0);
    expect(summary.fcManualOnlyNetBase).toBe(0);
    expect(summary.isMatchedBase).toBe(true);
    expect(summary.byCurrency[0].isMatched).toBe(true);
  });

  it("computes explicit linkedVariance for same-currency linked manual rows (±0.5%)", () => {
    const summary = computeCapitalReconciliationSummary({
      baseCurrency: "USD",
      flowsSummary: {
        flows: [
          makeFlow({ legTxId: "l1", direction: "in", amount: 1000 }),
          makeFlow({ legTxId: "l2", direction: "out", amount: 500 }),
        ],
        nonTransferTotals: [],
        initialBalanceTotals: [],
      },
      capitalTransactions: [
        makeTx({
          id: "t1",
          type: "pay-in",
          amount: 1004,
          baseCurrencyAmount: 1004,
          source: "money-insight",
          sourceRef: "l1",
        }),
        makeTx({
          id: "t2",
          type: "withdraw",
          amount: 502,
          baseCurrencyAmount: 502,
          source: "money-insight",
          sourceRef: "l2",
        }),
      ],
      sellTransactions: [],
      couponPayments: [],
    });

    // pay-in delta = +4, withdraw delta = (-502) - (-500) = -2 => net +2
    expect(summary.miTransferNetBase).toBe(500);
    expect(summary.fcImportedLinkedNetBase).toBe(502);
    expect(summary.linkedVarianceBase).toBe(2);
    expect(summary.isMatchedBase).toBe(true);
    expect(summary.byCurrency[0].linkedVariance).toBe(2);
    expect(summary.byCurrency[0].isMatched).toBe(true);
  });

  it("handles cross-currency linked variance cleanly in baseCurrency", () => {
    const vndRate = 1 / 25000;
    const summary = computeCapitalReconciliationSummary({
      baseCurrency: "USD",
      ratesToBase: { VND: vndRate },
      flowsSummary: {
        flows: [
          makeFlow({
            legTxId: "l-vnd",
            direction: "in",
            amount: 24_500_000, // $980 at 25,000
            currency: "VND",
          }),
        ],
        nonTransferTotals: [],
        initialBalanceTotals: [],
      },
      capitalTransactions: [
        makeTx({
          id: "t-usd",
          type: "pay-in",
          amount: 1000,
          currency: "USD",
          baseCurrencyAmount: 1000,
          source: "money-insight",
          sourceRef: "l-vnd",
        }),
      ],
      sellTransactions: [],
      couponPayments: [],
    });

    expect(summary.hasCrossCurrencyLink).toBe(true);
    expect(summary.miTransferNetBase).toBeCloseTo(980, 2);
    expect(summary.fcImportedLinkedNetBase).toBe(1000);
    expect(summary.linkedVarianceBase).toBeCloseTo(20, 2);
    expect(summary.isMatchedBase).toBe(true);
  });

  it("uses live ratesToBase instead of untagged baseCurrencyAmount to avoid bogus FX drift", () => {
    const summary = computeCapitalReconciliationSummary({
      baseCurrency: "USD",
      ratesToBase: { VND: 1 / 25000 }, // 25M VND = $1,000 today
      flowsSummary: {
        flows: [
          makeFlow({
            legTxId: "l-vnd",
            direction: "in",
            amount: 25_000_000,
            currency: "VND",
          }),
        ],
        nonTransferTotals: [],
        initialBalanceTotals: [],
      },
      capitalTransactions: [
        makeTx({
          id: "t-vnd",
          type: "pay-in",
          amount: 25_000_000,
          currency: "VND",
          baseCurrencyAmount: 1040, // untagged stored value ignored
          source: "money-insight",
          sourceRef: "l-vnd",
        }),
      ],
      sellTransactions: [],
      couponPayments: [],
    });

    expect(summary.miTransferNetBase).toBeCloseTo(1000, 2);
    expect(summary.fcImportedLinkedNetBase).toBeCloseTo(1000, 2);
    expect(summary.linkedVarianceBase).toBe(0);
    expect(summary.hasFxDrift).toBe(false);
    expect(summary.fxDriftBase).toBe(0);
    expect(summary.isMatchedBase).toBe(true);
  });

  it("reconciles VND imported under VND cleanly when display switches to USD", () => {
    const summary = computeCapitalReconciliationSummary({
      baseCurrency: "USD",
      ratesToBase: { VND: 1 / 25000 },
      flowsSummary: {
        flows: [
          makeFlow({
            legTxId: "l-vnd",
            direction: "in",
            amount: 10_000_000,
            currency: "VND",
          }),
        ],
        nonTransferTotals: [],
        initialBalanceTotals: [],
      },
      capitalTransactions: [
        makeTx({
          id: "t-vnd",
          type: "pay-in",
          amount: 10_000_000,
          currency: "VND",
          baseCurrencyAmount: 10_000_000, // stored when displayCurrency was VND
          source: "money-insight",
          sourceRef: "l-vnd",
        }),
      ],
      sellTransactions: [],
      couponPayments: [],
    });

    expect(summary.miTransferNetBase).toBeCloseTo(400, 2);
    expect(summary.fcImportedLinkedNetBase).toBeCloseTo(400, 2);
    expect(summary.linkedVarianceBase).toBe(0);
    expect(summary.hasFxDrift).toBe(false);
    expect(summary.fxDriftBase).toBe(0);
    expect(summary.isMatchedBase).toBe(true);
  });

  it("reconciles mixed VND and USD rows imported under USD when display switches to VND", () => {
    const summary = computeCapitalReconciliationSummary({
      baseCurrency: "VND",
      ratesToBase: { USD: 25_000 },
      flowsSummary: {
        flows: [
          makeFlow({
            legTxId: "l-vnd",
            direction: "in",
            amount: 10_000_000,
            currency: "VND",
          }),
          makeFlow({
            legTxId: "l-usd",
            direction: "in",
            amount: 100,
            currency: "USD",
          }),
        ],
        nonTransferTotals: [],
        initialBalanceTotals: [],
      },
      capitalTransactions: [
        makeTx({
          id: "t-vnd",
          type: "pay-in",
          amount: 10_000_000,
          currency: "VND",
          baseCurrencyAmount: 400, // stored when displayCurrency was USD
          source: "money-insight",
          sourceRef: "l-vnd",
        }),
        makeTx({
          id: "t-usd",
          type: "pay-in",
          amount: 100,
          currency: "USD",
          baseCurrencyAmount: 100, // stored when displayCurrency was USD
          source: "money-insight",
          sourceRef: "l-usd",
        }),
      ],
      sellTransactions: [],
      couponPayments: [],
    });

    expect(summary.miTransferNetBase).toBe(12_500_000);
    expect(summary.fcImportedLinkedNetBase).toBe(12_500_000);
    expect(summary.linkedVarianceBase).toBe(0);
    expect(summary.hasFxDrift).toBe(false);
    expect(summary.fxDriftBase).toBe(0);
    expect(summary.isMatchedBase).toBe(true);
  });

  it("does not fall back to untagged baseCurrencyAmount on manual-only rows when FX rate is missing", () => {
    const summary = computeCapitalReconciliationSummary({
      baseCurrency: "VND",
      ratesToBase: {},
      flowsSummary: {
        flows: [],
        nonTransferTotals: [],
        initialBalanceTotals: [],
      },
      capitalTransactions: [
        makeTx({
          id: "manual-usd",
          type: "pay-in",
          amount: 100,
          currency: "USD",
          baseCurrencyAmount: 100, // untagged USD value must NOT be added to VND
          source: "manual",
        }),
      ],
      sellTransactions: [],
      couponPayments: [],
    });

    expect(summary.fcManualOnlyNetBase).toBe(0);
    expect(summary.missingRateCurrencies).toEqual(["USD"]);
  });

  it("uses native amount without fake FX drift when row currency matches baseCurrency after switching from USD to VND", () => {
    const summary = computeCapitalReconciliationSummary({
      baseCurrency: "VND",
      ratesToBase: {},
      flowsSummary: {
        flows: [
          makeFlow({
            legTxId: "l-vnd",
            direction: "in",
            amount: 10_000_000,
            currency: "VND",
          }),
        ],
        nonTransferTotals: [],
        initialBalanceTotals: [],
      },
      capitalTransactions: [
        makeTx({
          id: "t-vnd",
          type: "pay-in",
          amount: 10_000_000,
          currency: "VND",
          baseCurrencyAmount: 400, // stale USD amount stored when displayCurrency was USD
          source: "money-insight",
          sourceRef: "l-vnd",
        }),
      ],
      sellTransactions: [],
      couponPayments: [],
    });

    expect(summary.miTransferNetBase).toBe(10_000_000);
    expect(summary.fcImportedLinkedNetBase).toBe(10_000_000);
    expect(summary.linkedVarianceBase).toBe(0);
    expect(summary.hasFxDrift).toBe(false);
    expect(summary.fxDriftBase).toBe(0);
    expect(summary.isMatchedBase).toBe(true);
  });

  it("reports manual-only rows separately without mixing into imported/linked net", () => {
    const summary = computeCapitalReconciliationSummary({
      baseCurrency: "USD",
      flowsSummary: {
        flows: [makeFlow({ legTxId: "l1", amount: 500 })],
        nonTransferTotals: [],
        initialBalanceTotals: [],
      },
      capitalTransactions: [
        makeTx({
          id: "imp",
          amount: 500,
          baseCurrencyAmount: 500,
          source: "money-insight",
          sourceRef: "l1",
        }),
        makeTx({
          id: "manual-1",
          amount: 999,
          baseCurrencyAmount: 999,
          source: "manual",
        }),
        makeTx({
          id: "legacy-manual",
          amount: 101,
          baseCurrencyAmount: 101,
          // no source field = legacy manual
        }),
      ],
      sellTransactions: [],
      couponPayments: [],
    });

    expect(summary.fcImportedLinkedNetBase).toBe(500);
    expect(summary.fcManualOnlyNetBase).toBe(1100);
    expect(summary.isMatchedBase).toBe(true);
  });

  it("keeps initialBalanceTotals separate and computes gain/loss gap including balance_adjustment and couponPayments", () => {
    const summary = computeCapitalReconciliationSummary({
      baseCurrency: "USD",
      ratesToBase: { VND: 1 / 25000 },
      flowsSummary: {
        flows: [],
        initialBalanceTotals: [
          { currency: "USD", amount: 5000 },
          { currency: "VND", amount: 25_000_000 }, // $1000
        ],
        nonTransferTotals: [
          // income 300 (includes balance_adjustment), expense 50 => net 250
          { currency: "USD", income: 300, expense: 50 },
        ],
      },
      capitalTransactions: [],
      sellTransactions: [
        makeSell({ realizedGainLoss: 400, currency: "USD" }),
        makeSell({ id: "del-sell", realizedGainLoss: 9999, currency: "USD", deleted: true }),
      ],
      couponPayments: [
        makeCoupon({ amount: 75, currency: "USD" }),
        makeCoupon({ id: "del-cp", amount: 500, currency: "USD", deleted: true }),
      ],
    });

    // Initial balance is strictly separate
    expect(summary.hasInitialBalance).toBe(true);
    expect(summary.initialBalanceTotalBase).toBeCloseTo(6000, 2);
    expect(summary.miTransferNetBase).toBe(0);
    expect(summary.miNonTransferNetBase).toBe(250);

    // Gain gap = (400 + 75) - 250 = 225
    expect(summary.fcRealizedGainLossBase).toBe(400);
    expect(summary.fcCouponPaymentsBase).toBe(75);
    expect(summary.hasNonZeroCoupons).toBe(true);
    expect(summary.fcTotalRealizedReturnsBase).toBe(475);
    expect(summary.gainGapBase).toBe(225);
  });

  it("handles unsupported currencies and missing FX rates without throwing or falsely matching", () => {
    const summary = computeCapitalReconciliationSummary({
      baseCurrency: "USD",
      ratesToBase: {}, // EUR missing rate, BTC unsupported
      flowsSummary: {
        flows: [
          makeFlow({ legTxId: "l-btc", amount: 1, currency: "BTC" }),
          makeFlow({ legTxId: "l-eur", amount: 100, currency: "EUR" }),
        ],
        nonTransferTotals: [{ currency: "BTC", income: 0.5, expense: 0 }],
        initialBalanceTotals: [],
      },
      capitalTransactions: [],
      sellTransactions: [],
      couponPayments: [],
    });

    expect(summary.unsupportedCurrencies).toEqual(["BTC"]);
    expect(summary.missingRateCurrencies).toEqual(["EUR"]);
    expect(summary.hasUnconvertedTransfers).toBe(true);
    expect(summary.hasUnconvertedReturns).toBe(true);
    expect(summary.isMatchedBase).toBe(false);
  });

  it("does not produce false match on conflicting duplicate rows for same sourceRef", () => {
    const summary = computeCapitalReconciliationSummary({
      baseCurrency: "USD",
      flowsSummary: {
        flows: [makeFlow({ legTxId: "l1", amount: 1000 })],
        nonTransferTotals: [],
        initialBalanceTotals: [],
      },
      capitalTransactions: [
        makeTx({ id: "t1", amount: 1000, baseCurrencyAmount: 1000, source: "money-insight", sourceRef: "l1" }),
        makeTx({ id: "t2", amount: 1000, baseCurrencyAmount: 1000, source: "money-insight", sourceRef: "l1" }),
      ],
      sellTransactions: [],
      couponPayments: [],
    });

    expect(summary.fcImportedLinkedNetBase).toBe(2000);
    expect(summary.linkedVarianceBase).toBe(0);
    expect(summary.isMatchedBase).toBe(false);
  });

  it("does not produce false match on non-finite baseCurrencyAmount", () => {
    const summary = computeCapitalReconciliationSummary({
      baseCurrency: "USD",
      flowsSummary: {
        flows: [makeFlow({ legTxId: "l-nan", amount: 1000 })],
        nonTransferTotals: [],
        initialBalanceTotals: [],
      },
      capitalTransactions: [
        makeTx({
          id: "t-nan",
          amount: 1000,
          baseCurrencyAmount: Number.NaN,
          source: "money-insight",
          sourceRef: "l-nan",
        }),
        makeTx({
          id: "t-manual-inf",
          amount: 5,
          currency: "BTC" as never,
          baseCurrencyAmount: Number.POSITIVE_INFINITY,
          source: "manual",
        }),
      ],
      sellTransactions: [],
      couponPayments: [],
    });

    expect(summary.hasUnconvertedTransfers).toBe(true);
    expect(summary.isMatchedBase).toBe(false);
    expect(Number.isFinite(summary.fxDriftBase)).toBe(true);
    expect(Number.isFinite(summary.fcImportedLinkedNetBase)).toBe(true);
    expect(Number.isFinite(summary.fcManualOnlyNetBase)).toBe(true);
    expect(summary.fcManualOnlyNetBase).toBe(0);
  });

  it("collectReconciliationCurrencies gathers all distinct non-base currencies", () => {
    const currencies = collectReconciliationCurrencies({
      baseCurrency: "USD",
      flowsSummary: {
        flows: [makeFlow({ currency: "VND" }), makeFlow({ currency: "USD" })],
        nonTransferTotals: [{ currency: "EUR", income: 10, expense: 0 }],
        initialBalanceTotals: [{ currency: "JPY", amount: 1000 }],
      },
      capitalTransactions: [makeTx({ currency: "SGD" })],
      sellTransactions: [makeSell({ currency: "GBP" })],
      couponPayments: [
        makeCoupon({ currency: "BTC" as never }),
        makeCoupon({ currency: "USD", deleted: true }),
      ],
    });

    expect(currencies).toEqual(["BTC", "EUR", "GBP", "JPY", "SGD", "VND"]);
  });
});
