import React from "react";
import { ArrowDownLeft, ArrowUpRight, DollarSign, Download } from "lucide-react";
import { CapitalSummary, CurrencyCode } from "../../shared";
import { Button } from "../atoms";

export interface CapitalAccountCardProps {
  summary: CapitalSummary;
  formatCurrency: (value: number, currency?: CurrencyCode) => string;
  onPayIn: () => void;
  onWithdraw: () => void;
  importCount?: number;
  onOpenImportInbox?: () => void;
  reconciliationPanel?: React.ReactNode;
  isRatesLoading?: boolean;
  loadError?: string | null;
}

export const CapitalAccountCard: React.FC<CapitalAccountCardProps> = ({
  summary,
  formatCurrency,
  onPayIn,
  onWithdraw,
  importCount = 0,
  onOpenImportInbox,
  reconciliationPanel,
  isRatesLoading = false,
  loadError = null,
}) => {
  const isPositive = summary.availableCapital >= 0;

  return (
    <div className="mb-6">
      <h2
        style={{
          fontSize: "var(--text-xl)",
          fontWeight: "var(--font-bold)",
          color: "var(--color-text-primary)",
          marginBottom: "var(--space-4)",
        }}
      >
        Capital Account
      </h2>
      <div className="glass-card p-6 bg-cyan-500/10">
        {/* Available capital header */}
        <div className="flex items-center justify-between mb-4">
          <div>
            <p
              style={{
                fontSize: "var(--text-sm)",
                color: "var(--color-text-primary)",
                opacity: 0.7,
                marginBottom: "var(--space-1)",
              }}
            >
              Available Capital ({summary.baseCurrency})
            </p>
            <h2
              style={{
                fontSize: "var(--text-4xl)",
                fontWeight: "var(--font-extrabold)",
                color: isPositive
                  ? "var(--color-green-500)"
                  : "var(--color-red-500)",
              }}
            >
              {formatCurrency(summary.availableCapital)}
            </h2>
          </div>
          <DollarSign
            className="w-12 h-12"
            style={{ color: "var(--color-cyan-400)" }}
          />
        </div>

        {/* Stats grid */}
        <div
          className="grid grid-cols-2 gap-4 pt-4 border-t mb-4"
          style={{ borderColor: "var(--color-black-10)" }}
        >
          <div>
            <p
              style={{
                fontSize: "var(--text-xs)",
                color: "var(--color-text-primary)",
                opacity: 0.7,
                marginBottom: "var(--space-1)",
              }}
            >
              Total Pay-In
            </p>
            <p
              style={{
                fontSize: "var(--text-lg)",
                fontWeight: "var(--font-bold)",
                color: "var(--color-green-500)",
              }}
            >
              {formatCurrency(summary.totalPayIn)}
            </p>
          </div>
          <div>
            <p
              style={{
                fontSize: "var(--text-xs)",
                color: "var(--color-text-primary)",
                opacity: 0.7,
                marginBottom: "var(--space-1)",
              }}
            >
              Total Withdraw
            </p>
            <p
              style={{
                fontSize: "var(--text-lg)",
                fontWeight: "var(--font-bold)",
                color: "var(--color-red-500)",
              }}
            >
              {formatCurrency(summary.totalWithdraw)}
            </p>
          </div>
          <div>
            <p
              style={{
                fontSize: "var(--text-xs)",
                color: "var(--color-text-primary)",
                opacity: 0.7,
                marginBottom: "var(--space-1)",
              }}
            >
              Total Invested
            </p>
            <p
              style={{
                fontSize: "var(--text-lg)",
                fontWeight: "var(--font-bold)",
                color: "var(--color-text-primary)",
              }}
            >
              {formatCurrency(summary.totalInvested)}
            </p>
          </div>
          <div>
            <p
              style={{
                fontSize: "var(--text-xs)",
                color: "var(--color-text-primary)",
                opacity: 0.7,
                marginBottom: "var(--space-1)",
              }}
            >
              Net Flow
            </p>
            <p
              style={{
                fontSize: "var(--text-lg)",
                fontWeight: "var(--font-bold)",
                color:
                  summary.netCapitalFlow >= 0
                    ? "var(--color-green-500)"
                    : "var(--color-red-500)",
              }}
            >
              {formatCurrency(summary.netCapitalFlow)}
            </p>
          </div>
        </div>

        {/* Load error / FX status / unconverted currency warning */}
        {loadError ? (
          <p className="text-xs mb-4" style={{ color: "var(--color-red-500)" }}>
            Unable to load capital transactions ({loadError}).
          </p>
        ) : isRatesLoading ? (
          <p
            className="text-xs mb-4"
            style={{ color: "var(--color-text-muted)" }}
          >
            Updating FX rates for {summary.baseCurrency}...
          </p>
        ) : (
          (summary.unconvertedCount ?? 0) > 0 && (
            <p
              className="text-xs mb-4"
              style={{ color: "var(--color-amber-400)" }}
            >
              {summary.unconvertedCount} transaction(s) excluded — FX rate
              unavailable for {summary.baseCurrency}.
            </p>
          )
        )}

        {/* Action buttons */}
        <div className="flex gap-3">
          <Button
            variant="primary"
            onClick={onPayIn}
            className="flex-1 flex items-center justify-center gap-2"
            style={{ background: "var(--color-green-500)" }}
          >
            <ArrowDownLeft className="w-4 h-4" />
            Pay In
          </Button>
          <Button
            variant="primary"
            onClick={onWithdraw}
            className="flex-1 flex items-center justify-center gap-2"
            style={{ background: "var(--color-red-600)" }}
          >
            <ArrowUpRight className="w-4 h-4" />
            Withdraw
          </Button>
        </div>

        {/* Money Insight import inbox trigger */}
        {onOpenImportInbox && (
          <div className="mt-3">
            <Button
              variant="outline"
              onClick={onOpenImportInbox}
              className="w-full flex items-center justify-center gap-2"
            >
              <Download className="w-4 h-4" />
              Import from Money Insight ({importCount})
            </Button>
          </div>
        )}

        {/* Collapsible reconciliation panel slot */}
        {reconciliationPanel && (
          <div
            className="mt-4 pt-4 border-t"
            style={{ borderColor: "var(--color-black-10)" }}
          >
            {reconciliationPanel}
          </div>
        )}
      </div>
    </div>
  );
};
