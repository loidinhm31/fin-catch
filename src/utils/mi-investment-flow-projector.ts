import {
  InvestmentFlowsError,
  type InitialBalanceTotal,
  type InvestmentFlow,
  type InvestmentFlowDirection,
  type InvestmentFlowsResponse,
  type NonTransferTotal,
} from "../shared/types/investment-flow";

export const PROJECTION_VERSION = 1 as const;
export const MAX_INVESTMENT_FLOWS = 20_000;
const INVESTMENT_ACCOUNT_TYPE = "Investment";
const ASCII_INVESTMENT_LOWER = INVESTMENT_ACCOUNT_TYPE.toLowerCase();

/**
 * Minimal record shape accepted by the projector.
 *
 * Compatible with `@glean-hub/sync-client-types` `LinkedRecord` as well as
 * synthetic test records where `deleted` may be omitted or `data` malformed.
 */
export interface ProjectableRecord {
  rowId: string;
  data: unknown;
  deleted?: boolean;
}

interface RecordView {
  rowId: string;
  deleted: boolean;
  data: Record<string, unknown>;
}

interface InvestmentAccount {
  id: string;
  name: string;
  currency: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getStr(data: Record<string, unknown>, key: string): string | undefined {
  const value = data[key];
  return typeof value === "string" ? value : undefined;
}

function getFiniteNumber(
  data: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = data[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function nonEmptyId(view: RecordView): string {
  const dataId = getStr(view.data, "id");
  return dataId && dataId.length > 0 ? dataId : view.rowId;
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isAsciiEqualIgnoreCase(a: string, bLower: string): boolean {
  if (a.length !== bLower.length) return false;
  for (let i = 0; i < a.length; i++) {
    const code = a.charCodeAt(i);
    const lower = code >= 65 && code <= 90 ? code + 32 : code;
    if (lower !== bLower.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * Expand a JS scientific-notation number string (e.g. `1e-7`, `1.5e+21`)
 * into a plain decimal string matching Rust `f64::to_string()`.
 */
function expandScientificNotation(str: string): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(str);
  if (!match) return str;

  const sign = match[1];
  const intPart = match[2];
  const fracPart = match[3] ?? "";
  const exp = Number(match[4]);
  const digits = intPart + fracPart;
  const decimalPos = intPart.length + exp;

  if (decimalPos <= 0) {
    return `${sign}0.${"0".repeat(-decimalPos)}${digits}`;
  }
  if (decimalPos >= digits.length) {
    return `${sign}${digits}${"0".repeat(decimalPos - digits.length)}`;
  }
  return `${sign}${digits.slice(0, decimalPos)}.${digits.slice(decimalPos)}`;
}

/**
 * Format a finite floating-point amount into canonical string representation.
 *
 * Matches Rust `format_canonical_amount` (`investment_flow_projection.rs`):
 * normalizes `-0` and non-finite numbers to `"0"`, expands scientific notation
 * outside `[1e-6, 1e21)`, and strips trailing `.0` / fractional trailing zeros.
 */
export function formatCanonicalAmount(amount: number): string {
  if (!Number.isFinite(amount) || amount === 0) {
    return "0";
  }

  let formatted = String(amount);
  if (formatted.includes("e") || formatted.includes("E")) {
    formatted = expandScientificNotation(formatted);
  }
  if (formatted.includes(".")) {
    formatted = formatted.replace(/\.?0+$/, "");
  }
  return formatted;
}

/**
 * Compute the deterministic `v1|` SHA-256 hex fingerprint for a qualifying
 * investment flow using Web Crypto (browser-compatible).
 *
 * Excludes account name and ID so account renames do not alter fingerprints.
 */
export async function computeFlowFingerprint(
  direction: InvestmentFlowDirection,
  absAmount: number,
  currency: string,
  date: string,
): Promise<string> {
  const canonicalAmount = formatCanonicalAmount(Math.abs(absAmount));
  const payload = `v1|${direction}|${canonicalAmount}|${currency}|${date}`;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(payload),
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * Extract `[income, expense]` for a non-transfer transaction on an Investment
 * account, matching Rust `extract_non_transfer_amounts`.
 *
 * Checks `income` / `expense` first and falls back to signed `data.amount`
 * only when both are missing or zero.
 */
export function extractNonTransferAmounts(
  data: Record<string, unknown>,
): [number, number] {
  const income = getFiniteNumber(data, "income") ?? 0;
  const expense = getFiniteNumber(data, "expense") ?? 0;
  if (income !== 0 || expense !== 0) {
    return [income, expense];
  }

  const amount = getFiniteNumber(data, "amount");
  if (amount !== undefined && amount > 0) {
    return [amount, 0];
  }
  if (amount !== undefined && amount < 0) {
    return [0, Math.abs(amount)];
  }
  return [0, 0];
}

function collectViews(items: readonly ProjectableRecord[]): {
  views: RecordView[];
  malformed: number;
} {
  const views: RecordView[] = [];
  let malformed = 0;
  for (const item of items) {
    if (!isPlainObject(item.data)) {
      malformed += 1;
      continue;
    }
    views.push({
      rowId: typeof item.rowId === "string" ? item.rowId : "",
      deleted: item.deleted === true,
      data: item.data,
    });
  }
  return { views, malformed };
}

function collectInvestmentAccounts(accounts: readonly RecordView[]): {
  investmentAccountsByName: Map<string, InvestmentAccount>;
  initialBalancesByCurrency: Map<string, number>;
} {
  const investmentAccountsByName = new Map<string, InvestmentAccount>();
  const initialBalancesByCurrency = new Map<string, number>();
  let nearCaseMatches = 0;
  let duplicateAccountNames = 0;
  let skippedEmptyCurrency = 0;

  // Sort live accounts by nonEmptyId ascending so Map.set() is last-wins on
  // duplicate names, matching Rust `HashMap::insert` after sorting.
  const liveAccounts = accounts
    .filter((acc) => !acc.deleted)
    .sort((a, b) => compareStrings(nonEmptyId(a), nonEmptyId(b)));

  for (const acc of liveAccounts) {
    const accountType = getStr(acc.data, "accountType");
    if (accountType === undefined) continue;

    if (accountType !== INVESTMENT_ACCOUNT_TYPE) {
      if (isAsciiEqualIgnoreCase(accountType, ASCII_INVESTMENT_LOWER)) {
        nearCaseMatches += 1;
      }
      continue;
    }

    const name = getStr(acc.data, "name") ?? "";
    const currency = getStr(acc.data, "currency") ?? "";
    const initialBalance = getFiniteNumber(acc.data, "initialBalance") ?? 0;

    if (currency === "") {
      skippedEmptyCurrency += 1;
    } else {
      initialBalancesByCurrency.set(
        currency,
        (initialBalancesByCurrency.get(currency) ?? 0) + initialBalance,
      );
    }

    if (name !== "") {
      if (investmentAccountsByName.has(name)) {
        duplicateAccountNames += 1;
      }
      investmentAccountsByName.set(name, {
        id: nonEmptyId(acc),
        name,
        currency,
      });
    }
  }

  if (nearCaseMatches > 0) {
    console.warn(
      `Skipped ${nearCaseMatches} Money Insight account(s) with non-canonical Investment accountType casing`,
    );
  }
  if (duplicateAccountNames > 0) {
    console.warn(
      `Encountered ${duplicateAccountNames} duplicate live Money Insight Investment account name(s)`,
    );
  }
  if (skippedEmptyCurrency > 0) {
    console.warn(
      `Skipped ${skippedEmptyCurrency} initialBalanceTotals entry/entries for Investment accounts with empty currency`,
    );
  }

  return { investmentAccountsByName, initialBalancesByCurrency };
}

function countInvestmentTransferLegs(
  liveTransactions: readonly RecordView[],
  investmentAccountsByName: ReadonlyMap<string, InvestmentAccount>,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const tx of liveTransactions) {
    if (getStr(tx.data, "source") !== "transfer") continue;
    const transferId = getStr(tx.data, "transferId");
    if (!transferId) continue;
    const accountName = getStr(tx.data, "account");
    if (accountName === undefined) continue;
    if (investmentAccountsByName.has(accountName)) {
      counts.set(transferId, (counts.get(transferId) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * Pure projection from Money Insight `accounts` and `transactions` sync records
 * into an `InvestmentFlowsResponse`, matching `investment_flow_projection.rs`
 * (commit `61f1962c`) semantics verbatim.
 */
export async function projectInvestmentFlows(
  accounts: readonly ProjectableRecord[],
  transactions: readonly ProjectableRecord[],
  generatedAt?: string,
): Promise<InvestmentFlowsResponse> {
  const { views: accountViews, malformed: malformedAccounts } =
    collectViews(accounts);
  const { views: txViews, malformed: malformedTransactions } =
    collectViews(transactions);

  if (malformedAccounts > 0 || malformedTransactions > 0) {
    console.warn(
      `Skipped malformed Money Insight records missing data object (accounts=${malformedAccounts}, transactions=${malformedTransactions})`,
    );
  }

  const { investmentAccountsByName, initialBalancesByCurrency } =
    collectInvestmentAccounts(accountViews);
  const liveTransactions = txViews.filter((tx) => !tx.deleted);

  // Exclude any Investment <-> Investment transfer (2+ live Investment legs).
  const investmentLegsPerTransfer = countInvestmentTransferLegs(
    liveTransactions,
    investmentAccountsByName,
  );

  const flows: InvestmentFlow[] = [];
  const nonTransferByCurrency = new Map<string, [number, number]>();
  let skippedMissingTxId = 0;
  let skippedEmptyCurrency = 0;

  for (const tx of liveTransactions) {
    const accountName = getStr(tx.data, "account");
    if (accountName === undefined) continue;
    const account = investmentAccountsByName.get(accountName);
    if (!account) continue;

    const txCurrency = getStr(tx.data, "currency");
    const currency = txCurrency && txCurrency.length > 0 ? txCurrency : account.currency;
    const source = getStr(tx.data, "source");

    if (source === "transfer") {
      const transferId = getStr(tx.data, "transferId");
      if (!transferId) continue;
      if ((investmentLegsPerTransfer.get(transferId) ?? 0) >= 2) continue;

      const amount = getFiniteNumber(tx.data, "amount");
      if (amount === undefined || amount === 0) continue;

      if (currency === "") {
        skippedEmptyCurrency += 1;
        continue;
      }

      const legTxId = nonEmptyId(tx);
      if (legTxId === "") {
        skippedMissingTxId += 1;
        continue;
      }

      if (flows.length >= MAX_INVESTMENT_FLOWS) {
        throw new InvestmentFlowsError(
          "FLOWS_UNAVAILABLE",
          `Too many investment flows (${flows.length + 1}); maximum supported is ${MAX_INVESTMENT_FLOWS}`,
        );
      }

      const direction: InvestmentFlowDirection = amount > 0 ? "in" : "out";
      const absAmount = Math.abs(amount);
      const date = getStr(tx.data, "date") ?? "";
      const fingerprint = await computeFlowFingerprint(
        direction,
        absAmount,
        currency,
        date,
      );

      flows.push({
        legTxId,
        transferId,
        direction,
        amount: absAmount,
        currency,
        date,
        accountId: account.id,
        accountName: account.name,
        fingerprint,
      });
    } else if (currency === "") {
      skippedEmptyCurrency += 1;
    } else {
      const [income, expense] = extractNonTransferAmounts(tx.data);
      const existing = nonTransferByCurrency.get(currency);
      if (existing) {
        existing[0] += income;
        existing[1] += expense;
      } else {
        nonTransferByCurrency.set(currency, [income, expense]);
      }
    }
  }

  if (skippedMissingTxId > 0 || skippedEmptyCurrency > 0) {
    console.warn(
      `Skipped Money Insight transactions missing required leg id or currency (missingTxId=${skippedMissingTxId}, emptyCurrency=${skippedEmptyCurrency})`,
    );
  }

  flows.sort(
    (a, b) =>
      compareStrings(a.date, b.date) || compareStrings(a.legTxId, b.legTxId),
  );

  const nonTransferTotals: NonTransferTotal[] = Array.from(
    nonTransferByCurrency.entries(),
  )
    .sort(([a], [b]) => compareStrings(a, b))
    .map(([currency, [income, expense]]) => ({ currency, income, expense }));

  const initialBalanceTotals: InitialBalanceTotal[] = Array.from(
    initialBalancesByCurrency.entries(),
  )
    .sort(([a], [b]) => compareStrings(a, b))
    .map(([currency, amount]) => ({ currency, amount }));

  return {
    version: PROJECTION_VERSION,
    generatedAt: generatedAt ?? new Date().toISOString(),
    flows,
    nonTransferTotals,
    initialBalanceTotals,
  };
}
