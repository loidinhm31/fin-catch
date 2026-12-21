import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileJson,
  Upload,
} from "lucide-react";
import { Button, ErrorAlert } from "../atoms";
import {
  exportFinCatchBackup,
  formatFinCatchBackupFilename,
  getFinCatchBackupGuardStatus,
  getFinCatchBackupSummary,
  importFinCatchBackup,
  parseFinCatchBackup,
  type FinCatchBackupSummaryCounts,
  type FinCatchBackupV1,
} from "../../utils/fin-catch-backup";

interface PendingImportPreview {
  filename: string;
  backup: FinCatchBackupV1;
  counts: FinCatchBackupSummaryCounts;
}

export const BackupSettings: React.FC = () => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [localHasData, setLocalHasData] = useState(false);
  const [preview, setPreview] = useState<PendingImportPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);

  const refreshLocalStatus = async () => {
    try {
      const status = await getFinCatchBackupGuardStatus();
      setLocalHasData(status.hasExistingData);
    } catch {
      // DB might not be initialized yet in isolated renders
    }
  };

  useEffect(() => {
    refreshLocalStatus();
  }, []);

  const handleExport = async () => {
    setIsExporting(true);
    setError(null);
    setSuccessMessage(null);
    setWarnings([]);
    try {
      const backup = await exportFinCatchBackup();
      const json = JSON.stringify(backup, null, 2);
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = formatFinCatchBackupFilename();
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);

      const counts = getFinCatchBackupSummary(backup);
      setSuccessMessage(
        `Exported ${counts.portfolios} portfolios, ${counts.portfolioEntries} entries, ${counts.sellTransactions} sell transactions, ${counts.couponPayments} coupon payments, and ${counts.capitalTransactions} capital transactions.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to export backup");
    } finally {
      setIsExporting(false);
    }
  };

  const handleFileChange = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setError(null);
    setSuccessMessage(null);
    setWarnings([]);

    try {
      const text = await file.text();
      const parsed = parseFinCatchBackup(text);
      setPreview({
        filename: file.name,
        backup: parsed,
        counts: getFinCatchBackupSummary(parsed),
      });
      await refreshLocalStatus();
    } catch (err) {
      setPreview(null);
      setError(err instanceof Error ? err.message : "Invalid backup file");
    }
  };

  const handleConfirmImport = async () => {
    if (!preview) return;

    setIsImporting(true);
    setError(null);
    setSuccessMessage(null);
    setWarnings([]);
    try {
      const result = await importFinCatchBackup(preview.backup);
      setPreview(null);
      setWarnings(result.warnings);
      setSuccessMessage(
        `Imported ${result.counts.portfolios} portfolios, ${result.counts.portfolioEntries} entries, ${result.counts.sellTransactions} sell transactions, ${result.counts.couponPayments} coupon payments, and ${result.counts.capitalTransactions} capital transactions. Sync to push changes to server.`,
      );
      await refreshLocalStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to import backup");
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div
        className="p-3 rounded-lg border text-xs space-y-1"
        style={{
          backgroundColor: "rgba(245, 158, 11, 0.08)",
          borderColor: "rgba(245, 158, 11, 0.3)",
          color: "var(--color-text-secondary)",
        }}
      >
        <div
          className="flex items-center gap-2 font-semibold"
          style={{ color: "var(--color-text-primary)" }}
        >
          <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0" />
          <span>Capital &amp; portfolio backup scope</span>
        </div>
        <p>
          Includes portfolios, portfolio entries, sell transactions, coupon
          payments, and capital transactions.
        </p>
        <p>
          Note: exporting an already-bridged database and importing alongside a
          remapped Money Insight database leaves <code>sourceRef</code> pointing
          at old Money Insight leg IDs (initial unbridged exports are
          unaffected).
        </p>
      </div>

      <div className="flex flex-wrap gap-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleExport}
          disabled={isExporting || isImporting}
        >
          <Download className="w-4 h-4 mr-2" />
          {isExporting ? "Exporting..." : "Export capital backup"}
        </Button>

        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => fileInputRef.current?.click()}
          disabled={isExporting || isImporting}
        >
          <Upload className="w-4 h-4 mr-2" />
          Import capital backup
        </Button>

        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={handleFileChange}
        />
      </div>

      {localHasData && (
        <p className="text-xs" style={{ color: "var(--color-text-secondary)" }}>
          Local database already contains portfolios or capital transactions.
          Import is blocked unless the local database is empty.
        </p>
      )}

      {preview && (
        <div
          className="rounded-lg border p-4 space-y-3"
          style={{
            borderColor: "var(--glass-border-light)",
            backgroundColor: "var(--glass-bg-dark)",
          }}
        >
          <div
            className="flex items-center gap-2 text-sm font-medium"
            style={{ color: "var(--color-text-primary)" }}
          >
            <FileJson className="w-4 h-4 text-cyan-400" />
            <span>Preview: {preview.filename}</span>
          </div>

          <ul
            className="grid grid-cols-2 gap-1.5 text-xs"
            style={{ color: "var(--color-text-secondary)" }}
          >
            <li>Portfolios: {preview.counts.portfolios}</li>
            <li>Entries: {preview.counts.portfolioEntries}</li>
            <li>Sell transactions: {preview.counts.sellTransactions}</li>
            <li>Coupon payments: {preview.counts.couponPayments}</li>
            <li>Capital transactions: {preview.counts.capitalTransactions}</li>
          </ul>

          <p
            className="text-xs"
            style={{ color: "var(--color-text-secondary)" }}
          >
            All row IDs and foreign keys will be regenerated with new UUIDs.
          </p>

          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              onClick={handleConfirmImport}
              disabled={isImporting}
            >
              {isImporting ? "Importing..." : "Confirm import"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setPreview(null)}
              disabled={isImporting}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {error && <ErrorAlert message={error} onDismiss={() => setError(null)} />}

      {warnings.length > 0 && (
        <div
          className="p-3 rounded-lg border text-xs space-y-1"
          style={{
            backgroundColor: "rgba(245, 158, 11, 0.08)",
            borderColor: "rgba(245, 158, 11, 0.3)",
            color: "var(--color-text-secondary)",
          }}
        >
          <div
            className="font-semibold"
            style={{ color: "var(--color-text-primary)" }}
          >
            Import warnings ({warnings.length})
          </div>
          <ul className="list-disc pl-4 space-y-0.5">
            {warnings.map((warning, idx) => (
              <li key={idx}>{warning}</li>
            ))}
          </ul>
        </div>
      )}

      {successMessage && (
        <div
          className="p-3 rounded-lg border flex items-start gap-2 text-xs"
          style={{
            backgroundColor: "rgba(16, 185, 129, 0.1)",
            borderColor: "rgba(16, 185, 129, 0.3)",
            color: "var(--color-green-400)",
          }}
        >
          <CheckCircle2 className="w-4 h-4 flex-shrink-0 mt-0.5" />
          <span>{successMessage}</span>
        </div>
      )}
    </div>
  );
};
