import "@testing-library/jest-dom/vitest";
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { CurrencyCode } from "../../shared";
import { computeCapitalReconciliationSummary } from "../../utils/capital-reconciliation-summary";
import { CapitalReconciliationPanel } from "./CapitalReconciliationPanel";

const formatCurrency = (value: number, currency: CurrencyCode = "USD") =>
  `${currency === "VND" ? "" : "$"}${value.toFixed(currency === "VND" ? 0 : 2)}${currency === "VND" ? "₫" : ""}`;

describe("CapitalReconciliationPanel", () => {
  it("toggles open/closed and shows exact matched state with initial balance & gain gap", () => {
    const summary = computeCapitalReconciliationSummary({
      baseCurrency: "USD",
      flowsSummary: {
        flows: [
          {
            legTxId: "l1",
            transferId: "t1",
            direction: "in",
            amount: 1000,
            currency: "USD",
            date: "2026-12-01",
            accountId: "a1",
            accountName: "IBKR",
            fingerprint: "fp1",
          },
        ],
        initialBalanceTotals: [{ currency: "USD", amount: 2500 }],
        nonTransferTotals: [{ currency: "USD", income: 100, expense: 20 }],
      },
      capitalTransactions: [
        {
          id: "c1",
          type: "pay-in",
          amount: 1000,
          currency: "USD",
          baseCurrencyAmount: 1000,
          source: "money-insight",
          sourceRef: "l1",
          date: 1764565200,
          createdAt: 1764565200,
          syncVersion: 1,
        },
        {
          id: "m1",
          type: "pay-in",
          amount: 350,
          currency: "USD",
          baseCurrencyAmount: 350,
          source: "manual",
          date: 1764565200,
          createdAt: 1764565200,
          syncVersion: 1,
        },
      ],
      sellTransactions: [
        {
          id: "s1",
          entryId: "e1",
          portfolioId: "p1",
          sellPrice: 120,
          quantity: 10,
          sellDate: 1764565200,
          fees: 0,
          currency: "USD",
          realizedGainLoss: 200,
          costBasisPerUnit: 100,
          createdAt: 1764565200,
          syncVersion: 1,
        },
      ],
      couponPayments: [
        {
          id: "cp1",
          entryId: "e1",
          paymentDate: 1764565200,
          amount: 45,
          currency: "USD",
          createdAt: 1764565200,
          syncVersion: 1,
        },
      ],
    });

    render(
      <CapitalReconciliationPanel
        summary={summary}
        formatCurrency={formatCurrency}
      />,
    );

    const toggle = screen.getByRole("button", {
      name: /Reconciliation & Gain\/Loss/i,
    });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(/MI Investment Initial Balance/i)).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    expect(screen.getByText(/✓ Matched/i)).toBeInTheDocument();
    expect(screen.getByText(/FC manual-only net/i)).toBeInTheDocument();
    expect(screen.getByText("$350.00")).toBeInTheDocument();
    expect(screen.getByText(/MI Investment Initial Balance/i)).toBeInTheDocument();
    expect(screen.getByText("$2500.00")).toBeInTheDocument();
    expect(screen.getByText("Coupon Payments")).toBeInTheDocument();
    expect(screen.getByText("$45.00")).toBeInTheDocument();
    expect(
      screen.getByText(/Gain\/loss not yet recorded in Money Insight: \+\$165\.00/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/record as income\/expense on your Investment account in Money Insight/i),
    ).toBeInTheDocument();
  });

  it("shows Linked Variance, omits bogus FX-rate drift, and hides Coupon Payments when zero", () => {
    const summary = computeCapitalReconciliationSummary({
      baseCurrency: "USD",
      ratesToBase: { VND: 1 / 25000 },
      flowsSummary: {
        flows: [
          {
            legTxId: "l-vnd",
            transferId: "t1",
            direction: "in",
            amount: 24_500_000, // $980 today
            currency: "VND",
            date: "2026-12-01",
            accountId: "a1",
            accountName: "SSI",
            fingerprint: "fp1",
          },
        ],
        initialBalanceTotals: [],
        nonTransferTotals: [],
      },
      capitalTransactions: [
        {
          id: "c-usd",
          type: "pay-in",
          amount: 1000,
          currency: "USD",
          baseCurrencyAmount: 1000,
          source: "money-insight",
          sourceRef: "l-vnd",
          date: 1764565200,
          createdAt: 1764565200,
          syncVersion: 1,
        },
        {
          id: "c-stale",
          type: "pay-in",
          amount: 25_000_000,
          currency: "VND",
          baseCurrencyAmount: 25_000_000, // untagged stale value ignored
          source: "money-insight",
          sourceRef: "gone-leg",
          date: 1764565200,
          createdAt: 1764565200,
          syncVersion: 1,
        },
      ],
      sellTransactions: [],
      couponPayments: [],
    });

    render(
      <CapitalReconciliationPanel
        summary={summary}
        formatCurrency={formatCurrency}
        defaultOpen
      />,
    );

    expect(screen.getByText(/Linked Variance \(incl\. cross-currency\)/i)).toBeInTheDocument();
    expect(screen.queryByText(/FX-rate drift/i)).not.toBeInTheDocument();
    expect(screen.queryByText("Coupon Payments")).not.toBeInTheDocument();
  });

  it("renders unsupported currency warning without crashing", () => {
    const summary = computeCapitalReconciliationSummary({
      baseCurrency: "USD",
      flowsSummary: {
        flows: [
          {
            legTxId: "l-btc",
            transferId: "t1",
            direction: "in",
            amount: 0.5,
            currency: "BTC",
            date: "2026-12-01",
            accountId: "a1",
            accountName: "Ledger",
            fingerprint: "fp-btc",
          },
        ],
        initialBalanceTotals: [],
        nonTransferTotals: [],
      },
      capitalTransactions: [],
      sellTransactions: [],
      couponPayments: [],
    });

    render(
      <CapitalReconciliationPanel
        summary={summary}
        formatCurrency={formatCurrency}
        defaultOpen
      />,
    );

    expect(
      screen.getByText(/Unsupported currency for conversion: BTC/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/Check variance/i)).toBeInTheDocument();
  });

  it("surfaces warning banner and gain/loss advisory when returnsLoadError is set", () => {
    const summary = computeCapitalReconciliationSummary({
      baseCurrency: "USD",
      flowsSummary: {
        flows: [],
        initialBalanceTotals: [],
        nonTransferTotals: [{ currency: "USD", income: 100, expense: 0 }],
      },
      capitalTransactions: [],
      sellTransactions: [],
      couponPayments: [],
    });

    render(
      <CapitalReconciliationPanel
        summary={summary}
        formatCurrency={formatCurrency}
        defaultOpen
        returnsLoadError="IndexedDB read failed"
      />,
    );

    expect(
      screen.getByText(/Failed to load local realized returns \(IndexedDB read failed\)/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Realized P&L and coupons could not be loaded from local storage/i),
    ).toBeInTheDocument();
  });
});
