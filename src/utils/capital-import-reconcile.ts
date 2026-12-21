import type {
  CapitalImportDecision,
  CapitalTransaction,
  InvestmentFlow,
} from "../shared";
import { miFlowRowId } from "./uuid-v5";

export const DEFAULT_AMOUNT_TOLERANCE = 0.005; // ±0.5%
export const DEFAULT_DAY_WINDOW = 3; // ±3 days
const SECONDS_PER_DAY = 86_400;
const FLOW_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface ReconcileOptions {
  /** Reference unix timestamp in seconds (passed explicitly to keep reconcile pure). */
  now: number;
  /** Relative amount tolerance for suggestions (default 0.005 = ±0.5%). */
  amountTolerance?: number;
  /** Maximum day distance for suggestions (default 3 days). */
  dayWindow?: number;
}

export interface ReconcileNewItem {
  flow: InvestmentFlow;
  suggestions: CapitalTransaction[];
}

export interface ReconcileChangedItem {
  flow: InvestmentFlow;
  row: CapitalTransaction;
  isLinkedManual: boolean;
}

export interface ReconcileGoneItem {
  row: CapitalTransaction;
  isLinkedManual: boolean;
}

export interface ReconcileConflictItem {
  flow: InvestmentFlow;
  rows: CapitalTransaction[];
  suggestedKeepId: string;
}

export interface ReconcileLinkedOkItem {
  flow: InvestmentFlow;
  row: CapitalTransaction;
  isLinkedManual: boolean;
  /** row.amount - flow.amount when currencies match; null for cross-currency links. */
  linkedVariance: number | null;
}

export interface ReconcileIgnoredItem {
  flow: InvestmentFlow;
  decision: CapitalImportDecision;
}

export interface FallbackManualByType {
  "pay-in": CapitalTransaction[];
  withdraw: CapitalTransaction[];
}

export interface ReconcileResult {
  new: ReconcileNewItem[];
  changed: ReconcileChangedItem[];
  gone: ReconcileGoneItem[];
  conflicts: ReconcileConflictItem[];
  linkedOk: ReconcileLinkedOkItem[];
  ignored: ReconcileIgnoredItem[];
  fallbackManualByType: FallbackManualByType;
}

/**
 * Map Money Insight flow direction to fin-catch CapitalTransaction type.
 */
export function flowDirectionToCapitalType(
  direction: InvestmentFlow["direction"],
): "pay-in" | "withdraw" {
  return direction === "in" ? "pay-in" : "withdraw";
}

/**
 * Validate that a date string matches yyyy-MM-dd and represents a real calendar date.
 */
export function isValidFlowDate(dateStr: string): boolean {
  const match = FLOW_DATE_RE.exec(dateStr);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcMs = Date.UTC(year, month - 1, day, 5);
  const check = new Date(utcMs);
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

/**
 * Convert yyyy-MM-dd to unix seconds at 12:00 Asia/Saigon (UTC+7, no DST).
 * 12:00 UTC+7 === 05:00 UTC.
 */
export function flowDateToUnixSeconds(dateStr: string): number {
  if (!FLOW_DATE_RE.test(dateStr)) {
    throw new Error(`Invalid flow date format (expected yyyy-MM-dd): ${dateStr}`);
  }
  if (!isValidFlowDate(dateStr)) {
    throw new Error(`Invalid calendar date: ${dateStr}`);
  }
  const [year, month, day] = dateStr.split("-").map(Number);
  return Date.UTC(year, month - 1, day, 5) / 1000;
}

function isUnlinkedManualRow(row: CapitalTransaction): boolean {
  const isManualSource = !row.source || row.source === "manual";
  const isCapitalFlowType = row.type === "pay-in" || row.type === "withdraw";
  return isManualSource && !row.sourceRef && isCapitalFlowType;
}

function compareByCreatedAtThenId(
  a: CapitalTransaction,
  b: CapitalTransaction,
): number {
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  return a.id.localeCompare(b.id);
}

function compareByDateCloseness(
  a: CapitalTransaction,
  b: CapitalTransaction,
  referenceSec: number,
): number {
  const diffA = Math.abs(a.date - referenceSec);
  const diffB = Math.abs(b.date - referenceSec);
  if (diffA !== diffB) return diffA - diffB;
  if (a.date !== b.date) return b.date - a.date;
  return a.id.localeCompare(b.id);
}

function normalizedDistance(
  row: CapitalTransaction,
  flow: InvestmentFlow,
  flowDateSec: number,
  amountTolerance: number,
  dayWindow: number,
): number {
  const amountRatio =
    flow.amount === 0
      ? row.amount === 0
        ? 0
        : Infinity
      : Math.abs(row.amount - flow.amount) / flow.amount;
  const dateDays = Math.abs(row.date - flowDateSec) / SECONDS_PER_DAY;
  const amountScore =
    amountTolerance > 0 ? amountRatio / amountTolerance : amountRatio === 0 ? 0 : Infinity;
  const dateScore =
    dayWindow > 0 ? dateDays / dayWindow : dateDays === 0 ? 0 : Infinity;
  return amountScore + dateScore;
}

/**
 * Pure reconcile over Money Insight investment flows, local fin-catch capital rows,
 * and local ignore decisions. Performs no I/O and never calls Date.now().
 */
export async function reconcile(
  flows: InvestmentFlow[],
  capitalRows: CapitalTransaction[],
  decisions: CapitalImportDecision[],
  opts: ReconcileOptions,
): Promise<ReconcileResult> {
  const amountTolerance = opts.amountTolerance ?? DEFAULT_AMOUNT_TOLERANCE;
  const dayWindow = opts.dayWindow ?? DEFAULT_DAY_WINDOW;
  const maxDateDiffSec = dayWindow * SECONDS_PER_DAY;

  const expectedIdCache = new Map<string, string>();
  const getExpectedRowId = async (sourceRef: string): Promise<string> => {
    const cached = expectedIdCache.get(sourceRef);
    if (cached) return cached;
    const id = await miFlowRowId(sourceRef);
    expectedIdCache.set(sourceRef, id);
    return id;
  };

  const liveRows = capitalRows.filter((row) => !row.deleted);
  const rowsBySourceRef = new Map<string, CapitalTransaction[]>();
  const unlinkedManualRows: CapitalTransaction[] = [];

  for (const row of liveRows) {
    if (row.sourceRef) {
      const list = rowsBySourceRef.get(row.sourceRef);
      if (list) {
        list.push(row);
      } else {
        rowsBySourceRef.set(row.sourceRef, [row]);
      }
    } else if (isUnlinkedManualRow(row)) {
      unlinkedManualRows.push(row);
    }
  }

  const decisionBySourceRef = new Map<string, CapitalImportDecision>();
  for (const decision of decisions) {
    if (decision.deleted || decision.decision !== "ignored") continue;
    const existing = decisionBySourceRef.get(decision.sourceRef);
    if (!existing || decision.decidedAt >= existing.decidedAt) {
      decisionBySourceRef.set(decision.sourceRef, decision);
    }
  }

  const result: ReconcileResult = {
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
  };

  const seenFlowRefs = new Set<string>();

  for (const flow of flows) {
    seenFlowRefs.add(flow.legTxId);
    const matchedRows = rowsBySourceRef.get(flow.legTxId) ?? [];

    if (matchedRows.length >= 2) {
      const expectedId = await getExpectedRowId(flow.legTxId);
      const linkedManualRows = matchedRows
        .filter((row) => row.id !== expectedId)
        .sort(compareByCreatedAtThenId);
      const candidates =
        linkedManualRows.length > 0
          ? linkedManualRows
          : [...matchedRows].sort(compareByCreatedAtThenId);
      result.conflicts.push({
        flow,
        rows: matchedRows,
        suggestedKeepId: candidates[0].id,
      });
      continue;
    }

    if (matchedRows.length === 1) {
      const row = matchedRows[0];
      const expectedId = await getExpectedRowId(flow.legTxId);
      const isLinkedManual = row.id !== expectedId;

      if (row.sourceFingerprint === flow.fingerprint) {
        const linkedVariance =
          row.currency === flow.currency ? row.amount - flow.amount : null;
        result.linkedOk.push({ flow, row, isLinkedManual, linkedVariance });
      } else {
        result.changed.push({ flow, row, isLinkedManual });
      }
      continue;
    }

    const activeDecision = decisionBySourceRef.get(flow.legTxId);
    if (activeDecision) {
      result.ignored.push({ flow, decision: activeDecision });
      continue;
    }

    const expectedType = flowDirectionToCapitalType(flow.direction);
    const flowDateSec = flowDateToUnixSeconds(flow.date);

    const suggestions = unlinkedManualRows
      .filter((row) => {
        if (row.type !== expectedType) return false;
        if (row.currency !== flow.currency) return false;
        if (Math.abs(row.date - flowDateSec) > maxDateDiffSec) return false;
        if (flow.amount === 0) return row.amount === 0;
        return Math.abs(row.amount - flow.amount) / flow.amount <= amountTolerance;
      })
      .sort((a, b) => {
        const distDiff =
          normalizedDistance(a, flow, flowDateSec, amountTolerance, dayWindow) -
          normalizedDistance(b, flow, flowDateSec, amountTolerance, dayWindow);
        if (distDiff !== 0) return distDiff;
        const amountDiff =
          Math.abs(a.amount - flow.amount) - Math.abs(b.amount - flow.amount);
        if (amountDiff !== 0) return amountDiff;
        const dateDiff =
          Math.abs(a.date - flowDateSec) - Math.abs(b.date - flowDateSec);
        if (dateDiff !== 0) return dateDiff;
        return a.id.localeCompare(b.id);
      });

    result.new.push({ flow, suggestions });
  }

  for (const row of liveRows) {
    if (row.source !== "money-insight") continue;
    if (row.sourceRef && seenFlowRefs.has(row.sourceRef)) continue;
    const isLinkedManual = row.sourceRef
      ? row.id !== (await getExpectedRowId(row.sourceRef))
      : false;
    result.gone.push({ row, isLinkedManual });
  }

  result.fallbackManualByType["pay-in"] = unlinkedManualRows
    .filter((row) => row.type === "pay-in")
    .sort((a, b) => compareByDateCloseness(a, b, opts.now));

  result.fallbackManualByType.withdraw = unlinkedManualRows
    .filter((row) => row.type === "withdraw")
    .sort((a, b) => compareByDateCloseness(a, b, opts.now));

  return result;
}
