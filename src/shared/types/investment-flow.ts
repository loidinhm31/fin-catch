export type InvestmentFlowDirection = "in" | "out";

export interface InvestmentFlow {
  legTxId: string;
  transferId: string;
  direction: InvestmentFlowDirection;
  amount: number;
  currency: string;
  date: string; // yyyy-MM-dd
  accountId: string;
  accountName: string;
  fingerprint: string;
}

export interface NonTransferTotal {
  currency: string;
  income: number;
  expense: number;
}

export interface InitialBalanceTotal {
  currency: string;
  amount: number;
}

export interface InvestmentFlowsResponse {
  version: 1;
  generatedAt: string;
  flows: InvestmentFlow[];
  nonTransferTotals: NonTransferTotal[];
  initialBalanceTotals: InitialBalanceTotal[];
}

export type InvestmentFlowsErrorCode =
  | "FLOWS_UNAUTHENTICATED"
  | "FLOWS_FORBIDDEN"
  | "FLOWS_GRANT_REQUIRED"
  | "FLOWS_GRANT_REVOKED"
  | "FLOWS_GRANT_EXPIRED"
  | "FLOWS_UNAVAILABLE";

export class InvestmentFlowsError extends Error {
  readonly code: InvestmentFlowsErrorCode;
  readonly status?: number;

  constructor(
    code: InvestmentFlowsErrorCode,
    message: string,
    status?: number,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "InvestmentFlowsError";
    this.code = code;
    this.status = status;
  }
}
