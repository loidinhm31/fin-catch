import type { CapitalImportDecision, CapitalTransaction } from "../../../shared";

export interface CapitalTransactionLink {
  sourceRef: string;
  sourceFingerprint: string;
}

export interface ICapitalService {
  createCapitalTransaction(tx: CapitalTransaction): Promise<string>;
  upsertCapitalTransaction(tx: CapitalTransaction): Promise<string>;
  listCapitalTransactions(): Promise<CapitalTransaction[]>;
  getCapitalTransactionsBySourceRef(
    sourceRef: string,
  ): Promise<CapitalTransaction[]>;
  linkCapitalTransaction(
    id: string,
    link: CapitalTransactionLink,
  ): Promise<void>;
  unlinkCapitalTransaction(id: string): Promise<void>;
  deleteCapitalTransaction(id: string): Promise<void>;
  listImportDecisions(): Promise<CapitalImportDecision[]>;
  ignoreImport(sourceRef: string, id: string): Promise<string>;
  unignoreImport(id: string): Promise<void>;
}
