import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BondCouponPayment,
  CapitalTransaction,
  Portfolio,
  PortfolioEntry,
  SellTransaction,
} from "../shared";

const { mockTables, mockTransaction } = vi.hoisted(() => {
  const makeTable = () => ({
    toArray: vi.fn(async () => [] as unknown[]),
    count: vi.fn(async () => 0),
    bulkAdd: vi.fn(async () => undefined),
  });
  const tables = {
    portfolios: makeTable(),
    portfolioEntries: makeTable(),
    sellTransactions: makeTable(),
    couponPayments: makeTable(),
    capitalTransactions: makeTable(),
  };
  const transaction = vi.fn(
    async <T>(
      _mode: string,
      _tables: unknown[],
      callback: () => Promise<T>,
    ): Promise<T> => {
      return await callback();
    },
  );
  return { mockTables: tables, mockTransaction: transaction };
});

vi.mock("../adapters/web/database", () => ({
  getDb: () => ({
    ...mockTables,
    transaction: mockTransaction,
  }),
  generateId: () => crypto.randomUUID(),
  getCurrentTimestamp: () => 1700000500,
}));

import {
  buildFinCatchBackup,
  exportFinCatchBackup,
  FIN_CATCH_BACKUP_FORMAT,
  FIN_CATCH_BACKUP_VERSION,
  formatFinCatchBackupFilename,
  importFinCatchBackup,
  parseFinCatchBackup,
  remapFinCatchBackup,
  type FinCatchBackupV1,
} from "./fin-catch-backup";

function makeSampleData() {
  const portfolios: Portfolio[] = [
    {
      id: "port-1",
      name: "Core Portfolio",
      baseCurrency: "VND",
      createdAt: 1700000000,
      syncVersion: 3,
      syncedAt: 1700000100,
      deleted: false,
      deletedAt: null,
    },
    {
      id: "port-deleted",
      name: "Old Portfolio",
      baseCurrency: "VND",
      createdAt: 1700000000,
      syncVersion: 2,
      syncedAt: 1700000100,
      deleted: true,
      deletedAt: 1700000200,
    },
  ];

  const portfolioEntries: PortfolioEntry[] = [
    {
      id: "entry-1",
      portfolioId: "port-1",
      assetType: "stock",
      symbol: "FPT",
      quantity: 100,
      purchasePrice: 120000,
      currency: "VND",
      purchaseDate: 1700000050,
      createdAt: 1700000050,
      syncVersion: 2,
      syncedAt: 1700000100,
      deleted: false,
      deletedAt: null,
    },
    {
      id: "entry-bond-1",
      portfolioId: "port-1",
      assetType: "bond",
      symbol: "BOND1",
      quantity: 10,
      purchasePrice: 100000,
      currency: "VND",
      purchaseDate: 1700000060,
      createdAt: 1700000060,
      syncVersion: 1,
      syncedAt: 1700000100,
      deleted: false,
      deletedAt: null,
    },
  ];

  const sellTransactions: SellTransaction[] = [
    {
      id: "sell-1",
      entryId: "entry-1",
      portfolioId: "port-1",
      sellPrice: 130000,
      quantity: 20,
      sellDate: 1700000300,
      fees: 5000,
      currency: "VND",
      realizedGainLoss: 195000,
      costBasisPerUnit: 120000,
      createdAt: 1700000300,
      syncVersion: 2,
      syncedAt: 1700000350,
      deleted: false,
      deletedAt: null,
    },
  ];

  const couponPayments: BondCouponPayment[] = [
    {
      id: "coupon-1",
      entryId: "entry-bond-1",
      paymentDate: 1700000400,
      amount: 50000,
      currency: "VND",
      createdAt: 1700000400,
      syncVersion: 2,
      syncedAt: 1700000450,
      deleted: false,
      deletedAt: null,
    },
  ];

  const capitalTransactions = [
    {
      id: "cap-payin-1",
      type: "pay-in",
      amount: 20000000,
      currency: "VND",
      baseCurrencyAmount: 20000000,
      notes: "Manual deposit",
      date: 1700000010,
      createdAt: 1700000010,
      syncVersion: 4,
      syncedAt: 1700000100,
      deleted: false,
      deletedAt: null,
      source: "manual",
      sourceRef: "keep-via-spread",
    },
    {
      id: "cap-buy-1",
      type: "buy-deduction",
      amount: 12000000,
      currency: "VND",
      baseCurrencyAmount: 12000000,
      referenceId: "entry-1",
      date: 1700000050,
      createdAt: 1700000050,
      syncVersion: 2,
      syncedAt: 1700000100,
      deleted: false,
      deletedAt: null,
    },
    {
      id: "cap-sell-1",
      type: "sell-credit",
      amount: 2595000,
      currency: "VND",
      baseCurrencyAmount: 2595000,
      referenceId: "sell-1",
      date: 1700000300,
      createdAt: 1700000300,
      syncVersion: 2,
      syncedAt: 1700000350,
      deleted: false,
      deletedAt: null,
    },
  ] as CapitalTransaction[];

  return {
    portfolios,
    portfolioEntries,
    sellTransactions,
    couponPayments,
    capitalTransactions,
  };
}

describe("fin-catch backup format & remap", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("excludes soft-deleted rows, strips sync metadata, preserves extra source* fields via spread, and parses cleanly", () => {
    const data = makeSampleData();
    const backup = buildFinCatchBackup({
      ...data,
      exportedAt: "2026-02-01T00:00:00.000Z",
    });

    expect(backup.format).toBe(FIN_CATCH_BACKUP_FORMAT);
    expect(backup.version).toBe(FIN_CATCH_BACKUP_VERSION);
    expect(backup.portfolios).toHaveLength(1);
    expect("syncVersion" in backup.portfolios[0]).toBe(false);
    expect("syncedAt" in backup.portfolios[0]).toBe(false);
    expect("deleted" in backup.portfolios[0]).toBe(false);
    expect(backup.capitalTransactions[0].source).toBe("manual");
    expect(backup.capitalTransactions[0].sourceRef).toBe("keep-via-spread");

    const parsed = parseFinCatchBackup(JSON.stringify(backup));
    expect(parsed).toEqual(backup);
  });

  it("rejects malformed JSON, wrong format, and unknown version", () => {
    expect(() => parseFinCatchBackup("{bad")).toThrow(/valid JSON/i);
    expect(() =>
      parseFinCatchBackup(
        JSON.stringify({ format: "wrong", version: 1, exportedAt: "x" }),
      ),
    ).toThrow(/Unsupported backup format/i);

    const valid = buildFinCatchBackup(makeSampleData());
    expect(() =>
      parseFinCatchBackup(JSON.stringify({ ...valid, version: 2 })),
    ).toThrow(/Unsupported backup version/i);
  });

  it("rejects duplicate row IDs and invalid or missing sync-schema fields", () => {
    const valid = buildFinCatchBackup(makeSampleData());

    expect(() =>
      parseFinCatchBackup(
        JSON.stringify({
          ...valid,
          portfolios: [
            valid.portfolios[0],
            { ...valid.portfolios[0], name: "Dup" },
          ],
        }),
      ),
    ).toThrow(/duplicate id "port-1"/i);

    expect(() =>
      parseFinCatchBackup(
        JSON.stringify({
          ...valid,
          portfolioEntries: [
            { ...valid.portfolioEntries[0], assetType: "nft" },
          ],
        }),
      ),
    ).toThrow(/valid asset type/i);

    expect(() =>
      parseFinCatchBackup(
        JSON.stringify({
          ...valid,
          sellTransactions: [
            { ...valid.sellTransactions[0], costBasisPerUnit: undefined },
          ],
        }),
      ),
    ).toThrow(/"sellTransactions\[0\]\.costBasisPerUnit" must be a finite number/i);

    expect(() =>
      parseFinCatchBackup(
        JSON.stringify({
          ...valid,
          couponPayments: [{ ...valid.couponPayments[0], currency: "" }],
        }),
      ),
    ).toThrow(/"couponPayments\[0\]\.currency" must be a non-empty string/i);

    expect(() =>
      parseFinCatchBackup(
        JSON.stringify({
          ...valid,
          capitalTransactions: [
            { ...valid.capitalTransactions[0], type: "dividend" },
          ],
        }),
      ),
    ).toThrow(/valid capital transaction type/i);

    expect(() =>
      parseFinCatchBackup(
        JSON.stringify({
          ...valid,
          capitalTransactions: [
            { ...valid.capitalTransactions[0], baseCurrencyAmount: undefined },
          ],
        }),
      ),
    ).toThrow(/"capitalTransactions\[0\]\.baseCurrencyAmount" must be a finite number/i);
  });

  it("remaps all IDs, portfolioId, entryId, and capital referenceId (to entry and to sellTx) and resets sync tracking", () => {
    const backup = buildFinCatchBackup(makeSampleData());
    let seq = 0;
    const remapped = remapFinCatchBackup(backup, () => `fc-new-${++seq}`);

    expect(remapped.warningCount).toBe(0);
    expect(remapped.warnings).toEqual([]);

    const portfolio = remapped.portfolios[0];
    const entryStock = remapped.portfolioEntries.find(
      (e) => e.symbol === "FPT",
    )!;
    const entryBond = remapped.portfolioEntries.find(
      (e) => e.symbol === "BOND1",
    )!;
    const sellTx = remapped.sellTransactions[0];
    const coupon = remapped.couponPayments[0];

    expect(portfolio.id).not.toBe("port-1");
    expect(entryStock.portfolioId).toBe(portfolio.id);
    expect(entryBond.portfolioId).toBe(portfolio.id);
    expect(sellTx.portfolioId).toBe(portfolio.id);
    expect(sellTx.entryId).toBe(entryStock.id);
    expect(coupon.entryId).toBe(entryBond.id);

    const capPayIn = remapped.capitalTransactions.find(
      (c) => c.type === "pay-in",
    )! as CapitalTransaction & { source?: string; sourceRef?: string };
    const capBuy = remapped.capitalTransactions.find(
      (c) => c.type === "buy-deduction",
    )!;
    const capSell = remapped.capitalTransactions.find(
      (c) => c.type === "sell-credit",
    )!;

    expect(capPayIn.referenceId).toBeUndefined();
    expect(capPayIn.source).toBe("manual");
    expect(capPayIn.sourceRef).toBe("keep-via-spread");
    expect(capBuy.referenceId).toBe(entryStock.id);
    expect(capSell.referenceId).toBe(sellTx.id);

    for (const row of [
      ...remapped.portfolios,
      ...remapped.portfolioEntries,
      ...remapped.sellTransactions,
      ...remapped.couponPayments,
      ...remapped.capitalTransactions,
    ]) {
      expect(row.syncVersion).toBe(1);
      expect(row.syncedAt).toBeUndefined();
      expect(row.deleted).toBe(false);
      expect(row.deletedAt).toBeNull();
    }
  });

  it("clears unknown capital referenceId and counts warnings without failing", () => {
    const sample = makeSampleData();
    sample.capitalTransactions.push({
      id: "cap-orphan",
      type: "buy-deduction",
      amount: 1000,
      currency: "VND",
      baseCurrencyAmount: 1000,
      referenceId: "deleted-entry-999",
      date: 1700000400,
      createdAt: 1700000400,
      syncVersion: 1,
      deleted: false,
      deletedAt: null,
    });

    const backup = buildFinCatchBackup(sample);
    let seq = 0;
    const remapped = remapFinCatchBackup(backup, () => `fc-new-${++seq}`);

    expect(remapped.warningCount).toBe(1);
    expect(remapped.warnings[0]).toMatch(/deleted-entry-999/);
    const orphan = remapped.capitalTransactions.find(
      (c) => c.amount === 1000,
    )!;
    expect(orphan.referenceId).toBeUndefined();
  });

  it("formats filename with YYMMDD", () => {
    expect(
      formatFinCatchBackupFilename(new Date(2026, 11, 19, 10, 0, 0)),
    ).toBe("fin-catch-capital-backup-261219.json");
  });

  it("exports from DB and imports into empty DB in one transaction, refusing non-empty DB", async () => {
    const sample = makeSampleData();
    mockTables.portfolios.toArray.mockResolvedValueOnce(sample.portfolios);
    mockTables.portfolioEntries.toArray.mockResolvedValueOnce(
      sample.portfolioEntries,
    );
    mockTables.sellTransactions.toArray.mockResolvedValueOnce(
      sample.sellTransactions,
    );
    mockTables.couponPayments.toArray.mockResolvedValueOnce(
      sample.couponPayments,
    );
    mockTables.capitalTransactions.toArray.mockResolvedValueOnce(
      sample.capitalTransactions,
    );

    const exported: FinCatchBackupV1 = await exportFinCatchBackup();
    expect(mockTransaction).toHaveBeenCalledWith(
      "r",
      expect.any(Array),
      expect.any(Function),
    );
    expect(exported.portfolios).toHaveLength(1);
    expect(exported.capitalTransactions).toHaveLength(3);

    // Empty DB succeeds
    mockTables.portfolios.count.mockResolvedValueOnce(0);
    mockTables.capitalTransactions.count.mockResolvedValueOnce(0);

    const result = await importFinCatchBackup(JSON.stringify(exported));
    expect(result.counts).toEqual({
      portfolios: 1,
      portfolioEntries: 2,
      sellTransactions: 1,
      couponPayments: 1,
      capitalTransactions: 3,
    });
    expect(mockTransaction).toHaveBeenCalledTimes(2);
    expect(mockTransaction).toHaveBeenLastCalledWith(
      "rw",
      expect.any(Array),
      expect.any(Function),
    );
    expect(mockTables.portfolios.bulkAdd).toHaveBeenCalledTimes(1);
    expect(mockTables.portfolioEntries.bulkAdd).toHaveBeenCalledTimes(1);
    expect(mockTables.sellTransactions.bulkAdd).toHaveBeenCalledTimes(1);
    expect(mockTables.couponPayments.bulkAdd).toHaveBeenCalledTimes(1);
    expect(mockTables.capitalTransactions.bulkAdd).toHaveBeenCalledTimes(1);

    // Non-empty DB refused and writes nothing
    mockTables.portfolios.count.mockResolvedValueOnce(1);
    mockTables.capitalTransactions.count.mockResolvedValueOnce(0);

    await expect(importFinCatchBackup(exported)).rejects.toThrow(
      /Import refused/i,
    );
    expect(mockTables.portfolios.bulkAdd).toHaveBeenCalledTimes(1);
  });
});
