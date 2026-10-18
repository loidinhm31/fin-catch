import type { CapitalTransaction } from "../../../shared";

export interface ICapitalService {
  createCapitalTransaction(tx: CapitalTransaction): Promise<string>;
  listCapitalTransactions(): Promise<CapitalTransaction[]>;
  deleteCapitalTransaction(id: string): Promise<void>;
}
