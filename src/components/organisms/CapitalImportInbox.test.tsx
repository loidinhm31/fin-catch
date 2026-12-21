import "@testing-library/jest-dom/vitest";
import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type {
  CapitalImportDecision,
  CapitalSummary,
  CapitalTransaction,
  InvestmentFlow,
} from "../../shared";
import type { ReconcileResult } from "../../utils/capital-import-reconcile";
import { CapitalImportInbox, type CapitalImportInboxProps } from "./CapitalImportInbox";
import { CapitalTransactionHistory } from "./CapitalTransactionHistory";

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
  date: 1764565200, // 2025-12-01
  createdAt: 1764565200,
  syncVersion: 1,
  ...overrides,
});

const emptyGroups = (): ReconcileResult => ({
  new: [],
  changed: [],
  gone: [],
  conflicts: [],
  linkedOk: [],
  ignored: [],
  fallbackManualByType: {
    "pay-in": [],
    withdraw: [],
  },
});

const makeProps = (
  overrides: Partial<CapitalImportInboxProps> = {},
): CapitalImportInboxProps => ({
  isOpen: true,
  onClose: vi.fn(),
  baseCurrency: "USD",
  status: "ready",
  error: null,
  errorCode: null,
  groups: emptyGroups(),
  onRefresh: vi.fn(),
  onImportOne: vi.fn(),
  onImportAllWithoutSuggestions: vi.fn(),
  onLinkOne: vi.fn(),
  onUnlinkOne: vi.fn(),
  onIgnoreOne: vi.fn(),
  onUnignoreOne: vi.fn(),
  onApplyChanged: vi.fn(),
  onApplyChangedKeepManual: vi.fn(),
  onApplyAllChanged: vi.fn(),
  onApplyGone: vi.fn(),
  onApplyAllGone: vi.fn(),
  onKeepConflict: vi.fn(),
  formatDate: (ts) => new Date(ts * 1000).toISOString().slice(0, 10),
  ...overrides,
});

describe("CapitalImportInbox", () => {
  it("renders FLOWS_UNAUTHENTICATED message, retry button, and performs zero writes", async () => {
    const onRefresh = vi.fn();
    const onImportOne = vi.fn();
    const onApplyChanged = vi.fn();
    const onApplyGone = vi.fn();
    const onKeepConflict = vi.fn();
    render(
      <CapitalImportInbox
        {...makeProps({
          status: "error",
          errorCode: "FLOWS_UNAUTHENTICATED",
          error: "Unauthenticated",
          onRefresh,
          onImportOne,
          onApplyChanged,
          onApplyGone,
          onKeepConflict,
        })}
      />,
    );

    expect(screen.getByText(/Please log in to your account/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Retry/i }));
    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
    expect(onImportOne).not.toHaveBeenCalled();
    expect(onApplyChanged).not.toHaveBeenCalled();
    expect(onApplyGone).not.toHaveBeenCalled();
    expect(onKeepConflict).not.toHaveBeenCalled();
  });

  it("renders FLOWS_FORBIDDEN message inside modal and performs zero writes", () => {
    const onImportOne = vi.fn();
    const onApplyChanged = vi.fn();
    render(
      <CapitalImportInbox
        {...makeProps({
          status: "error",
          errorCode: "FLOWS_FORBIDDEN",
          error: "Forbidden",
          onImportOne,
          onApplyChanged,
        })}
      />,
    );

    expect(
      screen.getByText("Grant Money Insight access to this account"),
    ).toBeInTheDocument();
    expect(onImportOne).not.toHaveBeenCalled();
    expect(onApplyChanged).not.toHaveBeenCalled();
  });

  it.each([
    [
      "FLOWS_GRANT_REQUIRED",
      "Cross-app access not approved",
      /contact an admin to enable Money Insight/i,
    ],
    [
      "FLOWS_GRANT_REVOKED",
      "Cross-app access revoked",
      /contact an admin to re-enable Money Insight/i,
    ],
    [
      "FLOWS_GRANT_EXPIRED",
      "Cross-app access expired",
      /contact an admin to renew Money Insight/i,
    ],
  ] as const)(
    "renders distinct admin-only UX for %s without a request-grant button",
    (errorCode, heading, messagePattern) => {
      const onImportOne = vi.fn();
      render(
        <CapitalImportInbox
          {...makeProps({
            status: "error",
            errorCode,
            error: null,
            onImportOne,
          })}
        />,
      );

      expect(screen.getByText(heading)).toBeInTheDocument();
      expect(screen.getByText(messagePattern)).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /request/i }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText("Grant Money Insight access to this account"),
      ).not.toBeInTheDocument();
      expect(onImportOne).not.toHaveBeenCalled();
    },
  );

  it("renders FLOWS_UNAVAILABLE message, retry button, and performs zero writes", async () => {
    const onRefresh = vi.fn();
    const onImportOne = vi.fn();
    const onApplyGone = vi.fn();
    render(
      <CapitalImportInbox
        {...makeProps({
          status: "error",
          errorCode: "FLOWS_UNAVAILABLE",
          error: "Network offline",
          onRefresh,
          onImportOne,
          onApplyGone,
        })}
      />,
    );

    expect(screen.getByText("Unable to load Money Insight flows")).toBeInTheDocument();
    expect(screen.getByText("Network offline")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Retry/i }));
    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
    expect(onImportOne).not.toHaveBeenCalled();
    expect(onApplyGone).not.toHaveBeenCalled();
  });

  it("handles New items: FX badge, unsupported currency disabling Import, bulk import without suggestions, and ignore", async () => {
    const flowUsd = makeFlow({ legTxId: "leg-usd", amount: 500, currency: "USD" });
    const flowVnd = makeFlow({
      legTxId: "leg-vnd",
      amount: 25000000,
      currency: "VND",
      accountName: "SSI",
    });
    const flowBad = makeFlow({
      legTxId: "leg-bad",
      amount: 100,
      currency: "BTC",
      accountName: "Crypto",
    });
    const onImportOne = vi.fn();
    const onImportAllWithoutSuggestions = vi.fn();
    const onIgnoreOne = vi.fn();

    render(
      <CapitalImportInbox
        {...makeProps({
          groups: {
            ...emptyGroups(),
            new: [
              { flow: flowUsd, suggestions: [] },
              { flow: flowVnd, suggestions: [makeTx({ id: "sug-1", currency: "VND", amount: 25000000 })] },
              { flow: flowBad, suggestions: [] },
            ],
          },
          onImportOne,
          onImportAllWithoutSuggestions,
          onIgnoreOne,
        })}
      />,
    );

    // Converted badge for supported foreign currency
    expect(screen.getByText("converted at today's rate")).toBeInTheDocument();

    // Unsupported currency warning and disabled import
    expect(screen.getByText("Unsupported currency: BTC")).toBeInTheDocument();
    const importButtons = screen.getAllByRole("button", { name: /^Import$/ });
    expect(importButtons[0]).not.toBeDisabled();
    expect(importButtons[1]).not.toBeDisabled();
    expect(importButtons[2]).toBeDisabled();

    // Bulk import counts only supported items without suggestions (leg-usd only)
    const bulkBtn = screen.getByRole("button", {
      name: /Import all without suggestions \(1\)/i,
    });
    fireEvent.click(bulkBtn);
    await waitFor(() => expect(onImportAllWithoutSuggestions).toHaveBeenCalledTimes(1));

    // Import one
    fireEvent.click(importButtons[0]);
    await waitFor(() => expect(onImportOne).toHaveBeenCalledWith(flowUsd));

    // Ignore one
    const ignoreButtons = screen.getAllByRole("button", { name: /^Ignore$/ });
    fireEvent.click(ignoreButtons[1]);
    await waitFor(() => expect(onIgnoreOne).toHaveBeenCalledWith(flowVnd));
  });

  it("shows suggestions first in Link picker plus fallback picker hiding already-linked manual rows", async () => {
    const flow = makeFlow({ legTxId: "leg-link", direction: "in", amount: 1000 });
    const suggestion = makeTx({ id: "sug-1", type: "pay-in", amount: 1002, notes: "Suggested row" });
    const fallbackUnlinked = makeTx({
      id: "fb-1",
      type: "pay-in",
      amount: 2000,
      notes: "Unlinked manual",
    });
    const alreadyLinked = makeTx({
      id: "linked-1",
      type: "pay-in",
      amount: 3000,
      source: "money-insight",
      sourceRef: "other-leg",
      notes: "Already linked row",
    });
    const onLinkOne = vi.fn();

    render(
      <CapitalImportInbox
        {...makeProps({
          groups: {
            ...emptyGroups(),
            new: [{ flow, suggestions: [suggestion] }],
            fallbackManualByType: {
              "pay-in": [suggestion, fallbackUnlinked, alreadyLinked],
              withdraw: [],
            },
          },
          onLinkOne,
        })}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Link$/i }));
    expect(screen.getByText(/Suggested matches/i)).toBeInTheDocument();
    expect(screen.getByText(/Suggested row/)).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: /Choose another unlinked manual row/i }),
    );
    expect(screen.getByText(/Unlinked manual/)).toBeInTheDocument();
    expect(screen.queryByText(/Already linked row/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Select$/ }));
    await waitFor(() => expect(onLinkOne).toHaveBeenCalledWith(flow, "fb-1"));
  });

  it("renders Changed actions: Keep manual & update fingerprint only for linked manual rows", async () => {
    const flowLinked = makeFlow({ legTxId: "leg-lm", amount: 1100 });
    const rowLinked = makeTx({ id: "row-lm", amount: 1000, source: "money-insight", sourceRef: "leg-lm" });
    const flowImported = makeFlow({ legTxId: "leg-imp", amount: 600 });
    const rowImported = makeTx({ id: "row-imp", amount: 500, source: "money-insight", sourceRef: "leg-imp" });
    const onApplyChanged = vi.fn();
    const onApplyChangedKeepManual = vi.fn();
    const onApplyAllChanged = vi.fn();

    render(
      <CapitalImportInbox
        {...makeProps({
          groups: {
            ...emptyGroups(),
            changed: [
              { flow: flowLinked, row: rowLinked, isLinkedManual: true },
              { flow: flowImported, row: rowImported, isLinkedManual: false },
            ],
          },
          onApplyChanged,
          onApplyChangedKeepManual,
          onApplyAllChanged,
        })}
      />,
    );

    const keepManualButtons = screen.getAllByRole("button", {
      name: /Keep manual & update fingerprint/i,
    });
    expect(keepManualButtons).toHaveLength(1);
    fireEvent.click(keepManualButtons[0]);
    await waitFor(() =>
      expect(onApplyChangedKeepManual).toHaveBeenCalledWith(flowLinked, "row-lm"),
    );

    const overwriteButtons = screen.getAllByRole("button", {
      name: /Overwrite with MI/i,
    });
    fireEvent.click(overwriteButtons[1]);
    await waitFor(() =>
      expect(onApplyChanged).toHaveBeenCalledWith(flowImported, "row-imp"),
    );

    fireEvent.click(screen.getByRole("button", { name: /Apply all/i }));
    await waitFor(() => expect(onApplyAllChanged).toHaveBeenCalledTimes(1));
  });

  it("disables Changed Apply all when all changed items use unsupported currencies", () => {
    const flowBad = makeFlow({ legTxId: "leg-btc", currency: "BTC", amount: 1 });
    const rowBad = makeTx({
      id: "row-btc",
      currency: "BTC" as never,
      amount: 0.5,
      source: "money-insight",
      sourceRef: "leg-btc",
    });

    render(
      <CapitalImportInbox
        {...makeProps({
          groups: {
            ...emptyGroups(),
            changed: [{ flow: flowBad, row: rowBad, isLinkedManual: false }],
          },
        })}
      />,
    );

    expect(screen.getByRole("button", { name: /Apply all/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Overwrite with MI/i })).toBeDisabled();
  });

  it("handles Gone items: Unlink directly, Remove and Remove all require confirm", async () => {
    const goneRow = makeTx({ id: "gone-1", source: "money-insight", sourceRef: "leg-g1", amount: 400 });
    const onUnlinkOne = vi.fn();
    const onApplyGone = vi.fn();
    const onApplyAllGone = vi.fn();

    render(
      <CapitalImportInbox
        {...makeProps({
          groups: {
            ...emptyGroups(),
            gone: [{ row: goneRow, isLinkedManual: true }],
          },
          onUnlinkOne,
          onApplyGone,
          onApplyAllGone,
        })}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Unlink$/i }));
    await waitFor(() => expect(onUnlinkOne).toHaveBeenCalledWith("gone-1"));

    // Remove requires confirm
    fireEvent.click(screen.getByRole("button", { name: /^Remove$/i }));
    expect(onApplyGone).not.toHaveBeenCalled();
    const dialog = screen.getByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /^Remove$/i }));
    await waitFor(() => expect(onApplyGone).toHaveBeenCalledWith("gone-1", "delete"));

    // Remove all requires confirm
    fireEvent.click(screen.getByRole("button", { name: /^Remove all$/i }));
    expect(onApplyAllGone).not.toHaveBeenCalled();
    const allDialog = screen.getByRole("alertdialog");
    fireEvent.click(within(allDialog).getByRole("button", { name: /^Remove all$/i }));
    await waitFor(() => expect(onApplyAllGone).toHaveBeenCalledTimes(1));
  });

  it("handles Conflicts with explicit confirm and selection", async () => {
    const flow = makeFlow({ legTxId: "leg-c1" });
    const rowA = makeTx({ id: "row-a", amount: 1000 });
    const rowB = makeTx({ id: "row-b", amount: 1005 });
    const onKeepConflict = vi.fn();

    render(
      <CapitalImportInbox
        {...makeProps({
          groups: {
            ...emptyGroups(),
            conflicts: [{ flow, rows: [rowA, rowB], suggestedKeepId: "row-b" }],
          },
          onKeepConflict,
        })}
      />,
    );

    const radios = screen.getAllByRole("radio");
    expect(radios[1]).toBeChecked();
    fireEvent.click(radios[0]);
    expect(radios[0]).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: /Keep selected/i }));
    expect(onKeepConflict).not.toHaveBeenCalled();
    const dialog = screen.getByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /Keep selected/i }));
    await waitFor(() => expect(onKeepConflict).toHaveBeenCalledWith("leg-c1", "row-a"));
  });

  it("falls back to suggestedKeepId when cached conflict selection disappears on refresh", async () => {
    const flow = makeFlow({ legTxId: "leg-c2" });
    const rowA = makeTx({ id: "row-a", amount: 1000 });
    const rowB = makeTx({ id: "row-b", amount: 1005 });
    const rowC = makeTx({ id: "row-c", amount: 1010 });
    const onKeepConflict = vi.fn();

    const { rerender } = render(
      <CapitalImportInbox
        {...makeProps({
          groups: {
            ...emptyGroups(),
            conflicts: [{ flow, rows: [rowA, rowB], suggestedKeepId: "row-b" }],
          },
          onKeepConflict,
        })}
      />,
    );

    const radios = screen.getAllByRole("radio");
    fireEvent.click(radios[0]); // select row-a
    expect(radios[0]).toBeChecked();

    // Refresh drops row-a and introduces row-c; suggestedKeepId is row-c
    rerender(
      <CapitalImportInbox
        {...makeProps({
          groups: {
            ...emptyGroups(),
            conflicts: [{ flow, rows: [rowB, rowC], suggestedKeepId: "row-c" }],
          },
          onKeepConflict,
        })}
      />,
    );

    const updatedRadios = screen.getAllByRole("radio");
    expect(updatedRadios[1]).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: /Keep selected/i }));
    const dialog = screen.getByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /Keep selected/i }));
    await waitFor(() => expect(onKeepConflict).toHaveBeenCalledWith("leg-c2", "row-c"));
  });

  it("toggles Show ignored and calls unignoreOne", async () => {
    const flow = makeFlow({ legTxId: "leg-ig", amount: 250 });
    const decision: CapitalImportDecision = {
      id: "dec-1",
      sourceRef: "leg-ig",
      decision: "ignored",
      decidedAt: 1764565200,
      syncVersion: 1,
    };
    const onUnignoreOne = vi.fn();

    render(
      <CapitalImportInbox
        {...makeProps({
          groups: {
            ...emptyGroups(),
            ignored: [{ flow, decision }],
          },
          onUnignoreOne,
        })}
      />,
    );

    expect(screen.queryByRole("button", { name: /Un-ignore/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Show ignored \(1\)/i }));
    fireEvent.click(screen.getByRole("button", { name: /Un-ignore/i }));
    await waitFor(() => expect(onUnignoreOne).toHaveBeenCalledWith("dec-1"));
  });
});

describe("CapitalTransactionHistory", () => {
  it("shows 'from Money Insight' badge on money-insight rows and stays read-only", () => {
    render(
      <CapitalTransactionHistory
        transactions={[
          makeTx({ id: "mi-1", source: "money-insight", amount: 500 }),
          makeTx({ id: "man-1", source: "manual", amount: 300 }),
        ]}
        displayCurrency="USD"
        formatDate={() => "2026-12-01"}
      />,
    );

    expect(screen.getAllByText("from Money Insight")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /edit/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /delete/i })).not.toBeInTheDocument();
  });

  it("shows converted equivalent from live ratesToBase instead of stale baseCurrencyAmount", () => {
    const { rerender } = render(
      <CapitalTransactionHistory
        transactions={[
          makeTx({
            id: "usd-1",
            amount: 100,
            currency: "USD",
            baseCurrencyAmount: 100, // stale USD value
          }),
        ]}
        displayCurrency="VND"
        ratesToBase={{ USD: 25_000 }}
        formatDate={() => "2026-12-01"}
      />,
    );

    expect(screen.getByText(/≈ 2,500,000 VND/)).toBeInTheDocument();

    rerender(
      <CapitalTransactionHistory
        transactions={[
          makeTx({
            id: "usd-1",
            amount: 100,
            currency: "USD",
            baseCurrencyAmount: 100, // stale USD value
          }),
        ]}
        displayCurrency="VND"
        ratesToBase={{}}
        formatDate={() => "2026-12-01"}
      />,
    );

    expect(screen.queryByText(/≈/)).not.toBeInTheDocument();
  });
});

describe("CapitalImportInbox currency selector", () => {
  it("labels CurrencySelect accessibly and calls onBaseCurrencyChange when selecting VND", async () => {
    const origScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = vi.fn();
    try {
      const onBaseCurrencyChange = vi.fn();
      render(
        <CapitalImportInbox
          {...makeProps({
            baseCurrency: "USD",
            onBaseCurrencyChange,
          })}
        />,
      );

      const combobox = screen.getByRole("combobox", {
        name: /Display & conversion currency/i,
      });
      expect(combobox).toBeInTheDocument();

      fireEvent.keyDown(combobox, { key: "ArrowDown" });
      const vndOption = await screen.findByRole("option", { name: /VND/i });
      fireEvent.click(vndOption);

      await waitFor(() =>
        expect(onBaseCurrencyChange).toHaveBeenCalledWith("VND"),
      );
    } finally {
      Element.prototype.scrollIntoView = origScrollIntoView;
    }
  });
});

describe("PortfolioPage with 0 portfolios and 403 flows", () => {
  it("renders CapitalAccountCard and Import button without error banner on card when portfolios is empty", async () => {
    vi.resetModules();
    const summary: CapitalSummary = {
      baseCurrency: "USD",
      totalPayIn: 1000,
      totalWithdraw: 0,
      totalBuyDeduction: 0,
      totalSellCredit: 0,
      availableCapital: 1000,
      totalInvested: 0,
      netCapitalFlow: 1000,
    };

    const refreshMock = vi.fn();
    vi.doMock("../../hooks", async () => {
      const actual = await vi.importActual<typeof import("../../hooks")>("../../hooks");
      return {
        ...actual,
        usePortfolios: () => ({
          portfolios: [],
          selectedPortfolioId: null,
          selectedPortfolio: null,
          setSelectedPortfolioId: vi.fn(),
          deletePortfolio: vi.fn(),
          loadPortfolios: vi.fn(),
          error: null,
        }),
        usePortfolioEntries: () => ({
          entries: [],
          isLoading: false,
          loadEntries: vi.fn(),
          deleteEntry: vi.fn(),
          deleteError: null,
        }),
        usePortfolioPerformance: () => ({ performance: null }),
        useHoldingsPerformance: () => ({
          timeframe: "1m",
          setTimeframe: vi.fn(),
          data: [],
          isLoading: false,
          showChart: false,
          setShowChart: vi.fn(),
        }),
        useCapitalAccount: () => ({
          summary,
          transactions: [],
          ratesToBase: {},
          payIn: vi.fn(),
          withdraw: vi.fn(),
          refresh: refreshMock,
        }),
        useCapitalImport: () => ({
          status: "error",
          error: "Forbidden",
          errorCode: "FLOWS_FORBIDDEN",
          groups: emptyGroups(),
          flowsSummary: null,
          refresh: vi.fn(),
          importOne: vi.fn(),
          importAllWithoutSuggestions: vi.fn(),
          linkOne: vi.fn(),
          unlinkOne: vi.fn(),
          ignoreOne: vi.fn(),
          unignoreOne: vi.fn(),
          applyChanged: vi.fn(),
          applyChangedKeepManual: vi.fn(),
          applyAllChanged: vi.fn(),
          applyGone: vi.fn(),
          applyAllGone: vi.fn(),
          keepConflict: vi.fn(),
        }),
      };
    });

    const { PortfolioPage } = await import("../pages/PortfolioPage");
    render(<PortfolioPage />);

    // Card renders even with 0 portfolios
    expect(screen.getByText("Capital Account")).toBeInTheDocument();
    expect(screen.getByText("No portfolios yet")).toBeInTheDocument();
    const importBtn = screen.getByRole("button", {
      name: /Import from Money Insight \(0\)/i,
    });
    expect(importBtn).toBeInTheDocument();

    // No error banner or reconciliation panel on the card before opening modal
    expect(
      screen.queryByText("Grant Money Insight access to this account"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Reconciliation & Gain\/Loss/i),
    ).not.toBeInTheDocument();

    // Message appears inside modal when opened
    fireEvent.click(importBtn);
    expect(
      screen.getByText("Grant Money Insight access to this account"),
    ).toBeInTheDocument();

    vi.doUnmock("../../hooks");
  });

  it.each([
    ["FLOWS_UNAUTHENTICATED", "Sign in required"],
    ["FLOWS_UNAVAILABLE", "Unable to load Money Insight flows"],
  ] as const)(
    "hides reconciliation panel on %s error state",
    async (errorCode, modalHeading) => {
      vi.resetModules();
      const summary: CapitalSummary = {
        baseCurrency: "USD",
        totalPayIn: 1000,
        totalWithdraw: 0,
        totalBuyDeduction: 0,
        totalSellCredit: 0,
        availableCapital: 1000,
        totalInvested: 0,
        netCapitalFlow: 1000,
      };

      vi.doMock("../../hooks", async () => {
        const actual = await vi.importActual<typeof import("../../hooks")>("../../hooks");
        return {
          ...actual,
          usePortfolios: () => ({
            portfolios: [],
            selectedPortfolioId: null,
            selectedPortfolio: null,
            setSelectedPortfolioId: vi.fn(),
            deletePortfolio: vi.fn(),
            loadPortfolios: vi.fn(),
            error: null,
          }),
          usePortfolioEntries: () => ({
            entries: [],
            isLoading: false,
            loadEntries: vi.fn(),
            deleteEntry: vi.fn(),
            deleteError: null,
          }),
          usePortfolioPerformance: () => ({ performance: null }),
          useHoldingsPerformance: () => ({
            timeframe: "1m",
            setTimeframe: vi.fn(),
            data: [],
            isLoading: false,
            showChart: false,
            setShowChart: vi.fn(),
          }),
          useCapitalAccount: () => ({
            summary,
            transactions: [],
            ratesToBase: {},
            payIn: vi.fn(),
            withdraw: vi.fn(),
            refresh: vi.fn(),
          }),
          useCapitalImport: () => ({
            status: "error",
            error: errorCode,
            errorCode,
            groups: emptyGroups(),
            flowsSummary: null,
            refresh: vi.fn(),
            importOne: vi.fn(),
            importAllWithoutSuggestions: vi.fn(),
            linkOne: vi.fn(),
            unlinkOne: vi.fn(),
            ignoreOne: vi.fn(),
            unignoreOne: vi.fn(),
            applyChanged: vi.fn(),
            applyChangedKeepManual: vi.fn(),
            applyAllChanged: vi.fn(),
            applyGone: vi.fn(),
            applyAllGone: vi.fn(),
            keepConflict: vi.fn(),
          }),
        };
      });

      const { PortfolioPage } = await import("../pages/PortfolioPage");
      render(<PortfolioPage />);

      expect(
        screen.queryByText(/Reconciliation & Gain\/Loss/i),
      ).not.toBeInTheDocument();
      fireEvent.click(
        screen.getByRole("button", { name: /Import from Money Insight \(0\)/i }),
      );
      expect(screen.getByText(modalHeading)).toBeInTheDocument();

      vi.doUnmock("../../hooks");
    },
  );
});
