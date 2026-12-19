import type { SellTransaction } from "../../../shared";

export interface ISellTransactionService {
  createSellTransaction(tx: SellTransaction): Promise<string>;
  listByEntry(entryId: string): Promise<SellTransaction[]>;
  listByPortfolio(portfolioId: string): Promise<SellTransaction[]>;
  listAllSellTransactions(): Promise<SellTransaction[]>;
  deleteSellTransaction(id: string): Promise<void>;
}
