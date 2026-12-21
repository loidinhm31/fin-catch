import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  GitMerge,
  Link2,
  RefreshCw,
  Trash2,
  Unlink,
} from "lucide-react";
import type {
  CapitalImportHookErrorCode,
  CapitalImportStatus,
} from "../../hooks/useCapitalImport";
import type {
  CapitalTransaction,
  CurrencyCode,
  InvestmentFlow,
} from "../../shared";
import {
  flowDirectionToCapitalType,
  type ReconcileResult,
} from "../../utils/capital-import-reconcile";
import { isSupportedCurrency } from "../../utils/currency";
import {
  Badge,
  Button,
  ConfirmDialog,
  CurrencySelect,
  LoadingSpinner,
  Modal,
} from "../atoms";

export interface CapitalImportInboxProps {
  isOpen: boolean;
  onClose: () => void;
  baseCurrency: CurrencyCode;
  onBaseCurrencyChange?: (currency: CurrencyCode) => void;
  status: CapitalImportStatus;
  error: string | null;
  errorCode: CapitalImportHookErrorCode | null;
  groups: ReconcileResult;
  onRefresh: () => Promise<void> | void;
  onImportOne: (flow: InvestmentFlow) => Promise<void> | void;
  onImportAllWithoutSuggestions: () => Promise<void> | void;
  onLinkOne: (
    flow: InvestmentFlow,
    manualRowId: string,
  ) => Promise<void> | void;
  onUnlinkOne: (rowId: string) => Promise<void> | void;
  onIgnoreOne: (flow: InvestmentFlow) => Promise<void> | void;
  onUnignoreOne: (decisionId: string) => Promise<void> | void;
  onApplyChanged: (
    flow: InvestmentFlow,
    rowId: string,
  ) => Promise<void> | void;
  onApplyChangedKeepManual: (
    flow: InvestmentFlow,
    rowId: string,
  ) => Promise<void> | void;
  onApplyAllChanged: () => Promise<void> | void;
  onApplyGone: (
    rowId: string,
    mode?: "delete" | "unlink",
  ) => Promise<void> | void;
  onApplyAllGone: () => Promise<void> | void;
  onKeepConflict: (
    sourceRef: string,
    keepRowId: string,
  ) => Promise<void> | void;
  formatDate: (timestamp: number) => string;
}

type ConfirmAction =
  | { kind: "remove-gone"; rowId: string; label: string }
  | { kind: "remove-all-gone"; count: number }
  | {
      kind: "keep-conflict";
      sourceRef: string;
      keepRowId: string;
      removeCount: number;
    };

function formatAmount(amount: number, currency: string): string {
  return `${amount.toLocaleString(undefined, {
    maximumFractionDigits: 2,
  })} ${currency}`;
}

function directionLabel(direction: InvestmentFlow["direction"]): string {
  return direction === "in" ? "Pay-in" : "Withdraw";
}

function rowTypeLabel(type: CapitalTransaction["type"]): string {
  switch (type) {
    case "pay-in":
      return "Pay-in";
    case "withdraw":
      return "Withdraw";
    case "buy-deduction":
      return "Buy";
    case "sell-credit":
      return "Sell";
  }
}

export const CapitalImportInbox: React.FC<CapitalImportInboxProps> = ({
  isOpen,
  onClose,
  baseCurrency,
  onBaseCurrencyChange,
  status,
  error,
  errorCode,
  groups,
  onRefresh,
  onImportOne,
  onImportAllWithoutSuggestions,
  onLinkOne,
  onUnlinkOne,
  onIgnoreOne,
  onUnignoreOne,
  onApplyChanged,
  onApplyChangedKeepManual,
  onApplyAllChanged,
  onApplyGone,
  onApplyAllGone,
  onKeepConflict,
  formatDate,
}) => {
  const [openLinkFlowId, setOpenLinkFlowId] = useState<string | null>(null);
  const [expandedFallbackFlowId, setExpandedFallbackFlowId] = useState<
    string | null
  >(null);
  const [showIgnored, setShowIgnored] = useState(false);
  const [selectedConflictRowIds, setSelectedConflictRowIds] = useState<
    Record<string, string>
  >({});
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(
    null,
  );
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const isBusy = busyKey !== null;

  const runAction = async (
    key: string,
    fn: () => Promise<void> | void,
  ): Promise<void> => {
    setBusyKey(key);
    try {
      await fn();
    } finally {
      setBusyKey(null);
    }
  };

  const bulkImportableCount = useMemo(
    () =>
      groups.new.filter(
        (item) =>
          item.suggestions.length === 0 &&
          isSupportedCurrency(item.flow.currency),
      ).length,
    [groups.new],
  );

  const supportedChangedCount = useMemo(
    () =>
      groups.changed.filter((item) => isSupportedCurrency(item.flow.currency))
        .length,
    [groups.changed],
  );

  const hasActiveItems =
    groups.new.length > 0 ||
    groups.changed.length > 0 ||
    groups.gone.length > 0 ||
    groups.conflicts.length > 0;

  const isFatalFlowError =
    status === "error" ||
    errorCode === "FLOWS_UNAUTHENTICATED" ||
    errorCode === "FLOWS_FORBIDDEN" ||
    errorCode === "FLOWS_GRANT_REQUIRED" ||
    errorCode === "FLOWS_GRANT_REVOKED" ||
    errorCode === "FLOWS_GRANT_EXPIRED" ||
    errorCode === "FLOWS_UNAVAILABLE";

  const handleClose = () => {
    setOpenLinkFlowId(null);
    setExpandedFallbackFlowId(null);
    setConfirmAction(null);
    onClose();
  };

  const handleToggleLinkMenu = (legTxId: string) => {
    setExpandedFallbackFlowId(null);
    setOpenLinkFlowId((prev) => (prev === legTxId ? null : legTxId));
  };

  const handleConfirm = async () => {
    if (!confirmAction) return;
    if (confirmAction.kind === "remove-gone") {
      await runAction(`gone-delete:${confirmAction.rowId}`, () =>
        onApplyGone(confirmAction.rowId, "delete"),
      );
    } else if (confirmAction.kind === "remove-all-gone") {
      await runAction("gone-delete-all", () => onApplyAllGone());
    } else if (confirmAction.kind === "keep-conflict") {
      await runAction(`conflict:${confirmAction.sourceRef}`, () =>
        onKeepConflict(confirmAction.sourceRef, confirmAction.keepRowId),
      );
    }
  };

  const confirmDialogCopy = useMemo(() => {
    if (!confirmAction) {
      return { title: "", message: "", confirmText: "Confirm" };
    }
    if (confirmAction.kind === "remove-gone") {
      return {
        title: "Remove capital transaction?",
        message: `This will remove ${confirmAction.label} from your fin-catch capital ledger. Use Unlink instead if you want to keep it as a manual row.`,
        confirmText: "Remove",
      };
    }
    if (confirmAction.kind === "remove-all-gone") {
      return {
        title: "Remove all gone transactions?",
        message: `This will remove ${confirmAction.count} transaction(s) that are no longer present in Money Insight.`,
        confirmText: "Remove all",
      };
    }
    return {
      title: "Resolve conflict?",
      message: `Keep the selected row and remove ${confirmAction.removeCount} duplicate row(s) linked to this Money Insight flow.`,
      confirmText: "Keep selected",
    };
  }, [confirmAction]);

  const renderFlowErrorState = () => {
    if (errorCode === "FLOWS_UNAUTHENTICATED") {
      return (
        <div
          className="rounded-xl p-5 border text-center space-y-3"
          style={{
            background: "rgba(250, 204, 21, 0.08)",
            borderColor: "rgba(250, 204, 21, 0.3)",
          }}
        >
          <AlertTriangle
            className="w-8 h-8 mx-auto"
            style={{ color: "var(--color-amber-400)" }}
          />
          <p
            className="text-sm font-semibold"
            style={{ color: "var(--color-text-primary)" }}
          >
            Sign in required
          </p>
          <p
            className="text-xs"
            style={{ color: "var(--color-text-secondary)" }}
          >
            Please log in to your account to load investment flows from Money
            Insight.
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => runAction("refresh", onRefresh)}
            disabled={isBusy}
          >
            <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
            Retry
          </Button>
        </div>
      );
    }

    if (
      errorCode === "FLOWS_GRANT_REQUIRED" ||
      errorCode === "FLOWS_GRANT_REVOKED" ||
      errorCode === "FLOWS_GRANT_EXPIRED"
    ) {
      const heading =
        errorCode === "FLOWS_GRANT_REVOKED"
          ? "Cross-app access revoked"
          : errorCode === "FLOWS_GRANT_EXPIRED"
            ? "Cross-app access expired"
            : "Cross-app access not approved";
      const fallbackMessage =
        errorCode === "FLOWS_GRANT_REVOKED"
          ? "Cross-app access was revoked — contact an admin to re-enable Money Insight → fin-catch."
          : errorCode === "FLOWS_GRANT_EXPIRED"
            ? "Cross-app access has expired — contact an admin to renew Money Insight → fin-catch."
            : "Cross-app access not approved — contact an admin to enable Money Insight → fin-catch.";
      return (
        <div
          className="rounded-xl p-5 border text-center space-y-3"
          style={{
            background: "rgba(239, 68, 68, 0.08)",
            borderColor: "rgba(239, 68, 68, 0.3)",
          }}
        >
          <AlertTriangle
            className="w-8 h-8 mx-auto"
            style={{ color: "var(--color-red-500)" }}
          />
          <p
            className="text-sm font-semibold"
            style={{ color: "var(--color-text-primary)" }}
          >
            {heading}
          </p>
          <p
            className="text-xs"
            style={{ color: "var(--color-text-secondary)" }}
          >
            {error || fallbackMessage}
          </p>
        </div>
      );
    }

    if (errorCode === "FLOWS_FORBIDDEN") {
      return (
        <div
          className="rounded-xl p-5 border text-center space-y-3"
          style={{
            background: "rgba(239, 68, 68, 0.08)",
            borderColor: "rgba(239, 68, 68, 0.3)",
          }}
        >
          <AlertTriangle
            className="w-8 h-8 mx-auto"
            style={{ color: "var(--color-red-500)" }}
          />
          <p
            className="text-sm font-semibold"
            style={{ color: "var(--color-text-primary)" }}
          >
            Grant Money Insight access to this account
          </p>
          <p
            className="text-xs"
            style={{ color: "var(--color-text-secondary)" }}
          >
            Your account does not currently have permission to read Money
            Insight investment flows.
          </p>
        </div>
      );
    }

    return (
      <div
        className="rounded-xl p-5 border text-center space-y-3"
        style={{
          background: "rgba(239, 68, 68, 0.08)",
          borderColor: "rgba(239, 68, 68, 0.3)",
        }}
      >
        <AlertTriangle
          className="w-8 h-8 mx-auto"
          style={{ color: "var(--color-red-500)" }}
        />
        <p
          className="text-sm font-semibold"
          style={{ color: "var(--color-text-primary)" }}
        >
          Unable to load Money Insight flows
        </p>
        <p className="text-xs" style={{ color: "var(--color-text-secondary)" }}>
          {error || "Money Insight investment flows are currently unavailable."}
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => runAction("refresh", onRefresh)}
          disabled={isBusy}
        >
          <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
          Retry
        </Button>
      </div>
    );
  };

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={handleClose}
        title="Import from Money Insight"
        size="lg"
      >
        <div className="space-y-6">
          {/* Toolbar */}
          {status !== "loading" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <p
                  className="text-xs"
                  style={{ color: "var(--color-text-muted)" }}
                >
                  Review Investment account transfer legs before applying to
                  your capital ledger.
                </p>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => runAction("refresh", onRefresh)}
                  disabled={isBusy}
                  className="shrink-0"
                >
                  <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
                  Refresh
                </Button>
              </div>
              {onBaseCurrencyChange && (
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <label
                    htmlFor="capital-import-base-currency"
                    className="text-xs"
                    style={{ color: "var(--color-text-secondary)" }}
                  >
                    Display &amp; conversion currency:
                  </label>
                  <CurrencySelect
                    id="capital-import-base-currency"
                    value={baseCurrency}
                    onChange={onBaseCurrencyChange}
                    disabled={isBusy}
                    className="w-48"
                  />
                </div>
              )}
            </div>
          )}

          {/* Loading state */}
          {status === "loading" && (
            <div className="flex flex-col items-center justify-center py-10 gap-3">
              <LoadingSpinner />
              <p
                className="text-sm"
                style={{ color: "var(--color-text-secondary)" }}
              >
                Loading Money Insight investment flows...
              </p>
            </div>
          )}

          {/* Fatal flow-loading error state */}
          {status !== "loading" && isFatalFlowError && renderFlowErrorState()}

          {/* Idle state */}
          {status === "idle" && !isFatalFlowError && (
            <div className="text-center py-8 space-y-3">
              <p
                className="text-sm"
                style={{ color: "var(--color-text-secondary)" }}
              >
                Load investment flows from Money Insight to review updates.
              </p>
              <Button
                variant="primary"
                size="sm"
                onClick={() => runAction("refresh", onRefresh)}
                disabled={isBusy}
              >
                Load flows
              </Button>
            </div>
          )}

          {/* Ready state */}
          {status === "ready" && !isFatalFlowError && (
            <>
              {/* Non-fatal mutation error banner */}
              {error && (
                <div
                  className="rounded-lg px-3 py-2 text-xs border flex items-center gap-2"
                  style={{
                    background: "rgba(239, 68, 68, 0.1)",
                    borderColor: "rgba(239, 68, 68, 0.35)",
                    color: "var(--color-red-500)",
                  }}
                >
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {/* Empty state */}
              {!hasActiveItems && (
                <div className="text-center py-6 space-y-2">
                  <CheckCircle2
                    className="w-8 h-8 mx-auto"
                    style={{ color: "var(--color-green-500)" }}
                  />
                  <p
                    className="text-sm font-semibold"
                    style={{ color: "var(--color-text-primary)" }}
                  >
                    Everything is up to date
                  </p>
                  <p
                    className="text-xs"
                    style={{ color: "var(--color-text-muted)" }}
                  >
                    No new, changed, gone, or conflicting Money Insight flows.
                  </p>
                </div>
              )}

              {/* New group */}
              {groups.new.length > 0 && (
                <section className="space-y-3" aria-label="New flows">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <h3
                      className="text-sm font-bold flex items-center gap-2"
                      style={{ color: "var(--color-text-primary)" }}
                    >
                      New ({groups.new.length})
                    </h3>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={isBusy || bulkImportableCount === 0}
                      onClick={() =>
                        runAction(
                          "import-all-no-suggestions",
                          onImportAllWithoutSuggestions,
                        )
                      }
                    >
                      Import all without suggestions ({bulkImportableCount})
                    </Button>
                  </div>

                  <div className="space-y-2">
                    {groups.new.map(({ flow, suggestions }) => {
                      const supported = isSupportedCurrency(flow.currency);
                      const needsFxNote =
                        supported && flow.currency !== baseCurrency;
                      const isLinkOpen = openLinkFlowId === flow.legTxId;
                      const isFallbackOpen =
                        expandedFallbackFlowId === flow.legTxId;
                      const suggestionIds = new Set(
                        suggestions.map((s) => s.id),
                      );
                      const expectedType = flowDirectionToCapitalType(
                        flow.direction,
                      );
                      const fallbackRows = groups.fallbackManualByType[
                        expectedType
                      ].filter(
                        (row) =>
                          !suggestionIds.has(row.id) &&
                          !row.sourceRef &&
                          (!row.source || row.source === "manual"),
                      );

                      return (
                        <div
                          key={flow.legTxId}
                          className="rounded-xl p-3 border space-y-2.5"
                          style={{
                            background: "var(--glass-bg-input)",
                            borderColor: "var(--glass-border-medium)",
                          }}
                        >
                          <div className="flex items-start justify-between gap-3 flex-wrap">
                            <div className="space-y-1">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <Badge
                                  variant={
                                    flow.direction === "in"
                                      ? "success"
                                      : "destructive"
                                  }
                                >
                                  {directionLabel(flow.direction)}
                                </Badge>
                                <span
                                  className="text-sm font-semibold"
                                  style={{ color: "var(--color-text-primary)" }}
                                >
                                  {formatAmount(flow.amount, flow.currency)}
                                </span>
                                {needsFxNote && (
                                  <Badge variant="default">
                                    converted at today&apos;s rate
                                  </Badge>
                                )}
                                {!supported && (
                                  <Badge variant="warning">
                                    Unsupported currency: {flow.currency}
                                  </Badge>
                                )}
                              </div>
                              <div
                                className="text-xs flex items-center gap-2 flex-wrap"
                                style={{ color: "var(--color-text-secondary)" }}
                              >
                                <span>{flow.date}</span>
                                <span>·</span>
                                <span>{flow.accountName}</span>
                              </div>
                              {!supported && (
                                <p
                                  className="text-xs"
                                  style={{ color: "var(--color-amber-400)" }}
                                >
                                  Import disabled because {flow.currency} is not
                                  a supported currency for conversion.
                                </p>
                              )}
                            </div>

                            <div className="flex items-center gap-1.5 flex-wrap">
                              <Button
                                variant="primary"
                                size="sm"
                                disabled={!supported || isBusy}
                                onClick={() =>
                                  runAction(`import:${flow.legTxId}`, () =>
                                    onImportOne(flow),
                                  )
                                }
                              >
                                Import
                              </Button>
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={isBusy}
                                onClick={() =>
                                  handleToggleLinkMenu(flow.legTxId)
                                }
                              >
                                <Link2 className="w-3.5 h-3.5 mr-1" />
                                Link
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={isBusy}
                                onClick={() =>
                                  runAction(`ignore:${flow.legTxId}`, () =>
                                    onIgnoreOne(flow),
                                  )
                                }
                              >
                                Ignore
                              </Button>
                            </div>
                          </div>

                          {/* Link picker menu */}
                          {isLinkOpen && (
                            <div
                              className="rounded-lg p-3 border space-y-2"
                              style={{
                                background: "rgba(0, 0, 0, 0.25)",
                                borderColor: "var(--glass-border-medium)",
                              }}
                            >
                              {suggestions.length > 0 && (
                                <div className="space-y-1.5">
                                  <p
                                    className="text-[11px] font-semibold uppercase tracking-wide"
                                    style={{
                                      color: "var(--color-cyan-400)",
                                    }}
                                  >
                                    Suggested matches (±0.5% / ±3d)
                                  </p>
                                  {suggestions.map((row) => (
                                    <div
                                      key={row.id}
                                      className="flex items-center justify-between gap-2 text-xs p-2 rounded border"
                                      style={{
                                        borderColor:
                                          "var(--glass-border-medium)",
                                      }}
                                    >
                                      <div>
                                        <span className="font-medium">
                                          {formatAmount(
                                            row.amount,
                                            row.currency,
                                          )}
                                        </span>{" "}
                                        · {formatDate(row.date)}
                                        {row.notes ? ` · ${row.notes}` : ""}
                                      </div>
                                      <Button
                                        variant="secondary"
                                        size="sm"
                                        disabled={isBusy}
                                        onClick={() =>
                                          runAction(
                                            `link:${flow.legTxId}:${row.id}`,
                                            async () => {
                                              await onLinkOne(flow, row.id);
                                              setOpenLinkFlowId(null);
                                            },
                                          )
                                        }
                                      >
                                        Link row
                                      </Button>
                                    </div>
                                  ))}
                                </div>
                              )}

                              <div>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() =>
                                    setExpandedFallbackFlowId((prev) =>
                                      prev === flow.legTxId
                                        ? null
                                        : flow.legTxId,
                                    )
                                  }
                                >
                                  Choose another unlinked manual row
                                </Button>

                                {isFallbackOpen && (
                                  <div className="mt-2 space-y-1.5">
                                    {fallbackRows.length === 0 ? (
                                      <p
                                        className="text-xs px-2"
                                        style={{
                                          color: "var(--color-text-muted)",
                                        }}
                                      >
                                        No other unlinked manual{" "}
                                        {rowTypeLabel(expectedType)} rows
                                        available.
                                      </p>
                                    ) : (
                                      fallbackRows.map((row) => (
                                        <div
                                          key={row.id}
                                          className="flex items-center justify-between gap-2 text-xs p-2 rounded border"
                                          style={{
                                            borderColor:
                                              "var(--glass-border-medium)",
                                          }}
                                        >
                                          <div>
                                            <span className="font-medium">
                                              {formatAmount(
                                                row.amount,
                                                row.currency,
                                              )}
                                            </span>{" "}
                                            · {formatDate(row.date)}
                                            {row.notes ? ` · ${row.notes}` : ""}
                                          </div>
                                          <Button
                                            variant="outline"
                                            size="sm"
                                            disabled={isBusy}
                                            onClick={() =>
                                              runAction(
                                                `link:${flow.legTxId}:${row.id}`,
                                                async () => {
                                                  await onLinkOne(flow, row.id);
                                                  setOpenLinkFlowId(null);
                                                  setExpandedFallbackFlowId(
                                                    null,
                                                  );
                                                },
                                              )
                                            }
                                          >
                                            Select
                                          </Button>
                                        </div>
                                      ))
                                    )}
                                  </div>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Changed group */}
              {groups.changed.length > 0 && (
                <section className="space-y-3" aria-label="Changed flows">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <h3
                      className="text-sm font-bold"
                      style={{ color: "var(--color-text-primary)" }}
                    >
                      Changed ({groups.changed.length})
                    </h3>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={isBusy || supportedChangedCount === 0}
                      onClick={() =>
                        runAction("apply-all-changed", onApplyAllChanged)
                      }
                    >
                      Apply all
                    </Button>
                  </div>

                  <div className="space-y-2">
                    {groups.changed.map(({ flow, row, isLinkedManual }) => {
                      const supported = isSupportedCurrency(flow.currency);
                      return (
                        <div
                          key={row.id}
                          className="rounded-xl p-3 border space-y-2.5"
                          style={{
                            background: "var(--glass-bg-input)",
                            borderColor: "var(--glass-border-medium)",
                          }}
                        >
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <Badge variant="warning">Changed</Badge>
                            {isLinkedManual && (
                              <Badge variant="secondary">
                                Linked manual row
                              </Badge>
                            )}
                            {!supported && (
                              <Badge variant="warning">
                                Unsupported currency: {flow.currency}
                              </Badge>
                            )}
                            <span
                              className="text-xs"
                              style={{ color: "var(--color-text-secondary)" }}
                            >
                              {flow.accountName}
                            </span>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                            <div
                              className="p-2 rounded border"
                              style={{
                                borderColor: "var(--glass-border-medium)",
                              }}
                            >
                              <div
                                className="font-semibold mb-1"
                                style={{ color: "var(--color-text-muted)" }}
                              >
                                Current (fin-catch)
                              </div>
                              <div>
                                {rowTypeLabel(row.type)} ·{" "}
                                {formatAmount(row.amount, row.currency)}
                              </div>
                              <div
                                style={{ color: "var(--color-text-secondary)" }}
                              >
                                {formatDate(row.date)}
                              </div>
                            </div>
                            <div
                              className="p-2 rounded border"
                              style={{
                                borderColor: "rgba(6, 182, 212, 0.35)",
                              }}
                            >
                              <div
                                className="font-semibold mb-1"
                                style={{ color: "var(--color-cyan-400)" }}
                              >
                                Latest (Money Insight)
                              </div>
                              <div>
                                {directionLabel(flow.direction)} ·{" "}
                                {formatAmount(flow.amount, flow.currency)}
                              </div>
                              <div
                                style={{ color: "var(--color-text-secondary)" }}
                              >
                                {flow.date}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 flex-wrap justify-end">
                            {isLinkedManual && (
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={isBusy}
                                onClick={() =>
                                  runAction(`keep-manual:${row.id}`, () =>
                                    onApplyChangedKeepManual(flow, row.id),
                                  )
                                }
                              >
                                Keep manual &amp; update fingerprint
                              </Button>
                            )}
                            <Button
                              variant="primary"
                              size="sm"
                              disabled={!supported || isBusy}
                              onClick={() =>
                                runAction(`overwrite:${row.id}`, () =>
                                  onApplyChanged(flow, row.id),
                                )
                              }
                            >
                              Overwrite with MI
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Gone group */}
              {groups.gone.length > 0 && (
                <section className="space-y-3" aria-label="Gone flows">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <h3
                      className="text-sm font-bold"
                      style={{ color: "var(--color-text-primary)" }}
                    >
                      Gone ({groups.gone.length})
                    </h3>
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={isBusy}
                      onClick={() =>
                        setConfirmAction({
                          kind: "remove-all-gone",
                          count: groups.gone.length,
                        })
                      }
                    >
                      <Trash2 className="w-3.5 h-3.5 mr-1" />
                      Remove all
                    </Button>
                  </div>

                  <div className="space-y-2">
                    {groups.gone.map(({ row, isLinkedManual }) => {
                      const label = `${rowTypeLabel(row.type)} ${formatAmount(row.amount, row.currency)} (${formatDate(row.date)})`;
                      return (
                        <div
                          key={row.id}
                          className="rounded-xl p-3 border flex items-start justify-between gap-3 flex-wrap"
                          style={{
                            background: "var(--glass-bg-input)",
                            borderColor: "var(--glass-border-medium)",
                          }}
                        >
                          <div className="space-y-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <Badge variant="destructive">Missing in MI</Badge>
                              {isLinkedManual && (
                                <Badge variant="secondary">
                                  Linked manual row
                                </Badge>
                              )}
                              <span className="text-sm font-semibold">
                                {rowTypeLabel(row.type)} ·{" "}
                                {formatAmount(row.amount, row.currency)}
                              </span>
                            </div>
                            <div
                              className="text-xs"
                              style={{ color: "var(--color-text-secondary)" }}
                            >
                              {formatDate(row.date)}
                              {row.notes ? ` · ${row.notes}` : ""}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5">
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={isBusy}
                              onClick={() =>
                                runAction(`unlink:${row.id}`, () =>
                                  onUnlinkOne(row.id),
                                )
                              }
                            >
                              <Unlink className="w-3.5 h-3.5 mr-1" />
                              Unlink
                            </Button>
                            <Button
                              variant="destructive"
                              size="sm"
                              disabled={isBusy}
                              onClick={() =>
                                setConfirmAction({
                                  kind: "remove-gone",
                                  rowId: row.id,
                                  label,
                                })
                              }
                            >
                              Remove
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Conflicts group */}
              {groups.conflicts.length > 0 && (
                <section className="space-y-3" aria-label="Conflicts">
                  <h3
                    className="text-sm font-bold flex items-center gap-1.5"
                    style={{ color: "var(--color-text-primary)" }}
                  >
                    <GitMerge className="w-4 h-4" />
                    Conflicts ({groups.conflicts.length})
                  </h3>

                  <div className="space-y-2">
                    {groups.conflicts.map(({ flow, rows, suggestedKeepId }) => {
                      const cachedId = selectedConflictRowIds[flow.legTxId];
                      const selectedId =
                        cachedId && rows.some((row) => row.id === cachedId)
                          ? cachedId
                          : suggestedKeepId;
                      return (
                        <div
                          key={flow.legTxId}
                          className="rounded-xl p-3 border space-y-2.5"
                          style={{
                            background: "var(--glass-bg-input)",
                            borderColor: "rgba(250, 204, 21, 0.35)",
                          }}
                        >
                          <div className="text-xs flex items-center gap-2 flex-wrap">
                            <Badge variant="warning">Conflict</Badge>
                            <span className="font-semibold">
                              {directionLabel(flow.direction)}{" "}
                              {formatAmount(flow.amount, flow.currency)}
                            </span>
                            <span
                              style={{ color: "var(--color-text-secondary)" }}
                            >
                              {flow.date} · {flow.accountName}
                            </span>
                          </div>

                          <div className="space-y-1.5">
                            {rows.map((row) => (
                              <label
                                key={row.id}
                                className="flex items-center justify-between gap-2 text-xs p-2 rounded border cursor-pointer"
                                style={{
                                  borderColor:
                                    selectedId === row.id
                                      ? "var(--color-cyan-500)"
                                      : "var(--glass-border-medium)",
                                }}
                              >
                                <div className="flex items-center gap-2">
                                  <input
                                    type="radio"
                                    name={`conflict-${flow.legTxId}`}
                                    value={row.id}
                                    checked={selectedId === row.id}
                                    onChange={() =>
                                      setSelectedConflictRowIds((prev) => ({
                                        ...prev,
                                        [flow.legTxId]: row.id,
                                      }))
                                    }
                                  />
                                  <span>
                                    {rowTypeLabel(row.type)} ·{" "}
                                    {formatAmount(row.amount, row.currency)} ·{" "}
                                    {formatDate(row.date)}
                                  </span>
                                </div>
                                {row.id === suggestedKeepId && (
                                  <Badge variant="primary">Suggested</Badge>
                                )}
                              </label>
                            ))}
                          </div>

                          <div className="flex justify-end">
                            <Button
                              variant="primary"
                              size="sm"
                              disabled={isBusy}
                              onClick={() =>
                                setConfirmAction({
                                  kind: "keep-conflict",
                                  sourceRef: flow.legTxId,
                                  keepRowId: selectedId,
                                  removeCount: rows.length - 1,
                                })
                              }
                            >
                              Keep selected
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Ignored section toggle */}
              {groups.ignored.length > 0 && (
                <section className="space-y-2 pt-2 border-t border-white/10">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setShowIgnored((prev) => !prev)}
                  >
                    {showIgnored ? (
                      <EyeOff className="w-3.5 h-3.5 mr-1.5" />
                    ) : (
                      <Eye className="w-3.5 h-3.5 mr-1.5" />
                    )}
                    {showIgnored ? "Hide ignored" : "Show ignored"} (
                    {groups.ignored.length})
                  </Button>

                  {showIgnored && (
                    <div className="space-y-2">
                      {groups.ignored.map(({ flow, decision }) => (
                        <div
                          key={decision.id}
                          className="rounded-xl p-3 border flex items-center justify-between gap-2 flex-wrap"
                          style={{
                            background: "var(--glass-bg-input)",
                            borderColor: "var(--glass-border-medium)",
                          }}
                        >
                          <div className="text-xs space-y-0.5">
                            <div className="font-semibold">
                              {directionLabel(flow.direction)} ·{" "}
                              {formatAmount(flow.amount, flow.currency)}
                            </div>
                            <div
                              style={{ color: "var(--color-text-secondary)" }}
                            >
                              {flow.date} · {flow.accountName} · Ignored{" "}
                              {formatDate(decision.decidedAt)}
                            </div>
                          </div>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={isBusy}
                            onClick={() =>
                              runAction(`unignore:${decision.id}`, () =>
                                onUnignoreOne(decision.id),
                              )
                            }
                          >
                            Un-ignore
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}
            </>
          )}
        </div>
      </Modal>

      <ConfirmDialog
        isOpen={confirmAction !== null}
        onClose={() => setConfirmAction(null)}
        onConfirm={() => {
          void handleConfirm();
        }}
        title={confirmDialogCopy.title}
        message={confirmDialogCopy.message}
        confirmText={confirmDialogCopy.confirmText}
        cancelText="Cancel"
        type="danger"
      />
    </>
  );
};
