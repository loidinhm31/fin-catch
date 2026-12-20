import "@testing-library/jest-dom/vitest";
import React from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CapitalSummary, CurrencyCode } from "../../shared";
import { CapitalAccountCard } from "./CapitalAccountCard";

const formatCurrency = (value: number, currency: CurrencyCode = "VND") =>
  `${value.toLocaleString()} ${currency}`;

const makeSummary = (overrides: Partial<CapitalSummary> = {}): CapitalSummary => ({
  baseCurrency: "VND",
  totalPayIn: 10_000_000,
  totalWithdraw: 0,
  totalBuyDeduction: 0,
  totalSellCredit: 0,
  availableCapital: 10_000_000,
  totalInvested: 0,
  netCapitalFlow: 10_000_000,
  unconvertedCount: 0,
  ...overrides,
});

describe("CapitalAccountCard", () => {
  it("shows no warning or error when unconvertedCount is 0", () => {
    render(
      <CapitalAccountCard
        summary={makeSummary()}
        formatCurrency={formatCurrency}
        onPayIn={vi.fn()}
        onWithdraw={vi.fn()}
      />,
    );

    expect(screen.queryByText(/excluded — FX rate unavailable/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Updating FX rates/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Unable to load capital transactions/i)).not.toBeInTheDocument();
  });

  it("shows unconvertedCount warning when FX rate is unavailable and not loading", () => {
    render(
      <CapitalAccountCard
        summary={makeSummary({ unconvertedCount: 2 })}
        formatCurrency={formatCurrency}
        onPayIn={vi.fn()}
        onWithdraw={vi.fn()}
      />,
    );

    expect(
      screen.getByText(/2 transaction\(s\) excluded — FX rate unavailable for VND\./i),
    ).toBeInTheDocument();
  });

  it("suppresses FX-unavailable warning and shows updating status while isRatesLoading is true", () => {
    render(
      <CapitalAccountCard
        summary={makeSummary({ unconvertedCount: 1 })}
        formatCurrency={formatCurrency}
        onPayIn={vi.fn()}
        onWithdraw={vi.fn()}
        isRatesLoading
      />,
    );

    expect(screen.getByText(/Updating FX rates for VND/i)).toBeInTheDocument();
    expect(screen.queryByText(/excluded — FX rate unavailable/i)).not.toBeInTheDocument();
  });

  it("shows loadError instead of FX-unavailable warning when database load fails", () => {
    render(
      <CapitalAccountCard
        summary={makeSummary({ unconvertedCount: 1 })}
        formatCurrency={formatCurrency}
        onPayIn={vi.fn()}
        onWithdraw={vi.fn()}
        isRatesLoading
        loadError="IndexedDB read failed"
      />,
    );

    expect(
      screen.getByText(/Unable to load capital transactions \(IndexedDB read failed\)\./i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Updating FX rates/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/excluded — FX rate unavailable/i)).not.toBeInTheDocument();
  });
});
