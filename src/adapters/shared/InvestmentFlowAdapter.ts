import {
  LINKED_QUERY_ERROR_CODES,
  type LinkedQueryRequest,
  type LinkedQueryResponse,
  type LinkedRecord,
} from "@glean-hub/sync-client-types";
import {
  InvestmentFlowsError,
  type InitialBalanceTotal,
  type InvestmentFlow,
  type InvestmentFlowsResponse,
  type NonTransferTotal,
} from "../../shared";
import { isValidFlowDate } from "../../utils/capital-import-reconcile";
import { projectInvestmentFlows } from "../../utils/mi-investment-flow-projector";
import type { IAuthService, IInvestmentFlowService } from "../factory/interfaces";

export type InvestmentFlowAuthProvider = Pick<
  IAuthService,
  "getSyncConfig" | "getAccessToken" | "refreshToken"
>;

const LINKED_QUERY_PATH =
  "/api/v1/sync/fin-catch/linked/money-insight/query";
const ACCOUNTS_PAGE_LIMIT = 500;
const TRANSACTIONS_PAGE_LIMIT = 1000;
const MAX_PAGES = 1000;

// C1: money-insight _schemas declare primaryKey "rowId" and have no "id" column.
const ACCOUNTS_SELECT = [
  "name",
  "accountType",
  "currency",
  "initialBalance",
] as const;

const TRANSACTIONS_SELECT = [
  "source",
  "transferId",
  "account",
  "currency",
  "date",
  "amount",
  "income",
  "expense",
] as const;

interface PagedSnapshotResult {
  serverTimestamp: string;
  records: LinkedRecord[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isValidLinkedRecord(value: unknown): value is LinkedRecord {
  if (!isRecord(value)) return false;
  return (
    typeof value.rowId === "string" &&
    "data" in value &&
    isFiniteNumber(value.version) &&
    typeof value.syncedAt === "string" &&
    typeof value.deleted === "boolean" &&
    typeof value.isOwned === "boolean"
  );
}

function isValidLinkedQueryResponse(
  value: unknown,
): value is LinkedQueryResponse {
  if (!isRecord(value)) return false;
  return (
    isFiniteNumber(value.policyVersion) &&
    isFiniteNumber(value.sourceSchemaVersion) &&
    isNonEmptyString(value.serverTimestamp) &&
    Array.isArray(value.records) &&
    value.records.every(isValidLinkedRecord) &&
    typeof value.hasMore === "boolean" &&
    (value.nextCursor === undefined ||
      value.nextCursor === null ||
      typeof value.nextCursor === "string") &&
    (value.resyncRequired === undefined ||
      typeof value.resyncRequired === "boolean")
  );
}

function isValidFlow(value: unknown): value is InvestmentFlow {
  if (!isRecord(value)) return false;
  return (
    isNonEmptyString(value.legTxId) &&
    isNonEmptyString(value.transferId) &&
    (value.direction === "in" || value.direction === "out") &&
    isFiniteNumber(value.amount) &&
    value.amount > 0 &&
    isNonEmptyString(value.currency) &&
    isNonEmptyString(value.date) &&
    isValidFlowDate(value.date) &&
    typeof value.accountId === "string" &&
    typeof value.accountName === "string" &&
    isNonEmptyString(value.fingerprint)
  );
}

function isValidNonTransferTotal(value: unknown): value is NonTransferTotal {
  if (!isRecord(value)) return false;
  return (
    isNonEmptyString(value.currency) &&
    isFiniteNumber(value.income) &&
    isFiniteNumber(value.expense)
  );
}

function isValidInitialBalanceTotal(
  value: unknown,
): value is InitialBalanceTotal {
  if (!isRecord(value)) return false;
  return isNonEmptyString(value.currency) && isFiniteNumber(value.amount);
}

function isValidInvestmentFlowsResponse(
  value: unknown,
): value is InvestmentFlowsResponse {
  if (!isRecord(value)) return false;
  return (
    value.version === 1 &&
    typeof value.generatedAt === "string" &&
    Array.isArray(value.flows) &&
    value.flows.every(isValidFlow) &&
    Array.isArray(value.nonTransferTotals) &&
    value.nonTransferTotals.every(isValidNonTransferTotal) &&
    Array.isArray(value.initialBalanceTotals) &&
    value.initialBalanceTotals.every(isValidInitialBalanceTotal)
  );
}

async function readErrorCode(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.json();
    if (isRecord(body) && typeof body.code === "string") {
      return body.code;
    }
  } catch {
    // Ignore non-JSON error responses and fall back to status defaults.
  }
  return null;
}

function mapForbiddenError(code: string | null): InvestmentFlowsError {
  switch (code) {
    case LINKED_QUERY_ERROR_CODES.GRANT_MISSING:
    case LINKED_QUERY_ERROR_CODES.GRANT_PENDING:
      return new InvestmentFlowsError(
        "FLOWS_GRANT_REQUIRED",
        "Cross-app access not approved — contact an admin to enable Money Insight → fin-catch.",
        403,
      );
    case LINKED_QUERY_ERROR_CODES.GRANT_REVOKED:
      return new InvestmentFlowsError(
        "FLOWS_GRANT_REVOKED",
        "Cross-app access was revoked — contact an admin to re-enable Money Insight → fin-catch.",
        403,
      );
    case LINKED_QUERY_ERROR_CODES.GRANT_EXPIRED:
      return new InvestmentFlowsError(
        "FLOWS_GRANT_EXPIRED",
        "Cross-app access has expired — contact an admin to renew Money Insight → fin-catch.",
        403,
      );
    case LINKED_QUERY_ERROR_CODES.SOURCE_ACCESS_DENIED:
    default:
      return new InvestmentFlowsError(
        "FLOWS_FORBIDDEN",
        "Grant Money Insight access to this account.",
        403,
      );
  }
}

function mapUnprocessableError(code: string | null): InvestmentFlowsError {
  switch (code) {
    case LINKED_QUERY_ERROR_CODES.TOO_MANY_ROWS:
      return new InvestmentFlowsError(
        "FLOWS_UNAVAILABLE",
        "Too many Money Insight records to load (TOO_MANY_ROWS).",
        422,
      );
    case LINKED_QUERY_ERROR_CODES.SEMI_JOIN_TOO_LARGE:
      return new InvestmentFlowsError(
        "FLOWS_UNAVAILABLE",
        "Too many Money Insight Investment accounts to query (SEMI_JOIN_TOO_LARGE).",
        422,
      );
    case LINKED_QUERY_ERROR_CODES.ROW_TOO_LARGE:
      return new InvestmentFlowsError(
        "FLOWS_UNAVAILABLE",
        "A Money Insight record exceeds the maximum allowed size (ROW_TOO_LARGE).",
        422,
      );
    default:
      return new InvestmentFlowsError(
        "FLOWS_UNAVAILABLE",
        code
          ? `Linked query rejected (${code}).`
          : "Linked query rejected (HTTP 422).",
        422,
      );
  }
}

export class InvestmentFlowAdapter implements IInvestmentFlowService {
  private readonly auth: InvestmentFlowAuthProvider;
  private refreshPromise: Promise<string> | null = null;

  constructor(auth: InvestmentFlowAuthProvider) {
    this.auth = auth;
  }

  private async executePost(
    token: string,
    requestBody: LinkedQueryRequest,
  ): Promise<Response> {
    const config = this.auth.getSyncConfig();
    const baseUrl = config.serverUrl.replace(/\/+$/, "");
    const url = `${baseUrl}${LINKED_QUERY_PATH}`;

    try {
      return await fetch(url, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "X-App-Id": config.appId,
          "X-API-Key": config.apiKey,
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(requestBody),
      });
    } catch (cause) {
      throw new InvestmentFlowsError(
        "FLOWS_UNAVAILABLE",
        "Unable to reach linked query endpoint.",
        undefined,
        { cause },
      );
    }
  }

  /**
   * Coalesce concurrent 401 token refreshes onto a single in-flight promise so
   * parallel `accounts` and `transactions` queries call `auth.refreshToken()`
   * at most once per rotated token.
   */
  private refreshTokenOnce(failedToken: string): Promise<string> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    const promise = (async (): Promise<string> => {
      const currentToken = await this.auth.getAccessToken();
      if (currentToken && currentToken !== failedToken) {
        return currentToken;
      }

      try {
        await this.auth.refreshToken();
      } catch (cause) {
        throw new InvestmentFlowsError(
          "FLOWS_UNAUTHENTICATED",
          "Session expired. Please sign in again.",
          401,
          { cause },
        );
      }

      const freshToken = await this.auth.getAccessToken();
      if (!freshToken) {
        throw new InvestmentFlowsError(
          "FLOWS_UNAUTHENTICATED",
          "Session expired. Please sign in again.",
          401,
        );
      }
      return freshToken;
    })();

    this.refreshPromise = promise;
    promise
      .finally(() => {
        if (this.refreshPromise === promise) {
          this.refreshPromise = null;
        }
      })
      .catch(() => {
        // Callers awaiting `promise` handle the rejection.
      });

    return promise;
  }

  private async queryPage(
    requestBody: LinkedQueryRequest,
  ): Promise<LinkedQueryResponse> {
    const token = await this.auth.getAccessToken();
    if (!token) {
      throw new InvestmentFlowsError(
        "FLOWS_UNAUTHENTICATED",
        "Authentication required to fetch Money Insight investment flows.",
      );
    }

    let response = await this.executePost(token, requestBody);

    if (response.status === 401) {
      const freshToken = await this.refreshTokenOnce(token);
      response = await this.executePost(freshToken, requestBody);
      if (response.status === 401) {
        throw new InvestmentFlowsError(
          "FLOWS_UNAUTHENTICATED",
          "Session expired. Please sign in again.",
          401,
        );
      }
    }

    if (response.status === 403) {
      const code = await readErrorCode(response);
      throw mapForbiddenError(code);
    }

    if (response.status === 422) {
      const code = await readErrorCode(response);
      throw mapUnprocessableError(code);
    }

    if (!response.ok) {
      throw new InvestmentFlowsError(
        "FLOWS_UNAVAILABLE",
        `Failed to fetch investment flows (HTTP ${response.status}).`,
        response.status,
      );
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch (cause) {
      throw new InvestmentFlowsError(
        "FLOWS_UNAVAILABLE",
        "Invalid JSON received from linked query endpoint.",
        response.status,
        { cause },
      );
    }

    if (!isValidLinkedQueryResponse(payload)) {
      throw new InvestmentFlowsError(
        "FLOWS_UNAVAILABLE",
        "Unexpected response format from linked query endpoint.",
        response.status,
      );
    }

    return payload;
  }

  private async queryAllSnapshotPages(
    table: string,
    select: readonly string[],
    limit: number,
  ): Promise<PagedSnapshotResult> {
    const records: LinkedRecord[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | null = null;
    let firstServerTimestamp: string | null = null;

    for (let pageIndex = 0; pageIndex < MAX_PAGES; pageIndex++) {
      const requestBody: LinkedQueryRequest = {
        table,
        mode: "snapshot",
        select: [...select],
        limit,
        ...(cursor !== null ? { cursor } : {}),
      };

      const page = await this.queryPage(requestBody);
      if (firstServerTimestamp === null) {
        firstServerTimestamp = page.serverTimestamp;
      }
      records.push(...page.records);

      if (!page.hasMore) {
        return {
          serverTimestamp: firstServerTimestamp,
          records,
        };
      }

      if (typeof page.nextCursor !== "string" || page.nextCursor.length === 0) {
        throw new InvestmentFlowsError(
          "FLOWS_UNAVAILABLE",
          `Linked query for "${table}" indicated more pages without a cursor.`,
        );
      }

      if (seenCursors.has(page.nextCursor)) {
        throw new InvestmentFlowsError(
          "FLOWS_UNAVAILABLE",
          `Linked query for "${table}" returned a repeated cursor.`,
        );
      }

      seenCursors.add(page.nextCursor);
      cursor = page.nextCursor;
    }

    throw new InvestmentFlowsError(
      "FLOWS_UNAVAILABLE",
      `Linked query for "${table}" exceeded maximum page limit (${MAX_PAGES}).`,
    );
  }

  async fetchInvestmentFlows(): Promise<InvestmentFlowsResponse> {
    const initialToken = await this.auth.getAccessToken();
    if (!initialToken) {
      throw new InvestmentFlowsError(
        "FLOWS_UNAUTHENTICATED",
        "Authentication required to fetch Money Insight investment flows.",
      );
    }

    const [accountsResult, transactionsResult] = await Promise.all([
      this.queryAllSnapshotPages(
        "accounts",
        ACCOUNTS_SELECT,
        ACCOUNTS_PAGE_LIMIT,
      ),
      this.queryAllSnapshotPages(
        "transactions",
        TRANSACTIONS_SELECT,
        TRANSACTIONS_PAGE_LIMIT,
      ),
    ]);

    const projected = await projectInvestmentFlows(
      accountsResult.records,
      transactionsResult.records,
      accountsResult.serverTimestamp,
    );

    if (!isValidInvestmentFlowsResponse(projected)) {
      throw new InvestmentFlowsError(
        "FLOWS_UNAVAILABLE",
        "Projected investment flows failed validation.",
      );
    }

    return projected;
  }
}
