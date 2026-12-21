import { describe, expect, it, vi } from "vitest";
import { InvestmentFlowsError } from "../shared/types/investment-flow";
import {
  MAX_INVESTMENT_FLOWS,
  PROJECTION_VERSION,
  computeFlowFingerprint,
  extractNonTransferAmounts,
  formatCanonicalAmount,
  projectInvestmentFlows,
  type ProjectableRecord,
} from "./mi-investment-flow-projector";

function makeRecord(
  rowId: string,
  data: unknown,
  deleted?: boolean,
): ProjectableRecord {
  return deleted === undefined ? { rowId, data } : { rowId, data, deleted };
}

describe("formatCanonicalAmount", () => {
  it("matches Rust format_canonical_amount vectors for zero, integers, and decimals", () => {
    expect(formatCanonicalAmount(0.0)).toBe("0");
    expect(formatCanonicalAmount(-0.0)).toBe("0");
    expect(formatCanonicalAmount(1000.0)).toBe("1000");
    expect(formatCanonicalAmount(1000.5)).toBe("1000.5");
    expect(formatCanonicalAmount(1000.25)).toBe("1000.25");
    expect(formatCanonicalAmount(0.001)).toBe("0.001");
    expect(formatCanonicalAmount(-250.5)).toBe("-250.5");
  });

  it("expands scientific notation without exponent characters", () => {
    expect(formatCanonicalAmount(1e-7)).toBe("0.0000001");
    expect(formatCanonicalAmount(1.25e-7)).toBe("0.000000125");
    expect(formatCanonicalAmount(-5e-8)).toBe("-0.00000005");
    expect(formatCanonicalAmount(1e21)).toBe("1000000000000000000000");
    expect(formatCanonicalAmount(1.5e21)).toBe("1500000000000000000000");
  });

  it("normalizes non-finite numbers to 0", () => {
    expect(formatCanonicalAmount(Number.NaN)).toBe("0");
    expect(formatCanonicalAmount(Number.POSITIVE_INFINITY)).toBe("0");
    expect(formatCanonicalAmount(Number.NEGATIVE_INFINITY)).toBe("0");
  });
});

describe("computeFlowFingerprint", () => {
  it("matches exact v1| SHA-256 hex digests from Rust reference", async () => {
    await expect(
      computeFlowFingerprint("in", 1000, "VND", "2025-03-01"),
    ).resolves.toBe(
      "39c5a1364b14070e0bd0376e34428e8232696ec84aa73d0f1344d70f1e730c34",
    );
    await expect(
      computeFlowFingerprint("in", 0, "VND", "2025-03-01"),
    ).resolves.toBe(
      "2f5dacab8fb393388e5ab04cb83b5b48fd04f3dc2e7a3c258181cfdeeb5fc52a",
    );
    await expect(
      computeFlowFingerprint("in", -0, "VND", "2025-03-01"),
    ).resolves.toBe(
      "2f5dacab8fb393388e5ab04cb83b5b48fd04f3dc2e7a3c258181cfdeeb5fc52a",
    );
    await expect(
      computeFlowFingerprint("in", 1000.5, "VND", "2025-03-01"),
    ).resolves.toBe(
      "8d8c6739be7bf1d0f8615715348416d2b6151a45bb939e4f1d3ca4be2575bde8",
    );
    await expect(
      computeFlowFingerprint("in", 1000.25, "VND", "2025-03-01"),
    ).resolves.toBe(
      "81dba2148acc09299d914a8f531c49827c5a0123b8c2a626dd67c1493913343f",
    );
    await expect(
      computeFlowFingerprint("out", 250.5, "VND", "2025-03-02"),
    ).resolves.toBe(
      "62b6b4593d0005e512a8070f4e68282b49df76e933b0b157ab59630567aa3f5e",
    );
    await expect(
      computeFlowFingerprint("in", 0.001, "VND", "2025-03-01"),
    ).resolves.toBe(
      "eeb9df19dd7b96a7162e4757af53953d64d118618f5292e77d09c8800b6d466f",
    );
  });

  it("normalizes negative amounts with Math.abs", async () => {
    const pos = await computeFlowFingerprint("out", 250.5, "VND", "2025-03-02");
    const neg = await computeFlowFingerprint("out", -250.5, "VND", "2025-03-02");
    expect(neg).toBe(pos);
  });
});

describe("extractNonTransferAmounts", () => {
  it("prefers non-zero income or expense over amount", () => {
    expect(
      extractNonTransferAmounts({ income: 120, expense: 0, amount: -999 }),
    ).toEqual([120, 0]);
    expect(
      extractNonTransferAmounts({ income: 0, expense: 45, amount: 999 }),
    ).toEqual([0, 45]);
  });

  it("falls back to signed amount when both income and expense are missing or zero", () => {
    expect(
      extractNonTransferAmounts({ income: 0, expense: 0, amount: 500 }),
    ).toEqual([500, 0]);
    expect(
      extractNonTransferAmounts({ income: 0, expense: 0, amount: -250 }),
    ).toEqual([0, 250]);
    expect(extractNonTransferAmounts({ amount: -15 })).toEqual([0, 15]);
    expect(extractNonTransferAmounts({})).toEqual([0, 0]);
    expect(
      extractNonTransferAmounts({
        income: Number.NaN,
        expense: Number.POSITIVE_INFINITY,
        amount: 42,
      }),
    ).toEqual([42, 0]);
  });
});

describe("projectInvestmentFlows", () => {
  it("skips inv-to-inv transfers, zero, non-finite, deleted, and non-Investment accounts", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const accounts = [
        makeRecord("acc-inv-1", {
          id: "acc-inv-1",
          name: "Broker A",
          accountType: "Investment",
          currency: "VND",
          initialBalance: 500,
        }),
        makeRecord(
          "acc-inv-2",
          {
            id: "acc-inv-2",
            name: "Broker B",
            accountType: "Investment",
            currency: "VND",
          },
          false,
        ),
        makeRecord(
          "acc-inv-deleted",
          {
            id: "acc-inv-deleted",
            name: "Deleted Broker",
            accountType: "Investment",
            currency: "VND",
            initialBalance: 9999,
          },
          true,
        ),
        makeRecord("acc-cash", {
          id: "acc-cash",
          name: "Cash",
          accountType: "Checking",
          currency: "VND",
          initialBalance: 1000,
        }),
        makeRecord("acc-lower", {
          id: "acc-lower",
          name: "Lowercase Broker",
          accountType: "investment",
          currency: "VND",
          initialBalance: 123,
        }),
      ];

      const transactions = [
        makeRecord("tx-cash-out", {
          id: "tx-cash-out",
          source: "transfer",
          transferId: "tr-cash-to-inv",
          account: "Cash",
          currency: "VND",
          date: "2025-03-01",
          amount: -1000,
        }),
        makeRecord("tx-inv-in", {
          id: "tx-inv-in",
          source: "transfer",
          transferId: "tr-cash-to-inv",
          account: "Broker A",
          currency: "VND",
          date: "2025-03-01",
          amount: 1000,
        }),
        makeRecord("tx-inv-out", {
          id: "tx-inv-out",
          source: "transfer",
          transferId: "tr-inv-to-cash",
          account: "Broker A",
          currency: "VND",
          date: "2025-03-02",
          amount: -250.5,
        }),
        makeRecord("tx-cash-in", {
          id: "tx-cash-in",
          source: "transfer",
          transferId: "tr-inv-to-cash",
          account: "Cash",
          currency: "VND",
          date: "2025-03-02",
          amount: 250.5,
        }),
        // Excluded: Investment <-> Investment (2 live Investment legs)
        makeRecord("tx-inv-a", {
          id: "tx-inv-a",
          source: "transfer",
          transferId: "tr-inv-to-inv",
          account: "Broker A",
          currency: "VND",
          date: "2025-03-03",
          amount: -300,
        }),
        makeRecord("tx-inv-b", {
          id: "tx-inv-b",
          source: "transfer",
          transferId: "tr-inv-to-inv",
          account: "Broker B",
          currency: "VND",
          date: "2025-03-03",
          amount: 300,
        }),
        // Excluded: zero, NaN, Infinity, deleted, missing transferId
        makeRecord("tx-zero", {
          id: "tx-zero",
          source: "transfer",
          transferId: "tr-zero",
          account: "Broker A",
          currency: "VND",
          date: "2025-03-04",
          amount: 0,
        }),
        makeRecord("tx-nan", {
          id: "tx-nan",
          source: "transfer",
          transferId: "tr-nan",
          account: "Broker A",
          currency: "VND",
          date: "2025-03-05",
          amount: Number.NaN,
        }),
        makeRecord("tx-inf", {
          id: "tx-inf",
          source: "transfer",
          transferId: "tr-inf",
          account: "Broker A",
          currency: "VND",
          date: "2025-03-05",
          amount: Number.POSITIVE_INFINITY,
        }),
        makeRecord(
          "tx-deleted",
          {
            id: "tx-deleted",
            source: "transfer",
            transferId: "tr-del",
            account: "Broker A",
            currency: "VND",
            date: "2025-03-06",
            amount: 777,
          },
          true,
        ),
        makeRecord("tx-no-tr-id", {
          id: "tx-no-tr-id",
          source: "transfer",
          transferId: "",
          account: "Broker A",
          currency: "VND",
          date: "2025-03-06",
          amount: 55,
        }),
        // Non-transfer entries
        makeRecord("tx-adj", {
          id: "tx-adj",
          source: "balance_adjustment",
          account: "Broker A",
          currency: "VND",
          date: "2025-03-07",
          amount: 120,
          income: 120,
          expense: 0,
        }),
        makeRecord("tx-fee-fallback", {
          id: "tx-fee-fallback",
          source: "manual",
          account: "Broker A",
          currency: "VND",
          date: "2025-03-08",
          amount: -15,
        }),
        makeRecord("tx-cash-manual", {
          id: "tx-cash-manual",
          source: "manual",
          account: "Cash",
          currency: "VND",
          date: "2025-03-08",
          amount: 999,
          income: 999,
          expense: 0,
        }),
      ];

      const res = await projectInvestmentFlows(
        accounts,
        transactions,
        "2025-03-09T00:00:00.000Z",
      );

      expect(res.version).toBe(PROJECTION_VERSION);
      expect(res.generatedAt).toBe("2025-03-09T00:00:00.000Z");
      expect(res.flows).toHaveLength(2);
      expect(res.flows[0]).toEqual({
        legTxId: "tx-inv-in",
        transferId: "tr-cash-to-inv",
        direction: "in",
        amount: 1000,
        currency: "VND",
        date: "2025-03-01",
        accountId: "acc-inv-1",
        accountName: "Broker A",
        fingerprint:
          "39c5a1364b14070e0bd0376e34428e8232696ec84aa73d0f1344d70f1e730c34",
      });
      expect(res.flows[1]).toEqual({
        legTxId: "tx-inv-out",
        transferId: "tr-inv-to-cash",
        direction: "out",
        amount: 250.5,
        currency: "VND",
        date: "2025-03-02",
        accountId: "acc-inv-1",
        accountName: "Broker A",
        fingerprint:
          "62b6b4593d0005e512a8070f4e68282b49df76e933b0b157ab59630567aa3f5e",
      });
      expect(res.nonTransferTotals).toEqual([
        { currency: "VND", income: 120, expense: 15 },
      ]);
      expect(res.initialBalanceTotals).toEqual([
        { currency: "VND", amount: 500 },
      ]);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("non-canonical Investment accountType casing"),
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("uses last-wins by sorted nonEmptyId on duplicate account names and sums initial balances", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // Deliberately provide acc-2 before acc-1 to verify sorting order.
      const accounts = [
        makeRecord("acc-malformed", undefined),
        makeRecord("acc-2", {
          id: "acc-2",
          name: "Broker",
          accountType: "Investment",
          currency: "VND",
          initialBalance: 200,
        }),
        makeRecord("acc-1", {
          id: "acc-1",
          name: "Broker",
          accountType: "Investment",
          currency: "VND",
          initialBalance: 100,
        }),
      ];
      const transactions = [
        makeRecord("", null),
        makeRecord("", {
          id: "",
          source: "transfer",
          transferId: "tr-missing-id",
          account: "Broker",
          currency: "VND",
          date: "2025-03-01",
          amount: 100,
        }),
        makeRecord("tx-valid", {
          id: "tx-valid",
          source: "transfer",
          transferId: "tr-valid",
          account: "Broker",
          currency: "",
          date: "2025-03-02",
          amount: 300,
        }),
      ];

      const res = await projectInvestmentFlows(accounts, transactions);
      expect(res.flows).toHaveLength(1);
      expect(res.flows[0].legTxId).toBe("tx-valid");
      expect(res.flows[0].accountId).toBe("acc-2");
      expect(res.flows[0].currency).toBe("VND");
      expect(res.initialBalanceTotals).toEqual([
        { currency: "VND", amount: 300 },
      ]);
      expect(warnSpy).toHaveBeenCalledTimes(3);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("falls back to top-level rowId when data.id is absent or empty", async () => {
    const accounts = [
      makeRecord("acc-row-1", {
        name: "Broker",
        accountType: "Investment",
        currency: "USD",
        initialBalance: 50,
      }),
    ];
    const transactions = [
      makeRecord("tx-row-1", {
        source: "transfer",
        transferId: "tr-1",
        account: "Broker",
        date: "2025-05-01",
        amount: 200,
      }),
      makeRecord("tx-row-2", {
        id: "",
        source: "transfer",
        transferId: "tr-2",
        account: "Broker",
        date: "2025-05-01",
        amount: -50,
      }),
    ];

    const res = await projectInvestmentFlows(accounts, transactions);
    expect(res.flows.map((f) => [f.legTxId, f.accountId, f.currency])).toEqual([
      ["tx-row-1", "acc-row-1", "USD"],
      ["tx-row-2", "acc-row-1", "USD"],
    ]);
  });

  it("preserves legTxId and fingerprint on account rename and changes on amount, date, or currency edit", async () => {
    const makeTx = (account: string, currency: string, date: string, amount: number) =>
      makeRecord("tx-1", {
        id: "tx-1",
        source: "transfer",
        transferId: "tr-1",
        account,
        currency,
        date,
        amount,
      });

    const accBefore = makeRecord("acc-1", {
      id: "acc-1",
      name: "Broker Old",
      accountType: "Investment",
      currency: "USD",
      initialBalance: 100,
    });
    const accAfter = makeRecord("acc-1", {
      id: "acc-1",
      name: "Broker Renamed",
      accountType: "Investment",
      currency: "USD",
      initialBalance: 100,
    });

    const before = await projectInvestmentFlows(
      [accBefore],
      [makeTx("Broker Old", "USD", "2025-04-10", 420.5)],
    );
    const after = await projectInvestmentFlows(
      [accAfter],
      [makeTx("Broker Renamed", "USD", "2025-04-10", 420.5)],
    );

    expect(after.flows[0].legTxId).toBe(before.flows[0].legTxId);
    expect(after.flows[0].fingerprint).toBe(before.flows[0].fingerprint);
    expect(after.flows[0].accountName).toBe("Broker Renamed");

    const amtEdited = await projectInvestmentFlows(
      [accAfter],
      [makeTx("Broker Renamed", "USD", "2025-04-10", 421.0)],
    );
    const dateEdited = await projectInvestmentFlows(
      [accAfter],
      [makeTx("Broker Renamed", "USD", "2025-04-11", 420.5)],
    );
    const currEdited = await projectInvestmentFlows(
      [accAfter],
      [makeTx("Broker Renamed", "VND", "2025-04-10", 420.5)],
    );

    expect(amtEdited.flows[0].fingerprint).not.toBe(after.flows[0].fingerprint);
    expect(dateEdited.flows[0].fingerprint).not.toBe(after.flows[0].fingerprint);
    expect(currEdited.flows[0].fingerprint).not.toBe(after.flows[0].fingerprint);
  });

  it("sorts flows by (date, legTxId) and totals by currency ascending", async () => {
    const accounts = [
      makeRecord("acc-usd", {
        name: "Broker USD",
        accountType: "Investment",
        currency: "USD",
        initialBalance: 10,
      }),
      makeRecord("acc-eur", {
        name: "Broker EUR",
        accountType: "Investment",
        currency: "EUR",
        initialBalance: 20,
      }),
    ];
    const transactions = [
      makeRecord("tx-b", {
        source: "transfer",
        transferId: "tr-b",
        account: "Broker USD",
        date: "2025-03-01",
        amount: 10,
      }),
      makeRecord("tx-a", {
        source: "transfer",
        transferId: "tr-a",
        account: "Broker USD",
        date: "2025-03-01",
        amount: 20,
      }),
      makeRecord("tx-early", {
        source: "transfer",
        transferId: "tr-early",
        account: "Broker EUR",
        date: "2025-02-28",
        amount: 30,
      }),
      makeRecord("tx-nt-usd", {
        source: "manual",
        account: "Broker USD",
        date: "2025-03-01",
        income: 5,
      }),
      makeRecord("tx-nt-eur", {
        source: "manual",
        account: "Broker EUR",
        date: "2025-03-01",
        expense: 7,
      }),
    ];

    const res = await projectInvestmentFlows(accounts, transactions);
    expect(res.flows.map((f) => `${f.date}:${f.legTxId}`)).toEqual([
      "2025-02-28:tx-early",
      "2025-03-01:tx-a",
      "2025-03-01:tx-b",
    ]);
    expect(res.nonTransferTotals.map((t) => t.currency)).toEqual(["EUR", "USD"]);
    expect(res.initialBalanceTotals.map((t) => t.currency)).toEqual([
      "EUR",
      "USD",
    ]);
  });

  it("skips empty currency transactions and logs warning", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const accounts = [
        makeRecord("acc-no-cur", {
          name: "NoCur",
          accountType: "Investment",
          currency: "",
          initialBalance: 100,
        }),
      ];
      const transactions = [
        makeRecord("tx-1", {
          source: "transfer",
          transferId: "tr-1",
          account: "NoCur",
          currency: "",
          date: "2025-03-01",
          amount: 100,
        }),
        makeRecord("tx-2", {
          source: "manual",
          account: "NoCur",
          currency: "",
          date: "2025-03-01",
          income: 50,
        }),
      ];

      const res = await projectInvestmentFlows(accounts, transactions);
      expect(res.flows).toEqual([]);
      expect(res.nonTransferTotals).toEqual([]);
      expect(res.initialBalanceTotals).toEqual([]);
      expect(warnSpy).toHaveBeenCalledTimes(2);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("throws InvestmentFlowsError when qualifying flows exceed MAX_INVESTMENT_FLOWS", async () => {
    const accounts = [
      makeRecord("acc-1", {
        id: "acc-1",
        name: "Broker",
        accountType: "Investment",
        currency: "VND",
        initialBalance: 0,
      }),
    ];
    const transactions = Array.from(
      { length: MAX_INVESTMENT_FLOWS + 1 },
      (_, i) =>
        makeRecord(`tx-${i}`, {
          id: `tx-${i}`,
          source: "transfer",
          transferId: `tr-${i}`,
          account: "Broker",
          currency: "VND",
          date: "2025-03-01",
          amount: 100,
        }),
    );

    await expect(projectInvestmentFlows(accounts, transactions)).rejects.toThrow(
      InvestmentFlowsError,
    );
    await expect(projectInvestmentFlows(accounts, transactions)).rejects.toMatchObject(
      {
        code: "FLOWS_UNAVAILABLE",
        message: expect.stringContaining(`${MAX_INVESTMENT_FLOWS + 1}`),
      },
    );
  });

  it("falls back to signed amount in nonTransferTotals for balance_adjustment and debt_initialization", async () => {
    const accounts = [
      makeRecord("acc-1", {
        id: "acc-1",
        name: "Broker",
        accountType: "Investment",
        currency: "VND",
        initialBalance: 0,
      }),
    ];
    const transactions = [
      makeRecord("tx-adj-pos", {
        id: "tx-adj-pos",
        source: "balance_adjustment",
        account: "Broker",
        currency: "VND",
        date: "2025-03-01",
        income: 0,
        expense: 0,
        amount: 500,
      }),
      makeRecord("tx-debt-neg", {
        id: "tx-debt-neg",
        source: "debt_initialization",
        account: "Broker",
        currency: "VND",
        date: "2025-03-02",
        income: 0,
        expense: 0,
        amount: -250,
      }),
    ];

    const res = await projectInvestmentFlows(accounts, transactions);
    expect(res.nonTransferTotals).toEqual([
      { currency: "VND", income: 500, expense: 250 },
    ]);
  });
});
