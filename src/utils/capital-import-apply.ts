import type { ICapitalService } from "../adapters/factory/interfaces";
import type { CurrencyCode, InvestmentFlow } from "../shared";
import { convertCurrency, isSupportedCurrency } from "./currency";
import {
  flowDateToUnixSeconds,
  flowDirectionToCapitalType,
} from "./capital-import-reconcile";
import { miFlowIgnoreDecisionId, miFlowRowId } from "./uuid-v5";

export type CapitalImportErrorCode = "UNSUPPORTED_CURRENCY";

export class CapitalImportError extends Error {
  readonly code: CapitalImportErrorCode;

  constructor(code: CapitalImportErrorCode, message: string) {
    super(message);
    this.name = "CapitalImportError";
    this.code = code;
  }
}

export interface ApplyOptions {
  now?: number;
  convertCurrencyFn?: typeof convertCurrency;
}

export interface ApplyResult {
  applied: boolean;
  id?: string;
}

export interface ApplyConflictResult {
  applied: boolean;
  deletedIds: string[];
}

function assertSupportedCurrencies(
  flowCurrency: string,
  baseCurrency: string,
): asserts flowCurrency is CurrencyCode {
  if (!isSupportedCurrency(flowCurrency)) {
    throw new CapitalImportError(
      "UNSUPPORTED_CURRENCY",
      `Unsupported flow currency: ${flowCurrency}`,
    );
  }
  if (!isSupportedCurrency(baseCurrency)) {
    throw new CapitalImportError(
      "UNSUPPORTED_CURRENCY",
      `Unsupported base currency: ${baseCurrency}`,
    );
  }
}

/**
 * Import a single Money Insight investment flow as a deterministic capital transaction.
 * Idempotent: no-ops if a live row for this sourceRef already exists.
 */
export async function applyImport(
  flow: InvestmentFlow,
  baseCurrency: CurrencyCode,
  capitalService: ICapitalService,
  opts?: ApplyOptions,
): Promise<ApplyResult> {
  assertSupportedCurrencies(flow.currency, baseCurrency);

  const id = await miFlowRowId(flow.legTxId);
  const existing = await capitalService.getCapitalTransactionsBySourceRef(
    flow.legTxId,
  );
  if (existing.length > 0) {
    return { applied: false, id: existing[0].id };
  }

  const convert = opts?.convertCurrencyFn ?? convertCurrency;
  const converted = await convert(flow.amount, flow.currency, baseCurrency);
  const date = flowDateToUnixSeconds(flow.date);
  const now = opts?.now ?? Math.floor(Date.now() / 1000);

  await capitalService.upsertCapitalTransaction({
    id,
    type: flowDirectionToCapitalType(flow.direction),
    amount: flow.amount,
    currency: flow.currency,
    baseCurrencyAmount: converted,
    date,
    source: "money-insight",
    sourceRef: flow.legTxId,
    sourceFingerprint: flow.fingerprint,
    notes: `Money Insight: ${flow.accountName}`,
    createdAt: now,
    syncVersion: 0,
  });

  return { applied: true, id };
}

/**
 * Link an existing unlinked manual capital transaction to a Money Insight flow.
 * Preserves the manual row's amount, currency, date, and baseCurrencyAmount.
 */
export async function applyLink(
  flow: InvestmentFlow,
  manualRowId: string,
  capitalService: ICapitalService,
): Promise<ApplyResult> {
  const rows = await capitalService.listCapitalTransactions();
  const target = rows.find((row) => row.id === manualRowId);
  if (!target) {
    return { applied: false };
  }

  if (
    target.source === "money-insight" &&
    target.sourceRef === flow.legTxId &&
    target.sourceFingerprint === flow.fingerprint
  ) {
    return { applied: false, id: manualRowId };
  }

  if (target.sourceRef && target.sourceRef !== flow.legTxId) {
    throw new Error(
      `Capital transaction ${manualRowId} is already linked to another flow.`,
    );
  }

  const existingForFlow = rows.find(
    (row) => row.sourceRef === flow.legTxId && row.id !== manualRowId,
  );
  if (existingForFlow) {
    return { applied: false, id: existingForFlow.id };
  }

  const expectedType = flowDirectionToCapitalType(flow.direction);
  if (target.type !== expectedType) {
    throw new Error(
      `Cannot link ${target.type} row to ${flow.direction} flow (${expectedType}).`,
    );
  }

  await capitalService.linkCapitalTransaction(manualRowId, {
    sourceRef: flow.legTxId,
    sourceFingerprint: flow.fingerprint,
  });

  return { applied: true, id: manualRowId };
}

/**
 * Unlink a Money Insight flow from a local capital transaction, restoring source="manual".
 * Idempotent: no-ops if row is missing or already unlinked.
 */
export async function applyUnlink(
  rowId: string,
  capitalService: ICapitalService,
): Promise<ApplyResult> {
  const rows = await capitalService.listCapitalTransactions();
  const target = rows.find((row) => row.id === rowId);
  if (!target) {
    return { applied: false };
  }

  if (
    target.source !== "money-insight" &&
    !target.sourceRef &&
    !target.sourceFingerprint
  ) {
    return { applied: false, id: rowId };
  }

  await capitalService.unlinkCapitalTransaction(rowId);
  return { applied: true, id: rowId };
}

/**
 * Record an ignore decision for a Money Insight flow using a deterministic decision ID.
 * Idempotent: no-ops if an active ignore decision already exists for this flow.
 */
export async function applyIgnore(
  flow: InvestmentFlow,
  capitalService: ICapitalService,
): Promise<ApplyResult> {
  const decisionId = await miFlowIgnoreDecisionId(flow.legTxId);
  const decisions = await capitalService.listImportDecisions();
  const existing = decisions.find(
    (d) => d.sourceRef === flow.legTxId && d.decision === "ignored",
  );
  if (existing) {
    return { applied: false, id: existing.id };
  }

  await capitalService.ignoreImport(flow.legTxId, decisionId);
  return { applied: true, id: decisionId };
}

/**
 * Remove an ignore decision so the flow re-appears in new[].
 * Idempotent: no-ops if decision does not exist.
 */
export async function applyUnignore(
  decisionId: string,
  capitalService: ICapitalService,
): Promise<ApplyResult> {
  const decisions = await capitalService.listImportDecisions();
  if (!decisions.some((d) => d.id === decisionId)) {
    return { applied: false };
  }

  await capitalService.unignoreImport(decisionId);
  return { applied: true, id: decisionId };
}

/**
 * Overwrite a changed capital transaction with the latest Money Insight flow values.
 */
export async function applyChanged(
  flow: InvestmentFlow,
  rowId: string,
  baseCurrency: CurrencyCode,
  capitalService: ICapitalService,
  opts?: ApplyOptions,
): Promise<ApplyResult> {
  assertSupportedCurrencies(flow.currency, baseCurrency);

  const rows = await capitalService.listCapitalTransactions();
  const target = rows.find((row) => row.id === rowId);
  if (!target || target.sourceRef !== flow.legTxId) {
    return { applied: false };
  }

  if (target.sourceFingerprint === flow.fingerprint) {
    return { applied: false, id: rowId };
  }

  const convert = opts?.convertCurrencyFn ?? convertCurrency;
  const converted = await convert(flow.amount, flow.currency, baseCurrency);
  const date = flowDateToUnixSeconds(flow.date);

  await capitalService.upsertCapitalTransaction({
    ...target,
    type: flowDirectionToCapitalType(flow.direction),
    amount: flow.amount,
    currency: flow.currency,
    baseCurrencyAmount: converted,
    date,
    source: "money-insight",
    sourceRef: flow.legTxId,
    sourceFingerprint: flow.fingerprint,
  });

  return { applied: true, id: rowId };
}

/**
 * Keep manual values on a changed linked row while updating its sourceFingerprint
 * to match the latest Money Insight flow.
 */
export async function applyChangedKeepManual(
  flow: InvestmentFlow,
  rowId: string,
  capitalService: ICapitalService,
): Promise<ApplyResult> {
  const rows = await capitalService.listCapitalTransactions();
  const target = rows.find((row) => row.id === rowId);
  if (!target || target.sourceRef !== flow.legTxId) {
    return { applied: false };
  }

  if (target.sourceFingerprint === flow.fingerprint) {
    return { applied: false, id: rowId };
  }

  await capitalService.linkCapitalTransaction(rowId, {
    sourceRef: flow.legTxId,
    sourceFingerprint: flow.fingerprint,
  });

  return { applied: true, id: rowId };
}

/**
 * Resolve a gone row by deleting it (default) or unlinking it back to manual.
 */
export async function applyGone(
  rowId: string,
  capitalService: ICapitalService,
  mode: "delete" | "unlink" = "delete",
): Promise<ApplyResult> {
  if (mode === "unlink") {
    return applyUnlink(rowId, capitalService);
  }

  const rows = await capitalService.listCapitalTransactions();
  const target = rows.find((row) => row.id === rowId);
  if (!target || target.source !== "money-insight") {
    return { applied: false };
  }

  await capitalService.deleteCapitalTransaction(rowId);
  return { applied: true, id: rowId };
}

/**
 * Resolve a conflict group by keeping `keepRowId` and deleting all other live rows
 * sharing `sourceRef`.
 */
export async function applyConflictKeep(
  sourceRef: string,
  keepRowId: string,
  capitalService: ICapitalService,
): Promise<ApplyConflictResult> {
  const rows = await capitalService.getCapitalTransactionsBySourceRef(sourceRef);
  if (rows.length <= 1) {
    return { applied: false, deletedIds: [] };
  }

  if (!rows.some((row) => row.id === keepRowId)) {
    throw new Error(
      `Keep row ${keepRowId} is not in conflict group for sourceRef ${sourceRef}.`,
    );
  }

  const toDelete = rows.filter((row) => row.id !== keepRowId);
  const deletedIds: string[] = [];
  for (const row of toDelete) {
    await capitalService.deleteCapitalTransaction(row.id);
    deletedIds.push(row.id);
  }

  return { applied: true, deletedIds };
}
