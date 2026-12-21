import type { InvestmentFlowsResponse } from "../../../shared";

export interface IInvestmentFlowService {
  fetchInvestmentFlows(): Promise<InvestmentFlowsResponse>;
}
