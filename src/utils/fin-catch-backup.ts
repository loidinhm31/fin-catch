import type {
  BondCouponPayment,
  CapitalTransaction,
  Portfolio,
  PortfolioEntry,
  SellTransaction,
} from "../shared";
import { getDb } from "../adapters/web/database";
import { withSyncTracking } from "../adapters/web/indexedDbHelpers";
import { dispatchSyncDataChanged } from "./syncEvents";

export const FIN_CATCH_BACKUP_FORMAT = "fin-catch-capital-backup" as const;
export const FIN_CATCH_BACKUP_VERSION = 1 as const;

type SyncMetadataKeys =
  | "syncVersion"
  | "syncedAt"
  | "deleted"
  | "deletedAt"
  | "serverVersion";

export type BackupPortfolio = Omit<Portfolio, SyncMetadataKeys>;
export type BackupPortfolioEntry = Omit<PortfolioEntry, SyncMetadataKeys>;
export type BackupSellTransaction = Omit<SellTransaction, SyncMetadataKeys>;
export type BackupCouponPayment = Omit<BondCouponPayment, SyncMetadataKeys>;
export type BackupCapitalTransaction = Omit<
  CapitalTransaction,
  SyncMetadataKeys
> & {
  source?: string;
  sourceRef?: string;
  sourceFingerprint?: string;
  [key: string]: unknown;
};

export interface FinCatchBackupV1 {
  format: typeof FIN_CATCH_BACKUP_FORMAT;
  version: typeof FIN_CATCH_BACKUP_VERSION;
  exportedAt: string;
  portfolios: BackupPortfolio[];
  portfolioEntries: BackupPortfolioEntry[];
  sellTransactions: BackupSellTransaction[];
  couponPayments: BackupCouponPayment[];
  capitalTransactions: BackupCapitalTransaction[];
}

export interface FinCatchBackupSummaryCounts {
  portfolios: number;
  portfolioEntries: number;
  sellTransactions: number;
  couponPayments: number;
  capitalTransactions: number;
}

export interface FinCatchBackupIdMaps {
  portfolios: Map<string, string>;
  portfolioEntries: Map<string, string>;
  sellTransactions: Map<string, string>;
  couponPayments: Map<string, string>;
  capitalTransactions: Map<string, string>;
}

export interface RemappedFinCatchData {
  portfolios: Portfolio[];
  portfolioEntries: PortfolioEntry[];
  sellTransactions: SellTransaction[];
  couponPayments: BondCouponPayment[];
  capitalTransactions: CapitalTransaction[];
  idMaps: FinCatchBackupIdMaps;
  warningCount: number;
  warnings: string[];
}

export interface FinCatchBackupGuardStatus {
  hasExistingData: boolean;
  portfoliosCount: number;
  capitalTransactionsCount: number;
}

export interface ImportFinCatchBackupResult {
  counts: FinCatchBackupSummaryCounts;
  warningCount: number;
  warnings: string[];
}

type SyncFields = {
  syncVersion?: unknown;
  syncedAt?: unknown;
  deleted?: unknown;
  deletedAt?: unknown;
  serverVersion?: unknown;
};

/**
 * Strip sync/soft-delete metadata from a stored row while preserving all other fields via spread.
 */
export function stripFinCatchSyncFields<T extends object>(
  row: T,
): Omit<T, SyncMetadataKeys> {
  const copy = { ...(row as T & SyncFields) };
  delete copy.syncVersion;
  delete copy.syncedAt;
  delete copy.deleted;
  delete copy.deletedAt;
  delete copy.serverVersion;
  return copy as Omit<T, SyncMetadataKeys>;
}

/**
 * Build a FinCatchBackupV1 payload from stored Dexie rows (excluding soft-deleted rows).
 */
export function buildFinCatchBackup(params: {
  portfolios: Portfolio[];
  portfolioEntries: PortfolioEntry[];
  sellTransactions: SellTransaction[];
  couponPayments: BondCouponPayment[];
  capitalTransactions: CapitalTransaction[];
  exportedAt?: string;
}): FinCatchBackupV1 {
  return {
    format: FIN_CATCH_BACKUP_FORMAT,
    version: FIN_CATCH_BACKUP_VERSION,
    exportedAt: params.exportedAt ?? new Date().toISOString(),
    portfolios: params.portfolios
      .filter((row) => !row.deleted)
      .map((row) => stripFinCatchSyncFields(row)),
    portfolioEntries: params.portfolioEntries
      .filter((row) => !row.deleted)
      .map((row) => stripFinCatchSyncFields(row)),
    sellTransactions: params.sellTransactions
      .filter((row) => !row.deleted)
      .map((row) => stripFinCatchSyncFields(row)),
    couponPayments: params.couponPayments
      .filter((row) => !row.deleted)
      .map((row) => stripFinCatchSyncFields(row)),
    capitalTransactions: params.capitalTransactions
      .filter((row) => !row.deleted)
      .map((row) => stripFinCatchSyncFields(row)),
  };
}

const VALID_PORTFOLIO_ASSET_TYPES = new Set<string>([
  "stock",
  "gold",
  "bond",
  "cash",
  "crypto",
  "savings",
]);

const VALID_CAPITAL_TRANSACTION_TYPES = new Set<string>([
  "pay-in",
  "withdraw",
  "buy-deduction",
  "sell-credit",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertString(
  value: unknown,
  tableName: string,
  index: number,
  field: string,
): void {
  if (typeof value !== "string") {
    throw new Error(
      `Invalid backup: "${tableName}[${index}].${field}" must be a string.`,
    );
  }
}

function assertNonEmptyString(
  value: unknown,
  tableName: string,
  index: number,
  field: string,
): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(
      `Invalid backup: "${tableName}[${index}].${field}" must be a non-empty string.`,
    );
  }
}

function assertFiniteNumber(
  value: unknown,
  tableName: string,
  index: number,
  field: string,
): void {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(
      `Invalid backup: "${tableName}[${index}].${field}" must be a finite number.`,
    );
  }
}

function assertInteger(
  value: unknown,
  tableName: string,
  index: number,
  field: string,
): void {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error(
      `Invalid backup: "${tableName}[${index}].${field}" must be an integer.`,
    );
  }
}

function assertBackupRows<T extends { id: string }>(
  value: unknown,
  tableName: string,
  validateRow: (row: Record<string, unknown>, index: number) => void,
): T[] {
  if (!Array.isArray(value)) {
    throw new Error(`Invalid backup: "${tableName}" must be an array.`);
  }

  const seenIds = new Set<string>();

  return value.map((item, index) => {
    if (!isPlainObject(item)) {
      throw new Error(
        `Invalid backup: "${tableName}[${index}]" must be an object.`,
      );
    }
    if (typeof item.id !== "string" || item.id.trim().length === 0) {
      throw new Error(
        `Invalid backup: "${tableName}[${index}].id" must be a non-empty string.`,
      );
    }
    if (seenIds.has(item.id)) {
      throw new Error(
        `Invalid backup: duplicate id "${item.id}" in "${tableName}[${index}]".`,
      );
    }
    seenIds.add(item.id);
    validateRow(item, index);
    return stripFinCatchSyncFields(item) as unknown as T;
  });
}

/**
 * Parse and validate a fin-catch JSON backup string.
 */
export function parseFinCatchBackup(json: string): FinCatchBackupV1 {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error("Invalid backup file: content is not valid JSON.");
  }

  if (!isPlainObject(parsed)) {
    throw new Error("Invalid backup file: expected a JSON object.");
  }

  if (parsed.format !== FIN_CATCH_BACKUP_FORMAT) {
    throw new Error(
      `Unsupported backup format: expected "${FIN_CATCH_BACKUP_FORMAT}".`,
    );
  }

  if (parsed.version !== FIN_CATCH_BACKUP_VERSION) {
    throw new Error(
      `Unsupported backup version: ${String(parsed.version)}. Expected version ${FIN_CATCH_BACKUP_VERSION}.`,
    );
  }

  if (typeof parsed.exportedAt !== "string" || parsed.exportedAt.length === 0) {
    throw new Error('Invalid backup: "exportedAt" must be a string.');
  }

  const portfolios = assertBackupRows<BackupPortfolio>(
    parsed.portfolios,
    "portfolios",
    (row, index) => {
      assertNonEmptyString(row.name, "portfolios", index, "name");
      assertInteger(row.createdAt, "portfolios", index, "createdAt");
    },
  );

  const portfolioEntries = assertBackupRows<BackupPortfolioEntry>(
    parsed.portfolioEntries,
    "portfolioEntries",
    (row, index) => {
      assertString(row.portfolioId, "portfolioEntries", index, "portfolioId");
      if (
        typeof row.assetType !== "string" ||
        !VALID_PORTFOLIO_ASSET_TYPES.has(row.assetType)
      ) {
        throw new Error(
          `Invalid backup: "portfolioEntries[${index}].assetType" must be a valid asset type.`,
        );
      }
      assertString(row.symbol, "portfolioEntries", index, "symbol");
      assertFiniteNumber(row.quantity, "portfolioEntries", index, "quantity");
      assertFiniteNumber(
        row.purchasePrice,
        "portfolioEntries",
        index,
        "purchasePrice",
      );
      assertInteger(
        row.purchaseDate,
        "portfolioEntries",
        index,
        "purchaseDate",
      );
      assertInteger(row.createdAt, "portfolioEntries", index, "createdAt");
    },
  );

  const sellTransactions = assertBackupRows<BackupSellTransaction>(
    parsed.sellTransactions,
    "sellTransactions",
    (row, index) => {
      assertString(row.portfolioId, "sellTransactions", index, "portfolioId");
      assertString(row.entryId, "sellTransactions", index, "entryId");
      assertFiniteNumber(
        row.sellPrice,
        "sellTransactions",
        index,
        "sellPrice",
      );
      assertFiniteNumber(row.quantity, "sellTransactions", index, "quantity");
      assertInteger(row.sellDate, "sellTransactions", index, "sellDate");
      assertFiniteNumber(row.fees, "sellTransactions", index, "fees");
      assertNonEmptyString(row.currency, "sellTransactions", index, "currency");
      assertFiniteNumber(
        row.realizedGainLoss,
        "sellTransactions",
        index,
        "realizedGainLoss",
      );
      assertFiniteNumber(
        row.costBasisPerUnit,
        "sellTransactions",
        index,
        "costBasisPerUnit",
      );
      assertInteger(row.createdAt, "sellTransactions", index, "createdAt");
    },
  );

  const couponPayments = assertBackupRows<BackupCouponPayment>(
    parsed.couponPayments,
    "couponPayments",
    (row, index) => {
      assertString(row.entryId, "couponPayments", index, "entryId");
      assertInteger(row.paymentDate, "couponPayments", index, "paymentDate");
      assertFiniteNumber(row.amount, "couponPayments", index, "amount");
      assertNonEmptyString(row.currency, "couponPayments", index, "currency");
      assertInteger(row.createdAt, "couponPayments", index, "createdAt");
    },
  );

  const capitalTransactions = assertBackupRows<BackupCapitalTransaction>(
    parsed.capitalTransactions,
    "capitalTransactions",
    (row, index) => {
      if (
        typeof row.type !== "string" ||
        !VALID_CAPITAL_TRANSACTION_TYPES.has(row.type)
      ) {
        throw new Error(
          `Invalid backup: "capitalTransactions[${index}].type" must be a valid capital transaction type.`,
        );
      }
      assertFiniteNumber(row.amount, "capitalTransactions", index, "amount");
      assertNonEmptyString(
        row.currency,
        "capitalTransactions",
        index,
        "currency",
      );
      assertFiniteNumber(
        row.baseCurrencyAmount,
        "capitalTransactions",
        index,
        "baseCurrencyAmount",
      );
      assertInteger(row.date, "capitalTransactions", index, "date");
      assertInteger(row.createdAt, "capitalTransactions", index, "createdAt");
    },
  );

  return {
    format: FIN_CATCH_BACKUP_FORMAT,
    version: FIN_CATCH_BACKUP_VERSION,
    exportedAt: parsed.exportedAt,
    portfolios,
    portfolioEntries,
    sellTransactions,
    couponPayments,
    capitalTransactions,
  };
}

function assignNewId(
  oldId: string,
  map: Map<string, string>,
  newId: () => string,
): string {
  const existing = map.get(oldId);
  if (existing) return existing;
  const generated = newId();
  map.set(oldId, generated);
  return generated;
}

/**
 * Purely remap all fin-catch backup IDs and foreign keys in dependency order:
 * portfolios -> portfolioEntries -> sellTransactions / couponPayments -> capitalTransactions.
 * Sync fields are reset via withSyncTracking(row) while preserving spread fields (incl. source*).
 */
export function remapFinCatchBackup(
  backup: FinCatchBackupV1,
  newId: () => string = () => crypto.randomUUID(),
): RemappedFinCatchData {
  const idMaps: FinCatchBackupIdMaps = {
    portfolios: new Map(),
    portfolioEntries: new Map(),
    sellTransactions: new Map(),
    couponPayments: new Map(),
    capitalTransactions: new Map(),
  };
  const warnings: string[] = [];

  const portfolios: Portfolio[] = backup.portfolios.map((row) =>
    withSyncTracking({
      ...stripFinCatchSyncFields(row),
      id: assignNewId(row.id, idMaps.portfolios, newId),
    } as Portfolio),
  );

  const portfolioEntries: PortfolioEntry[] = backup.portfolioEntries.map(
    (row) => {
      const remappedPortfolioId = idMaps.portfolios.get(row.portfolioId);
      if (!remappedPortfolioId) {
        throw new Error(
          `Cannot remap portfolioEntry "${row.id}": unknown portfolioId "${row.portfolioId}".`,
        );
      }
      return withSyncTracking({
        ...stripFinCatchSyncFields(row),
        id: assignNewId(row.id, idMaps.portfolioEntries, newId),
        portfolioId: remappedPortfolioId,
      } as PortfolioEntry);
    },
  );

  const sellTransactions: SellTransaction[] = backup.sellTransactions.map(
    (row) => {
      const remappedPortfolioId = idMaps.portfolios.get(row.portfolioId);
      if (!remappedPortfolioId) {
        throw new Error(
          `Cannot remap sellTransaction "${row.id}": unknown portfolioId "${row.portfolioId}".`,
        );
      }
      const remappedEntryId = idMaps.portfolioEntries.get(row.entryId);
      if (!remappedEntryId) {
        throw new Error(
          `Cannot remap sellTransaction "${row.id}": unknown entryId "${row.entryId}".`,
        );
      }
      return withSyncTracking({
        ...stripFinCatchSyncFields(row),
        id: assignNewId(row.id, idMaps.sellTransactions, newId),
        portfolioId: remappedPortfolioId,
        entryId: remappedEntryId,
      } as SellTransaction);
    },
  );

  const couponPayments: BondCouponPayment[] = backup.couponPayments.map(
    (row) => {
      const remappedEntryId = idMaps.portfolioEntries.get(row.entryId);
      if (!remappedEntryId) {
        throw new Error(
          `Cannot remap couponPayment "${row.id}": unknown entryId "${row.entryId}".`,
        );
      }
      return withSyncTracking({
        ...stripFinCatchSyncFields(row),
        id: assignNewId(row.id, idMaps.couponPayments, newId),
        entryId: remappedEntryId,
      } as BondCouponPayment);
    },
  );

  const capitalTransactions: CapitalTransaction[] =
    backup.capitalTransactions.map((row) => {
      const cleanRow = stripFinCatchSyncFields(row);
      let remappedReferenceId: string | undefined;

      if (
        typeof cleanRow.referenceId === "string" &&
        cleanRow.referenceId.length > 0
      ) {
        const mappedEntryId = idMaps.portfolioEntries.get(cleanRow.referenceId);
        const mappedSellTxId = idMaps.sellTransactions.get(
          cleanRow.referenceId,
        );
        if (mappedEntryId) {
          remappedReferenceId = mappedEntryId;
        } else if (mappedSellTxId) {
          remappedReferenceId = mappedSellTxId;
        } else {
          remappedReferenceId = undefined;
          warnings.push(
            `Capital transaction "${row.id}" referenced unknown target "${cleanRow.referenceId}"; referenceId cleared.`,
          );
        }
      }

      return withSyncTracking({
        ...cleanRow,
        id: assignNewId(row.id, idMaps.capitalTransactions, newId),
        referenceId: remappedReferenceId,
      } as CapitalTransaction);
    });

  return {
    portfolios,
    portfolioEntries,
    sellTransactions,
    couponPayments,
    capitalTransactions,
    idMaps,
    warningCount: warnings.length,
    warnings,
  };
}

/**
 * Return per-table record counts for previewing a fin-catch backup.
 */
export function getFinCatchBackupSummary(
  backup: FinCatchBackupV1,
): FinCatchBackupSummaryCounts {
  return {
    portfolios: backup.portfolios.length,
    portfolioEntries: backup.portfolioEntries.length,
    sellTransactions: backup.sellTransactions.length,
    couponPayments: backup.couponPayments.length,
    capitalTransactions: backup.capitalTransactions.length,
  };
}

/**
 * Format export filename as fin-catch-capital-backup-YYMMDD.json.
 */
export function formatFinCatchBackupFilename(
  date: Date = new Date(),
): string {
  const yy = String(date.getFullYear()).slice(-2);
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `fin-catch-capital-backup-${yy}${mm}${dd}.json`;
}

/**
 * Check whether local fin-catch DB already contains portfolios or capital transactions.
 */
export async function getFinCatchBackupGuardStatus(): Promise<FinCatchBackupGuardStatus> {
  const db = getDb();
  const [portfoliosCount, capitalTransactionsCount] = await Promise.all([
    db.portfolios.count(),
    db.capitalTransactions.count(),
  ]);
  return {
    hasExistingData: portfoliosCount > 0 || capitalTransactionsCount > 0,
    portfoliosCount,
    capitalTransactionsCount,
  };
}

/**
 * Export all non-deleted fin-catch portfolio & capital rows with sync fields stripped.
 */
export async function exportFinCatchBackup(): Promise<FinCatchBackupV1> {
  const db = getDb();
  const [
    portfolios,
    portfolioEntries,
    sellTransactions,
    couponPayments,
    capitalTransactions,
  ] = await db.transaction(
    "r",
    [
      db.portfolios,
      db.portfolioEntries,
      db.sellTransactions,
      db.couponPayments,
      db.capitalTransactions,
    ],
    async () =>
      Promise.all([
        db.portfolios.toArray(),
        db.portfolioEntries.toArray(),
        db.sellTransactions.toArray(),
        db.couponPayments.toArray(),
        db.capitalTransactions.toArray(),
      ]),
  );

  return buildFinCatchBackup({
    portfolios,
    portfolioEntries,
    sellTransactions,
    couponPayments,
    capitalTransactions,
  });
}

async function resolveFinCatchBackupInput(
  input: File | string | FinCatchBackupV1,
): Promise<FinCatchBackupV1> {
  if (typeof input === "string") {
    return parseFinCatchBackup(input);
  }
  if (typeof File !== "undefined" && input instanceof File) {
    const text = await input.text();
    return parseFinCatchBackup(text);
  }
  return parseFinCatchBackup(JSON.stringify(input));
}

/**
 * Import a fin-catch JSON backup into an empty local database.
 * Refuses when portfolios or capitalTransactions exist, remaps all IDs/FKs,
 * and writes all 5 tables in one Dexie "rw" transaction.
 */
export async function importFinCatchBackup(
  input: File | string | FinCatchBackupV1,
): Promise<ImportFinCatchBackupResult> {
  const parsed = await resolveFinCatchBackupInput(input);
  const remapped = remapFinCatchBackup(parsed);
  const db = getDb();

  await db.transaction(
    "rw",
    [
      db.portfolios,
      db.portfolioEntries,
      db.sellTransactions,
      db.couponPayments,
      db.capitalTransactions,
    ],
    async () => {
      const [portfoliosCount, capitalTransactionsCount] = await Promise.all([
        db.portfolios.count(),
        db.capitalTransactions.count(),
      ]);

      if (portfoliosCount > 0 || capitalTransactionsCount > 0) {
        throw new Error(
          `Import refused: local database already contains ${portfoliosCount} portfolio(s) and ${capitalTransactionsCount} capital transaction(s). Import is only allowed into an empty database.`,
        );
      }

      if (remapped.portfolios.length > 0) {
        await db.portfolios.bulkAdd(remapped.portfolios);
      }
      if (remapped.portfolioEntries.length > 0) {
        await db.portfolioEntries.bulkAdd(remapped.portfolioEntries);
      }
      if (remapped.sellTransactions.length > 0) {
        await db.sellTransactions.bulkAdd(remapped.sellTransactions);
      }
      if (remapped.couponPayments.length > 0) {
        await db.couponPayments.bulkAdd(remapped.couponPayments);
      }
      if (remapped.capitalTransactions.length > 0) {
        await db.capitalTransactions.bulkAdd(remapped.capitalTransactions);
      }
    },
  );

  const counts = getFinCatchBackupSummary(parsed);
  const totalImported =
    counts.portfolios +
    counts.portfolioEntries +
    counts.sellTransactions +
    counts.couponPayments +
    counts.capitalTransactions;

  dispatchSyncDataChanged({
    pulled: totalImported,
    pushed: 0,
    conflicts: 0,
  });

  return {
    counts,
    warningCount: remapped.warningCount,
    warnings: remapped.warnings,
  };
}
