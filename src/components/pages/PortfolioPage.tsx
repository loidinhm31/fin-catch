import React, { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronUp, Wallet } from "lucide-react";
import {
  BondCouponPayment,
  CurrencyCode,
  PortfolioEntry,
  SellTransaction,
} from "../../shared";
import {
  listAllCouponPayments,
  listAllSellTransactions,
} from "../../services";
import {
  formatCurrency as formatCurrencyUtil,
  getExchangeRate,
  getPreference,
  isSupportedCurrency,
  setPreference,
} from "../../utils";
import {
  collectReconciliationCurrencies,
  computeCapitalReconciliationSummary,
  type RatesToBaseMap,
} from "../../utils/capital-reconciliation-summary";
import { ConfirmDialog, CubeShape } from "../atoms";
import {
  AddEditEntryModal,
  CapitalAccountCard,
  CapitalImportInbox,
  CapitalReconciliationPanel,
  CapitalTransactionHistory,
  CreatePortfolioModal,
  CurrencySelectorSection,
  HoldingsChartSection,
  HoldingsSection,
  PayInWithdrawModal,
  PerformanceSummaryCard,
  PortfolioSelector,
  SellEntryModal,
} from "../organisms";
import { AlertModeSelector } from "../molecules";
import {
  useCapitalAccount,
  useCapitalImport,
  useHoldingsPerformance,
  usePortfolioEntries,
  usePortfolioPerformance,
  usePortfolios,
} from "../../hooks";

export const PortfolioPage: React.FC = () => {
  // Hooks for data management
  const {
    portfolios,
    selectedPortfolioId,
    selectedPortfolio,
    setSelectedPortfolioId,
    deletePortfolio,
    loadPortfolios,
    error: portfolioError,
  } = usePortfolios();

  const {
    entries,
    isLoading: isEntriesLoading,
    loadEntries,
    deleteEntry,
    deleteError,
  } = usePortfolioEntries(selectedPortfolioId);

  const [displayCurrency, setDisplayCurrency] = useState<CurrencyCode>(
    () => getPreference("displayCurrency") || "USD",
  );

  const { performance } = usePortfolioPerformance(entries, displayCurrency);

  const {
    timeframe,
    setTimeframe,
    data: holdingsData,
    isLoading: isHoldingsLoading,
    showChart,
    setShowChart,
  } = useHoldingsPerformance(entries, displayCurrency);

  const {
    summary: capitalSummary,
    transactions: capitalTransactions,
    ratesToBase: capitalRatesToBase,
    isRatesLoading: isCapitalRatesLoading,
    loadError: capitalLoadError,
    payIn,
    withdraw,
    refresh: refreshCapital,
  } = useCapitalAccount(displayCurrency);

  const capitalImport = useCapitalImport(displayCurrency, refreshCapital);
  const { refresh: refreshCapitalImport } = capitalImport;

  useEffect(() => {
    void refreshCapitalImport();
  }, [refreshCapitalImport]);

  const importInboxCount =
    capitalImport.groups.new.length +
    capitalImport.groups.changed.length +
    capitalImport.groups.gone.length +
    capitalImport.groups.conflicts.length;

  // Reconciliation supporting data (loaded only when MI flows are ready)
  const [allSellTransactions, setAllSellTransactions] = useState<SellTransaction[]>([]);
  const [allCouponPayments, setAllCouponPayments] = useState<BondCouponPayment[]>([]);
  const [returnsLoadError, setReturnsLoadError] = useState<string | null>(null);
  const [ratesState, setRatesState] = useState<{
    baseCurrency: CurrencyCode;
    rates: RatesToBaseMap;
  }>({ baseCurrency: displayCurrency, rates: {} });
  const [reconciliationRev, setReconciliationRev] = useState(0);

  const isFlowsReady =
    capitalImport.status === "ready" && capitalImport.flowsSummary !== null;

  useEffect(() => {
    if (!isFlowsReady) return;
    let cancelled = false;
    setReturnsLoadError(null);
    void Promise.all([listAllSellTransactions(), listAllCouponPayments()])
      .then(([sells, coupons]) => {
        if (cancelled) return;
        setAllSellTransactions(sells);
        setAllCouponPayments(coupons);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error("Failed to load realized returns for reconciliation:", err);
        setReturnsLoadError(
          err instanceof Error ? err.message : "Unable to read local database",
        );
      });
    return () => {
      cancelled = true;
    };
  }, [isFlowsReady, capitalImport.flowsSummary, reconciliationRev]);

  const neededCurrenciesKey = useMemo(() => {
    if (!isFlowsReady || !capitalImport.flowsSummary) return "";
    return collectReconciliationCurrencies({
      flowsSummary: capitalImport.flowsSummary,
      capitalTransactions,
      sellTransactions: allSellTransactions,
      couponPayments: allCouponPayments,
      baseCurrency: displayCurrency,
    }).join(",");
  }, [
    isFlowsReady,
    capitalImport.flowsSummary,
    capitalTransactions,
    allSellTransactions,
    allCouponPayments,
    displayCurrency,
  ]);

  useEffect(() => {
    if (!isFlowsReady || !neededCurrenciesKey) {
      setRatesState({ baseCurrency: displayCurrency, rates: {} });
      return;
    }
    const currencies = neededCurrenciesKey
      .split(",")
      .filter((c): c is CurrencyCode => isSupportedCurrency(c));
    if (currencies.length === 0) {
      setRatesState({ baseCurrency: displayCurrency, rates: {} });
      return;
    }
    setRatesState((prev) =>
      prev.baseCurrency === displayCurrency
        ? prev
        : { baseCurrency: displayCurrency, rates: {} },
    );
    let cancelled = false;
    void Promise.allSettled(
      currencies.map(async (curr) => ({
        curr,
        rate: await getExchangeRate(curr, displayCurrency),
      })),
    ).then((results) => {
      if (cancelled) return;
      const next: RatesToBaseMap = {};
      for (const res of results) {
        if (res.status === "fulfilled") {
          next[res.value.curr] = res.value.rate;
        }
      }
      setRatesState({ baseCurrency: displayCurrency, rates: next });
    });
    return () => {
      cancelled = true;
    };
  }, [isFlowsReady, neededCurrenciesKey, displayCurrency]);

  const reconciliationSummary = useMemo(() => {
    if (!isFlowsReady || !capitalImport.flowsSummary) return null;
    const activeRatesToBase =
      ratesState.baseCurrency === displayCurrency ? ratesState.rates : {};
    return computeCapitalReconciliationSummary({
      flowsSummary: capitalImport.flowsSummary,
      capitalTransactions,
      sellTransactions: allSellTransactions,
      couponPayments: allCouponPayments,
      baseCurrency: displayCurrency,
      ratesToBase: activeRatesToBase,
    });
  }, [
    isFlowsReady,
    capitalImport.flowsSummary,
    capitalTransactions,
    allSellTransactions,
    allCouponPayments,
    displayCurrency,
    ratesState,
  ]);

  // Modal state
  const [showCreatePortfolio, setShowCreatePortfolio] = useState(false);
  const [editingPortfolio, setEditingPortfolio] = useState<
    typeof selectedPortfolio | null
  >(null);
  const [showAddEntry, setShowAddEntry] = useState(false);
  const [editingEntry, setEditingEntry] = useState<PortfolioEntry | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [portfolioToDelete, setPortfolioToDelete] = useState<string | null>(null);

  // Sell modal state
  const [sellingEntry, setSellingEntry] = useState<PortfolioEntry | null>(null);

  // Capital modal state
  const [capitalModalType, setCapitalModalType] = useState<"pay-in" | "withdraw" | null>(null);
  const [showImportInbox, setShowImportInbox] = useState(false);

  // Capital history visibility
  const [showCapitalHistory, setShowCapitalHistory] = useState(false);

  // Handlers
  const handleCurrencyChange = (currency: CurrencyCode) => {
    setDisplayCurrency(currency);
    setPreference("displayCurrency", currency);
  };

  const handleEditPortfolioClick = (portfolioId: string) => {
    const portfolio = portfolios.find((p) => p.id === portfolioId);
    if (portfolio) {
      setEditingPortfolio(portfolio);
      setShowCreatePortfolio(true);
    }
  };

  const handleDeletePortfolioClick = (portfolioId: string) => {
    setPortfolioToDelete(portfolioId);
    setShowDeleteConfirm(true);
  };

  const handleDeletePortfolioConfirm = async () => {
    if (!portfolioToDelete) return;

    try {
      await deletePortfolio(portfolioToDelete);
      setPortfolioToDelete(null);
      setReconciliationRev((r) => r + 1);
    } catch (err) {
      console.error("Failed to delete portfolio:", err);
    }
  };

  const handleEditEntry = (entry: PortfolioEntry) => {
    setEditingEntry(entry);
    setShowAddEntry(true);
  };

  const handleSellEntry = (entry: PortfolioEntry) => {
    setSellingEntry(entry);
  };

  // Formatting helpers
  const formatCurrency = (value: number, currency?: CurrencyCode) => {
    return formatCurrencyUtil(value, currency || displayCurrency);
  };

  const formatPercentage = (value: number) => {
    return `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
  };

  const formatDate = (timestamp: number) => {
    return new Date(timestamp * 1000).toLocaleDateString();
  };

  return (
    <div className="screen-explore cyber-grid-bg min-h-screen">
      <div className="relative z-10 mx-4 pb-28 min-h-[calc(100vh-4rem)] overflow-hidden">
        <div className="h-full">
          {/* Header */}
          <div className="flex justify-between items-start mb-8">
            <div>
              <h1
                style={{
                  fontSize: "var(--text-3xl)",
                  fontWeight: "var(--font-bold)",
                  color: "var(--color-text-primary)",
                }}
              >
                PORTFOLIO
              </h1>
              <p
                style={{
                  fontSize: "var(--text-sm)",
                  color: "var(--color-text-primary)",
                  opacity: 0.7,
                }}
              >
                Track your investments
              </p>
              <div className="mt-2">
                <AlertModeSelector />
              </div>
            </div>
            <CubeShape className="animate-float" variant="pink" />
          </div>

          {/* Portfolio Selector & Currency Selector */}
          <div className="mb-6 space-y-4">
            <PortfolioSelector
              portfolios={portfolios}
              selectedPortfolioId={selectedPortfolioId}
              onSelect={setSelectedPortfolioId}
              onEdit={handleEditPortfolioClick}
              onDelete={handleDeletePortfolioClick}
              onCreateNew={() => {
                setEditingPortfolio(null);
                setShowCreatePortfolio(true);
              }}
            />

            <CurrencySelectorSection
              selectedCurrency={displayCurrency}
              onSelectCurrency={handleCurrencyChange}
            />
          </div>

          {/* Error Display */}
          {portfolioError && !showCreatePortfolio && !showAddEntry && (
            <div
              className="mb-6 p-4 rounded-xl"
              style={{
                backgroundColor: "var(--color-alert-error-bg)",
                borderWidth: "1px",
                borderStyle: "solid",
                borderColor: "var(--color-alert-error-border)",
              }}
            >
              <p
                style={{
                  fontWeight: "var(--font-bold)",
                  color: "var(--color-alert-error-text)",
                  fontSize: "var(--text-sm)",
                }}
              >
                Error
              </p>
              <p
                style={{
                  color: "var(--color-alert-error-text)",
                  fontSize: "var(--text-xs)",
                  marginTop: "var(--space-1)",
                }}
              >
                {portfolioError}
              </p>
            </div>
          )}

          {/* Capital Account (visible even with 0 portfolios) */}
          {capitalSummary && (
            <CapitalAccountCard
              summary={capitalSummary}
              formatCurrency={formatCurrency}
              onPayIn={() => setCapitalModalType("pay-in")}
              onWithdraw={() => setCapitalModalType("withdraw")}
              importCount={importInboxCount}
              onOpenImportInbox={() => setShowImportInbox(true)}
              isRatesLoading={isCapitalRatesLoading}
              loadError={capitalLoadError}
              reconciliationPanel={
                reconciliationSummary ? (
                  <CapitalReconciliationPanel
                    summary={reconciliationSummary}
                    formatCurrency={formatCurrency}
                    returnsLoadError={returnsLoadError}
                  />
                ) : undefined
              }
            />
          )}

          {/* Capital Transaction History (collapsible, visible even with 0 portfolios) */}
          {capitalTransactions.length > 0 && (
            <div className="mb-6">
              <button
                onClick={() => setShowCapitalHistory((v) => !v)}
                className="flex items-center gap-2 mb-2"
                style={{
                  fontSize: "var(--text-sm)",
                  color: "var(--color-text-secondary)",
                }}
              >
                {showCapitalHistory ? (
                  <ChevronUp className="w-4 h-4" />
                ) : (
                  <ChevronDown className="w-4 h-4" />
                )}
                Capital History ({capitalTransactions.length})
              </button>
              {showCapitalHistory && (
                <div className="glass-card p-4">
                  <CapitalTransactionHistory
                    transactions={capitalTransactions}
                    displayCurrency={displayCurrency}
                    ratesToBase={capitalRatesToBase}
                    formatDate={formatDate}
                  />
                </div>
              )}
            </div>
          )}

          {selectedPortfolio && (
            <>
              {/* Performance Summary */}
              {performance && (
                <PerformanceSummaryCard
                  performance={performance}
                  formatCurrency={formatCurrency}
                  formatPercentage={formatPercentage}
                />
              )}

              {/* Holdings Performance Chart Section */}
              {entries.length > 0 && (
                <HoldingsChartSection
                  showChart={showChart}
                  isLoading={isHoldingsLoading}
                  data={holdingsData}
                  timeframe={timeframe}
                  onShowChart={() => setShowChart(true)}
                  onHideChart={() => setShowChart(false)}
                  onTimeframeChange={setTimeframe}
                />
              )}

              {/* Delete error banner */}
              {deleteError && (
                <div
                  className="rounded-lg px-4 py-3 text-sm border"
                  style={{
                    background: "var(--color-alert-error-bg, rgba(239,68,68,0.1))",
                    borderColor: "var(--color-alert-error-border, rgba(239,68,68,0.3))",
                    color: "var(--color-red-500)",
                  }}
                >
                  {deleteError}
                </div>
              )}

              {/* Holdings Section */}
              <HoldingsSection
                performance={performance}
                isLoading={isEntriesLoading}
                displayCurrency={displayCurrency}
                onAdd={() => {
                  setEditingEntry(null);
                  setShowAddEntry(true);
                }}
                onEdit={handleEditEntry}
                onDelete={async (entryId) => {
                  await deleteEntry(entryId);
                  setReconciliationRev((r) => r + 1);
                }}
                onSell={handleSellEntry}
                onPaymentsChange={() => {
                  if (selectedPortfolioId) {
                    loadEntries(selectedPortfolioId);
                  }
                  setReconciliationRev((r) => r + 1);
                }}
                formatCurrency={formatCurrency}
                formatPercentage={formatPercentage}
                formatDate={formatDate}
              />
            </>
          )}

          {!selectedPortfolio && portfolios.length === 0 && (
            <div className="glass-card p-12 text-center">
              <Wallet
                className="w-16 h-16 mx-auto mb-4 opacity-30"
                style={{ color: "var(--color-accent-pink)" }}
              />
              <p
                style={{
                  fontSize: "var(--text-lg)",
                  fontWeight: "var(--font-bold)",
                  color: "var(--color-text-primary)",
                }}
              >
                No portfolios yet
              </p>
              <p
                style={{
                  fontSize: "var(--text-sm)",
                  color: "var(--color-text-primary)",
                  opacity: 0.7,
                  marginTop: "var(--space-2)",
                }}
              >
                Create your first portfolio to start tracking investments
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Modals */}
      <CreatePortfolioModal
        isOpen={showCreatePortfolio}
        onClose={() => {
          setShowCreatePortfolio(false);
          setEditingPortfolio(null);
        }}
        onSuccess={(portfolio) => {
          setShowCreatePortfolio(false);
          setEditingPortfolio(null);
          loadPortfolios();
          if (portfolio.id) {
            setSelectedPortfolioId(portfolio.id);
          }
        }}
        editingPortfolio={editingPortfolio}
      />

      <AddEditEntryModal
        isOpen={showAddEntry}
        onClose={() => {
          setShowAddEntry(false);
          setEditingEntry(null);
        }}
        onSuccess={() => {
          setShowAddEntry(false);
          setEditingEntry(null);
          // Reload entries to show the newly created/updated item
          if (selectedPortfolioId) {
            loadEntries(selectedPortfolioId);
          }
        }}
        portfolioId={selectedPortfolioId!}
        editingEntry={editingEntry}
      />

      <ConfirmDialog
        isOpen={showDeleteConfirm}
        onClose={() => {
          setShowDeleteConfirm(false);
          setPortfolioToDelete(null);
        }}
        onConfirm={handleDeletePortfolioConfirm}
        title="Delete Portfolio"
        message="Are you sure you want to delete this portfolio? All entries will be removed."
        confirmText="Delete"
        cancelText="Cancel"
        type="danger"
      />

      <SellEntryModal
        isOpen={sellingEntry !== null}
        onClose={() => setSellingEntry(null)}
        onSuccess={() => {
          setSellingEntry(null);
          if (selectedPortfolioId) loadEntries(selectedPortfolioId);
          refreshCapital();
          setReconciliationRev((r) => r + 1);
        }}
        entry={sellingEntry}
        baseCurrency={displayCurrency}
      />

      <PayInWithdrawModal
        type={capitalModalType ?? "pay-in"}
        isOpen={capitalModalType !== null}
        onClose={() => setCapitalModalType(null)}
        onSubmit={async (amount, currency, date, notes) => {
          if (capitalModalType === "pay-in") {
            await payIn(amount, currency, date, notes);
          } else {
            await withdraw(amount, currency, date, notes);
          }
          if (isFlowsReady) {
            void refreshCapitalImport();
          }
        }}
        availableCapital={capitalSummary?.availableCapital}
        baseCurrency={displayCurrency}
      />

      <CapitalImportInbox
        isOpen={showImportInbox}
        onClose={() => setShowImportInbox(false)}
        baseCurrency={displayCurrency}
        onBaseCurrencyChange={handleCurrencyChange}
        status={capitalImport.status}
        error={capitalImport.error}
        errorCode={capitalImport.errorCode}
        groups={capitalImport.groups}
        onRefresh={capitalImport.refresh}
        onImportOne={capitalImport.importOne}
        onImportAllWithoutSuggestions={capitalImport.importAllWithoutSuggestions}
        onLinkOne={capitalImport.linkOne}
        onUnlinkOne={capitalImport.unlinkOne}
        onIgnoreOne={capitalImport.ignoreOne}
        onUnignoreOne={capitalImport.unignoreOne}
        onApplyChanged={capitalImport.applyChanged}
        onApplyChangedKeepManual={capitalImport.applyChangedKeepManual}
        onApplyAllChanged={capitalImport.applyAllChanged}
        onApplyGone={capitalImport.applyGone}
        onApplyAllGone={capitalImport.applyAllGone}
        onKeepConflict={capitalImport.keepConflict}
        formatDate={formatDate}
      />
    </div>
  );
};
