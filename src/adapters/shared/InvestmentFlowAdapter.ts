import {
  InvestmentFlowsError,
  type InitialBalanceTotal,
  type InvestmentFlow,
  type InvestmentFlowsResponse,
  type NonTransferTotal,
} from "../../shared";
import { isValidFlowDate } from "../../utils/capital-import-reconcile";
import type { IAuthService, IInvestmentFlowService } from "../factory/interfaces";

export type InvestmentFlowAuthProvider = Pick<
  IAuthService,
  "getSyncConfig" | "getAccessToken" | "refreshToken"
>;

const INVESTMENT_FLOWS_PATH =
  "/api/v1/sync/fin-catch/linked/money-insight/investment-flows";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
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

export class InvestmentFlowAdapter implements IInvestmentFlowService {
  private readonly auth: InvestmentFlowAuthProvider;

  constructor(auth: InvestmentFlowAuthProvider) {
    this.auth = auth;
  }

  private async executeGet(token: string): Promise<Response> {
    const config = this.auth.getSyncConfig();
    const baseUrl = config.serverUrl.replace(/\/+$/, "");
    const url = `${baseUrl}${INVESTMENT_FLOWS_PATH}`;

    try {
      return await fetch(url, {
        method: "GET",
        headers: {
          Accept: "application/json",
          "X-App-Id": config.appId,
          "X-API-Key": config.apiKey,
          Authorization: `Bearer ${token}`,
        },
      });
    } catch (cause) {
      throw new InvestmentFlowsError(
        "FLOWS_UNAVAILABLE",
        "Unable to reach investment flows endpoint.",
        undefined,
        { cause },
      );
    }
  }

  async fetchInvestmentFlows(): Promise<InvestmentFlowsResponse> {
    let token = await this.auth.getAccessToken();
    if (!token) {
      throw new InvestmentFlowsError(
        "FLOWS_UNAUTHENTICATED",
        "Authentication required to fetch Money Insight investment flows.",
      );
    }

    let response = await this.executeGet(token);

    if (response.status === 401) {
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

      token = await this.auth.getAccessToken();
      if (!token) {
        throw new InvestmentFlowsError(
          "FLOWS_UNAUTHENTICATED",
          "Session expired. Please sign in again.",
          401,
        );
      }

      response = await this.executeGet(token);
      if (response.status === 401) {
        throw new InvestmentFlowsError(
          "FLOWS_UNAUTHENTICATED",
          "Session expired. Please sign in again.",
          401,
        );
      }
    }

    if (response.status === 403) {
      throw new InvestmentFlowsError(
        "FLOWS_FORBIDDEN",
        "Money Insight access is required for this account.",
        403,
      );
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
        "Invalid JSON received from investment flows endpoint.",
        response.status,
        { cause },
      );
    }

    if (!isValidInvestmentFlowsResponse(payload)) {
      throw new InvestmentFlowsError(
        "FLOWS_UNAVAILABLE",
        "Unexpected response format or version from investment flows endpoint.",
        response.status,
      );
    }

    return payload;
  }
}
