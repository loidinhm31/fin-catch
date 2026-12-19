import React, { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import type { CurrencyCode } from "../../shared";
import type { CapitalReconciliationSummary } from "../../utils/capital-reconciliation-summary";
import { Badge } from "../atoms";

export interface CapitalReconciliationPanelProps {
  summary: CapitalReconciliationSummary;
  formatCurrency: (value: number, currency?: CurrencyCode) => string;
  defaultOpen?: boolean;
  returnsLoadError?: string | null;
}

function formatNative(amount: number, currency: string): string {
  const sign = amount > 0 ? "+" : "";
  return `${sign}${amount.toLocaleString(undefined, {
    maximumFractionDigits: 2,
  })} ${currency}`;
}

function formatSignedBase(
  amount: number,
  baseCurrency: CurrencyCode,
  formatCurrency: (value: number, currency?: CurrencyCode) => string,
): string {
  const formatted = formatCurrency(Math.abs(amount), baseCurrency);
  if (amount > 0) return `+${formatted}`;
  if (amount < 0) return `-${formatted}`;
  return formatted;
}

export const CapitalReconciliationPanel: React.FC<
  CapitalReconciliationPanelProps
> = ({ summary, formatCurrency, defaultOpen = false, returnsLoadError = null }) => {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const { baseCurrency } = summary;

  const hasVariance = Math.abs(summary.linkedVarianceBase) > 1e-6;
  const hasManualOnly =
    Math.abs(summary.fcManualOnlyNetBase) > 1e-6 ||
    summary.byCurrency.some((b) => Math.abs(b.fcManualOnlyNet) > 1e-6);
  const hasUnconvertedWarnings =
    summary.unsupportedCurrencies.length > 0 ||
    summary.missingRateCurrencies.length > 0;

  return (
    <div>
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        className="w-full flex items-center justify-between text-left py-1"
        aria-expanded={isOpen}
      >
        <span
          className="text-sm font-semibold flex items-center gap-2"
          style={{ color: "var(--color-text-primary)" }}
        >
          Reconciliation &amp; Gain/Loss
          {summary.isMatchedBase ? (
            <Badge variant="success" className="text-[11px] px-1.5 py-0">
              ✓ Matched
            </Badge>
          ) : (
            <Badge variant="warning" className="text-[11px] px-1.5 py-0">
              Check variance
            </Badge>
          )}
        </span>
        {isOpen ? (
          <ChevronUp
            className="w-4 h-4"
            style={{ color: "var(--color-text-secondary)" }}
          />
        ) : (
          <ChevronDown
            className="w-4 h-4"
            style={{ color: "var(--color-text-secondary)" }}
          />
        )}
      </button>

      {isOpen && (
        <div className="mt-3 space-y-4 text-xs">
          {/* Local realized returns load error warning */}
          {returnsLoadError && (
            <div
              className="rounded-lg p-2.5 border flex items-start gap-2"
              style={{
                background: "rgba(239, 68, 68, 0.08)",
                borderColor: "rgba(239, 68, 68, 0.35)",
                color: "var(--color-red-500)",
              }}
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <p>
                Failed to load local realized returns ({returnsLoadError}).
                Gain/loss comparison below may be incomplete.
              </p>
            </div>
          )}

          {/* Unsupported / Missing FX warnings */}
          {hasUnconvertedWarnings && (
            <div
              className="rounded-lg p-2.5 border flex items-start gap-2"
              style={{
                background: "rgba(250, 204, 21, 0.08)",
                borderColor: "rgba(250, 204, 21, 0.35)",
                color: "var(--color-amber-400)",
              }}
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                {summary.unsupportedCurrencies.length > 0 && (
                  <p>
                    Unsupported currency for conversion:{" "}
                    {summary.unsupportedCurrencies.join(", ")}. Excluded from{" "}
                    {baseCurrency} totals.
                  </p>
                )}
                {summary.missingRateCurrencies.length > 0 && (
                  <p>
                    FX rate unavailable for:{" "}
                    {summary.missingRateCurrencies.join(", ")}. Showing native
                    amounts only.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Transfer & Linked-Variance Check */}
          <div
            className="rounded-xl p-3 border space-y-2"
            style={{
              background: "var(--glass-bg-input)",
              borderColor: "var(--glass-border-medium)",
            }}
          >
            <div className="flex items-center justify-between">
              <h4
                className="font-semibold text-xs uppercase tracking-wide"
                style={{ color: "var(--color-text-secondary)" }}
              >
                Transfer &amp; Linked-Variance Check ({baseCurrency})
              </h4>
              {summary.isMatchedBase ? (
                <span
                  className="inline-flex items-center gap-1 font-semibold"
                  style={{ color: "var(--color-green-500)" }}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />✓
                </span>
              ) : (
                <span
                  className="inline-flex items-center gap-1 font-semibold"
                  style={{ color: "var(--color-amber-400)" }}
                >
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Mismatch
                </span>
              )}
            </div>

            <div className="space-y-1">
              <div className="flex justify-between gap-2">
                <span style={{ color: "var(--color-text-secondary)" }}>
                  MI Investment transfer net
                </span>
                <span className="font-medium">
                  {formatCurrency(summary.miTransferNetBase, baseCurrency)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span style={{ color: "var(--color-text-secondary)" }}>
                  FC imported / linked net
                </span>
                <span className="font-medium">
                  {formatCurrency(
                    summary.fcImportedLinkedNetBase,
                    baseCurrency,
                  )}
                </span>
              </div>
              {(hasVariance || summary.hasCrossCurrencyLink) && (
                <div className="flex justify-between gap-2">
                  <span style={{ color: "var(--color-cyan-400)" }}>
                    Linked Variance
                    {summary.hasCrossCurrencyLink ? " (incl. cross-currency)" : ""}
                  </span>
                  <span
                    className="font-medium"
                    style={{ color: "var(--color-cyan-400)" }}
                  >
                    {formatSignedBase(
                      summary.linkedVarianceBase,
                      baseCurrency,
                      formatCurrency,
                    )}
                  </span>
                </div>
              )}
              {summary.hasFxDrift && (
                <div className="flex justify-between gap-2">
                  <span style={{ color: "var(--color-amber-400)" }}>
                    FX-rate drift (stored vs current rate)
                  </span>
                  <span
                    className="font-medium"
                    style={{ color: "var(--color-amber-400)" }}
                  >
                    {formatSignedBase(
                      summary.fxDriftBase,
                      baseCurrency,
                      formatCurrency,
                    )}
                  </span>
                </div>
              )}
              {hasManualOnly && (
                <div
                  className="flex justify-between gap-2 pt-1.5 border-t"
                  style={{ borderColor: "var(--glass-border-medium)" }}
                >
                  <span style={{ color: "var(--color-text-muted)" }}>
                    FC manual-only net (separate)
                  </span>
                  <span style={{ color: "var(--color-text-secondary)" }}>
                    {formatCurrency(summary.fcManualOnlyNetBase, baseCurrency)}
                  </span>
                </div>
              )}
            </div>

            {/* Per-currency native breakdown */}
            {summary.byCurrency.some(
              (b) =>
                Math.abs(b.miTransferNet) > 1e-6 ||
                Math.abs(b.fcImportedLinkedNet) > 1e-6 ||
                Math.abs(b.fcManualOnlyNet) > 1e-6,
            ) && (
              <div
                className="pt-2 mt-2 border-t space-y-1.5"
                style={{ borderColor: "var(--glass-border-medium)" }}
              >
                <p
                  className="text-[11px] font-semibold"
                  style={{ color: "var(--color-text-muted)" }}
                >
                  Per-currency native sums
                </p>
                {summary.byCurrency
                  .filter(
                    (b) =>
                      Math.abs(b.miTransferNet) > 1e-6 ||
                      Math.abs(b.fcImportedLinkedNet) > 1e-6 ||
                      Math.abs(b.fcManualOnlyNet) > 1e-6,
                  )
                  .map((b) => (
                    <div
                      key={b.currency}
                      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-[11px]"
                    >
                      <span className="font-semibold flex items-center gap-1">
                        {b.currency}
                        {b.isMatched && (
                          <span style={{ color: "var(--color-green-500)" }}>
                            ✓
                          </span>
                        )}
                        {!b.isSupported && (
                          <Badge
                            variant="warning"
                            className="text-[10px] px-1 py-0"
                          >
                            Unsupported
                          </Badge>
                        )}
                        {b.hasCrossCurrencyLink && (
                          <Badge
                            variant="default"
                            className="text-[10px] px-1 py-0"
                          >
                            Cross-FX link
                          </Badge>
                        )}
                      </span>
                      <span style={{ color: "var(--color-text-secondary)" }}>
                        MI {formatNative(b.miTransferNet, b.currency)} · FC{" "}
                        {formatNative(b.fcImportedLinkedNet, b.currency)}
                        {Math.abs(b.linkedVariance) > 1e-6
                          ? ` · Var ${formatNative(b.linkedVariance, b.currency)}`
                          : ""}
                        {Math.abs(b.fcManualOnlyNet) > 1e-6
                          ? ` · Manual ${formatNative(b.fcManualOnlyNet, b.currency)}`
                          : ""}
                      </span>
                    </div>
                  ))}
              </div>
            )}
          </div>

          {/* Initial Balance (strictly separate line) */}
          <div
            className="rounded-xl p-3 border space-y-1.5"
            style={{
              background: "var(--glass-bg-input)",
              borderColor: "var(--glass-border-medium)",
            }}
          >
            <div className="flex justify-between gap-2">
              <span
                className="font-semibold"
                style={{ color: "var(--color-text-secondary)" }}
              >
                MI Investment Initial Balance
              </span>
              <span className="font-semibold">
                {formatCurrency(summary.initialBalanceTotalBase, baseCurrency)}
              </span>
            </div>
            {summary.byCurrency
              .filter((b) => Math.abs(b.initialBalance) > 1e-6)
              .map((b) => (
                <div
                  key={b.currency}
                  className="flex justify-between gap-2 text-[11px]"
                  style={{ color: "var(--color-text-muted)" }}
                >
                  <span>{b.currency}</span>
                  <span>{formatNative(b.initialBalance, b.currency)}</span>
                </div>
              ))}
          </div>

          {/* Gain/Loss Comparison */}
          <div
            className="rounded-xl p-3 border space-y-1.5"
            style={{
              background: "var(--glass-bg-input)",
              borderColor: "var(--glass-border-medium)",
            }}
          >
            <h4
              className="font-semibold text-xs uppercase tracking-wide mb-1"
              style={{ color: "var(--color-text-secondary)" }}
            >
              Gain / Loss Comparison ({baseCurrency})
            </h4>
            <div className="flex justify-between gap-2">
              <span style={{ color: "var(--color-text-secondary)" }}>
                FC realized sell P&amp;L
              </span>
              <span className="font-medium">
                {formatCurrency(summary.fcRealizedGainLossBase, baseCurrency)}
              </span>
            </div>
            {summary.hasNonZeroCoupons && (
              <div className="flex justify-between gap-2">
                <span style={{ color: "var(--color-text-secondary)" }}>
                  Coupon Payments
                </span>
                <span className="font-medium">
                  {formatCurrency(summary.fcCouponPaymentsBase, baseCurrency)}
                </span>
              </div>
            )}
            <div className="flex justify-between gap-2">
              <span style={{ color: "var(--color-text-secondary)" }}>
                MI non-transfer net (incl. balance adjustments)
              </span>
              <span className="font-medium">
                {formatCurrency(summary.miNonTransferNetBase, baseCurrency)}
              </span>
            </div>
            <div
              className="pt-2 mt-1 border-t space-y-1"
              style={{ borderColor: "var(--glass-border-medium)" }}
            >
              <p
                className="font-semibold"
                style={{
                  color:
                    Math.abs(summary.gainGapBase) <= 0.01
                      ? "var(--color-green-500)"
                      : "var(--color-text-primary)",
                }}
              >
                Gain/loss not yet recorded in Money Insight:{" "}
                {formatSignedBase(
                  summary.gainGapBase,
                  baseCurrency,
                  formatCurrency,
                )}
              </p>
              <p
                className="text-[11px]"
                style={{ color: "var(--color-text-muted)" }}
              >
                Hint: record as income/expense on your Investment account in
                Money Insight
              </p>
              {returnsLoadError && (
                <p
                  className="text-[11px]"
                  style={{ color: "var(--color-red-500)" }}
                >
                  Realized P&amp;L and coupons could not be loaded from local
                  storage.
                </p>
              )}
              {summary.hasUnconvertedReturns && (
                <p
                  className="text-[11px]"
                  style={{ color: "var(--color-amber-400)" }}
                >
                  Some returns could not be converted to {baseCurrency} and are
                  excluded above.
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
