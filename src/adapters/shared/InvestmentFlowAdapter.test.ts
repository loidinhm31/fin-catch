import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import {
  LINKED_QUERY_ERROR_CODES,
  type LinkedQueryRequest,
  type LinkedQueryResponse,
  type LinkedRecord,
} from "@glean-hub/sync-client-types";
import { InvestmentFlowsError } from "../../shared";
import { computeFlowFingerprint } from "../../utils/mi-investment-flow-projector";
import {
  InvestmentFlowAdapter,
  type InvestmentFlowAuthProvider,
} from "./InvestmentFlowAdapter";

vi.mock("../web", () => ({
  IndexedDBCapitalAdapter: class {},
  IndexedDBCouponPaymentAdapter: class {},
  IndexedDBPortfolioAdapter: class {},
  IndexedDBPortfolioEntryAdapter: class {},
  IndexedDBSellTransactionAdapter: class {},
  IndexedDBSyncAdapter: class {},
  IndexedDBSyncStorage: class {},
  deleteCurrentDb: vi.fn(async () => {}),
  initDb: vi.fn(async () => {}),
}));
vi.mock("../../components/templates", () => ({
  AppShell: () => null,
}));
vi.mock("../../components/atoms", () => ({
  SyncToast: () => null,
}));
vi.mock("../../contexts", () => ({
  DialogProvider: ({ children }: { children: ReactNode }) => children,
  ThemeProvider: ({ children }: { children: ReactNode }) => children,
  SyncToastProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../hooks/useAutoSync", () => ({
  useAutoSync: vi.fn(),
}));
vi.mock("../../hooks/useSyncToast", () => ({
  useSyncToast: () => ({
    handleSyncStart: vi.fn(),
    handleSyncResult: vi.fn(),
  }),
}));

import { FinCatchApp } from "../../embed/FinCatchApp";
import {
  getAllServices,
  getInvestmentFlowService,
  resetServices,
  setAuthService,
  setCapitalService,
  setCouponPaymentService,
  setDataService,
  setInvestmentFlowService,
  setPortfolioEntryService,
  setPortfolioService,
  setSellTransactionService,
  setSyncService,
} from "../factory";

const QUERY_URL =
  "http://localhost:3000/api/v1/sync/fin-catch/linked/money-insight/query";
const PAGE_TS = "2026-12-21T04:00:00.000Z";

function makeLinkedRecord(
  rowId: string,
  data: LinkedRecord["data"],
  overrides?: Partial<LinkedRecord>,
): LinkedRecord {
  return {
    rowId,
    data,
    version: 1,
    syncedAt: PAGE_TS,
    deleted: false,
    isOwned: true,
    ...overrides,
  };
}

function makeQueryResponse(
  records: LinkedRecord[],
  overrides?: Partial<LinkedQueryResponse>,
): LinkedQueryResponse {
  return {
    policyVersion: 1,
    sourceSchemaVersion: 2,
    serverTimestamp: PAGE_TS,
    records,
    hasMore: false,
    resyncRequired: false,
    ...overrides,
  };
}

const sampleAccount = makeLinkedRecord("acc-1", {
  name: "Brokerage",
  accountType: "Investment",
  currency: "VND",
  initialBalance: 2000000,
});

const sampleTransferTx = makeLinkedRecord("leg-1", {
  source: "transfer",
  transferId: "tr-1",
  account: "Brokerage",
  currency: "VND",
  date: "2025-03-01",
  amount: 1000000,
});

const sampleManualTx = makeLinkedRecord("tx-nt-1", {
  source: "manual",
  account: "Brokerage",
  currency: "VND",
  date: "2025-03-02",
  income: 50000,
  expense: 10000,
});

function parseBody(init?: RequestInit): LinkedQueryRequest {
  return JSON.parse(String(init?.body ?? "{}")) as LinkedQueryRequest;
}

function makeAuth(
  overrides?: Partial<{
    accessToken: string | null;
    refreshToken: () => Promise<void>;
    serverUrl: string;
  }>,
): InvestmentFlowAuthProvider {
  const tokenBox = {
    value:
      overrides && "accessToken" in overrides
        ? (overrides.accessToken ?? null)
        : "token-1",
  };
  return {
    getSyncConfig: vi.fn(() => ({
      serverUrl: overrides?.serverUrl ?? "http://localhost:3000/",
      appId: "fin-catch",
      apiKey: "fc-key",
    })),
    getAccessToken: vi.fn(async () => tokenBox.value),
    refreshToken:
      overrides?.refreshToken ??
      vi.fn(async () => {
        tokenBox.value = "token-2";
      }),
  };
}

function mockJsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function mockByTable(
  handlers: Record<string, (req: LinkedQueryRequest, init?: RequestInit) => Response | Promise<Response>>,
) {
  const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    const req = parseBody(init);
    const handler = handlers[req.table];
    if (!handler) {
      throw new Error(`Unexpected table query: ${req.table}`);
    }
    return handler(req, init);
  });
  return fetchMock;
}

describe("InvestmentFlowAdapter", () => {
  beforeEach(() => {
    resetServices();
  });

  it("queries accounts and transactions in parallel snapshot mode without selecting id and projects flows", async () => {
    const fetchMock = mockByTable({
      accounts: () => mockJsonResponse(200, makeQueryResponse([sampleAccount])),
      transactions: () =>
        mockJsonResponse(
          200,
          makeQueryResponse([sampleTransferTx, sampleManualTx]),
        ),
    });

    const adapter = new InvestmentFlowAdapter(makeAuth());
    const result = await adapter.fetchInvestmentFlows();
    const expectedFp = await computeFlowFingerprint(
      "in",
      1000000,
      "VND",
      "2025-03-01",
    );

    expect(result).toEqual({
      version: 1,
      generatedAt: PAGE_TS,
      flows: [
        {
          legTxId: "leg-1",
          transferId: "tr-1",
          direction: "in",
          amount: 1000000,
          currency: "VND",
          date: "2025-03-01",
          accountId: "acc-1",
          accountName: "Brokerage",
          fingerprint: expectedFp,
        },
      ],
      nonTransferTotals: [{ currency: "VND", income: 50000, expense: 10000 }],
      initialBalanceTotals: [{ currency: "VND", amount: 2000000 }],
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetchMock.mock.calls) {
      expect(url).toBe(QUERY_URL);
      expect(init.method).toBe("POST");
      expect(init.headers).toEqual({
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-App-Id": "fin-catch",
        "X-API-Key": "fc-key",
        Authorization: "Bearer token-1",
      });
    }

    const bodies = fetchMock.mock.calls.map(([, init]) => parseBody(init));
    const accReq = bodies.find((b) => b.table === "accounts");
    const txReq = bodies.find((b) => b.table === "transactions");

    expect(accReq).toEqual({
      table: "accounts",
      mode: "snapshot",
      select: ["name", "accountType", "currency", "initialBalance"],
      limit: 500,
    });
    expect(txReq).toEqual({
      table: "transactions",
      mode: "snapshot",
      select: [
        "source",
        "transferId",
        "account",
        "currency",
        "date",
        "amount",
        "income",
        "expense",
      ],
      limit: 1000,
    });
    expect(accReq?.select).not.toContain("id");
    expect(txReq?.select).not.toContain("id");
  });

  it("paginates opaque nextCursor across multiple pages and keeps page-1 serverTimestamp", async () => {
    const accountPage2 = makeLinkedRecord("acc-2", {
      name: "Brokerage 2",
      accountType: "Investment",
      currency: "USD",
      initialBalance: 100,
    });
    const txPage2 = makeLinkedRecord("leg-2", {
      source: "transfer",
      transferId: "tr-2",
      account: "Brokerage 2",
      currency: "USD",
      date: "2025-03-03",
      amount: -50,
    });

    const seenAccountCursors: Array<string | null | undefined> = [];
    const seenTxCursors: Array<string | null | undefined> = [];

    mockByTable({
      accounts: (req) => {
        seenAccountCursors.push(req.cursor);
        if (!req.cursor) {
          return mockJsonResponse(
            200,
            makeQueryResponse([sampleAccount], {
              serverTimestamp: "2026-12-21T04:01:00.000Z",
              hasMore: true,
              nextCursor: "opaque-acc-c1",
            }),
          );
        }
        return mockJsonResponse(
          200,
          makeQueryResponse([accountPage2], {
            serverTimestamp: "2026-12-21T04:05:00.000Z",
            hasMore: false,
          }),
        );
      },
      transactions: (req) => {
        seenTxCursors.push(req.cursor);
        if (!req.cursor) {
          return mockJsonResponse(
            200,
            makeQueryResponse([sampleTransferTx], {
              hasMore: true,
              nextCursor: "opaque-tx-c1",
            }),
          );
        }
        return mockJsonResponse(
          200,
          makeQueryResponse([txPage2], { hasMore: false }),
        );
      },
    });

    const adapter = new InvestmentFlowAdapter(makeAuth());
    const result = await adapter.fetchInvestmentFlows();

    expect(seenAccountCursors).toEqual([undefined, "opaque-acc-c1"]);
    expect(seenTxCursors).toEqual([undefined, "opaque-tx-c1"]);
    expect(result.generatedAt).toBe("2026-12-21T04:01:00.000Z");
    expect(result.flows.map((f) => f.legTxId)).toEqual(["leg-1", "leg-2"]);
    expect(result.initialBalanceTotals).toEqual([
      { currency: "USD", amount: 100 },
      { currency: "VND", amount: 2000000 },
    ]);
  });

  it("throws FLOWS_UNAVAILABLE when hasMore is true with missing or repeated cursor", async () => {
    mockByTable({
      accounts: () =>
        mockJsonResponse(
          200,
          makeQueryResponse([], { hasMore: true, nextCursor: null }),
        ),
      transactions: () => mockJsonResponse(200, makeQueryResponse([])),
    });
    const adapter = new InvestmentFlowAdapter(makeAuth());
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_UNAVAILABLE",
      message: expect.stringMatching(/without a cursor/i),
    });

    mockByTable({
      accounts: () =>
        mockJsonResponse(
          200,
          makeQueryResponse([], { hasMore: true, nextCursor: "same-cursor" }),
        ),
      transactions: () => mockJsonResponse(200, makeQueryResponse([])),
    });
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_UNAVAILABLE",
      message: expect.stringMatching(/repeated cursor/i),
    });
  });

  it("throws FLOWS_UNAUTHENTICATED without calling fetch when token is missing", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    const adapter = new InvestmentFlowAdapter(makeAuth({ accessToken: null }));

    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      name: "InvestmentFlowsError",
      code: "FLOWS_UNAUTHENTICATED",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("coalesces dual concurrent 401 responses onto a single refreshToken() call", async () => {
    let token = "expired-token";
    let releaseFirst401s!: () => void;
    const bothArrived = new Promise<void>((resolve) => {
      let arrived = 0;
      releaseFirst401s = () => {
        arrived += 1;
        if (arrived === 2) resolve();
      };
    });

    const refreshToken = vi.fn(async () => {
      await Promise.resolve();
      token = "fresh-token";
    });
    const auth: InvestmentFlowAuthProvider = {
      getSyncConfig: vi.fn(() => ({
        serverUrl: "http://localhost:3000",
        appId: "fin-catch",
        apiKey: "fc-key",
      })),
      getAccessToken: vi.fn(async () => token),
      refreshToken,
    };

    const fetchMock = mockByTable({
      accounts: async (_req, init) => {
        const authHeader = (init?.headers as Record<string, string>)
          .Authorization;
        if (authHeader === "Bearer expired-token") {
          releaseFirst401s();
          await bothArrived;
          return mockJsonResponse(401, { error: "expired" });
        }
        return mockJsonResponse(200, makeQueryResponse([sampleAccount]));
      },
      transactions: async (_req, init) => {
        const authHeader = (init?.headers as Record<string, string>)
          .Authorization;
        if (authHeader === "Bearer expired-token") {
          releaseFirst401s();
          await bothArrived;
          return mockJsonResponse(401, { error: "expired" });
        }
        return mockJsonResponse(200, makeQueryResponse([sampleTransferTx]));
      },
    });

    const adapter = new InvestmentFlowAdapter(auth);
    const result = await adapter.fetchInvestmentFlows();

    expect(result.flows).toHaveLength(1);
    expect(refreshToken).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const retryHeaders = fetchMock.mock.calls
      .slice(2)
      .map(([, init]) => (init.headers as Record<string, string>).Authorization);
    expect(retryHeaders).toEqual(["Bearer fresh-token", "Bearer fresh-token"]);
  });

  it("throws FLOWS_UNAUTHENTICATED if retry after 401 still returns 401", async () => {
    const refreshToken = vi.fn(async () => {
      token = "still-bad";
    });
    let token = "expired";
    const auth: InvestmentFlowAuthProvider = {
      getSyncConfig: () => ({
        serverUrl: "http://localhost:3000",
        appId: "fin-catch",
        apiKey: "fc-key",
      }),
      getAccessToken: async () => token,
      refreshToken,
    };

    mockByTable({
      accounts: () => mockJsonResponse(401, {}),
      transactions: () => mockJsonResponse(401, {}),
    });

    const adapter = new InvestmentFlowAdapter(auth);
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_UNAUTHENTICATED",
      status: 401,
    });
    expect(refreshToken).toHaveBeenCalledTimes(1);
  });

  it("throws FLOWS_UNAUTHENTICATED if refreshToken rejects", async () => {
    mockByTable({
      accounts: () => mockJsonResponse(401, {}),
      transactions: () => mockJsonResponse(200, makeQueryResponse([])),
    });

    const auth = makeAuth({
      refreshToken: vi.fn(async () => {
        throw new Error("refresh failed");
      }),
    });

    const adapter = new InvestmentFlowAdapter(auth);
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_UNAUTHENTICATED",
      status: 401,
    });
  });

  it("throws FLOWS_UNAUTHENTICATED if re-read token after refresh is null", async () => {
    let token: string | null = "old-token";
    const auth: InvestmentFlowAuthProvider = {
      getSyncConfig: () => ({
        serverUrl: "http://localhost:3000",
        appId: "fin-catch",
        apiKey: "fc-key",
      }),
      getAccessToken: async () => token,
      refreshToken: vi.fn(async () => {
        token = null;
      }),
    };

    mockByTable({
      accounts: () => mockJsonResponse(401, {}),
      transactions: () => mockJsonResponse(200, makeQueryResponse([])),
    });

    const adapter = new InvestmentFlowAdapter(auth);
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_UNAUTHENTICATED",
      status: 401,
    });
  });

  it.each([
    [LINKED_QUERY_ERROR_CODES.SOURCE_ACCESS_DENIED, "FLOWS_FORBIDDEN"],
    [LINKED_QUERY_ERROR_CODES.GRANT_MISSING, "FLOWS_GRANT_REQUIRED"],
    [LINKED_QUERY_ERROR_CODES.GRANT_PENDING, "FLOWS_GRANT_REQUIRED"],
    [LINKED_QUERY_ERROR_CODES.GRANT_REVOKED, "FLOWS_GRANT_REVOKED"],
    [LINKED_QUERY_ERROR_CODES.GRANT_EXPIRED, "FLOWS_GRANT_EXPIRED"],
  ] as const)("maps 403 %s to %s", async (serverCode, expectedCode) => {
    mockByTable({
      accounts: () =>
        mockJsonResponse(403, { error: "denied", code: serverCode }),
      transactions: () => mockJsonResponse(200, makeQueryResponse([])),
    });

    const adapter = new InvestmentFlowAdapter(makeAuth());
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: expectedCode,
      status: 403,
    });
  });

  it("maps unknown or non-JSON 403 to FLOWS_FORBIDDEN", async () => {
    mockByTable({
      accounts: () =>
        ({
          ok: false,
          status: 403,
          json: async () => {
            throw new SyntaxError("not json");
          },
        }) as unknown as Response,
      transactions: () => mockJsonResponse(200, makeQueryResponse([])),
    });

    const adapter = new InvestmentFlowAdapter(makeAuth());
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_FORBIDDEN",
      status: 403,
    });
  });

  it("preserves mapped 403 error code if retry after 401 returns 403", async () => {
    mockByTable({
      accounts: (_req, init) => {
        const authHeader = (init?.headers as Record<string, string>)
          .Authorization;
        if (authHeader === "Bearer token-1") {
          return mockJsonResponse(401, {});
        }
        return mockJsonResponse(403, {
          error: "revoked",
          code: LINKED_QUERY_ERROR_CODES.GRANT_REVOKED,
        });
      },
      transactions: () => mockJsonResponse(200, makeQueryResponse([])),
    });

    const adapter = new InvestmentFlowAdapter(makeAuth());
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_GRANT_REVOKED",
      status: 403,
    });
  });

  it.each([
    LINKED_QUERY_ERROR_CODES.TOO_MANY_ROWS,
    LINKED_QUERY_ERROR_CODES.SEMI_JOIN_TOO_LARGE,
    LINKED_QUERY_ERROR_CODES.ROW_TOO_LARGE,
  ])("maps 422 %s to FLOWS_UNAVAILABLE with descriptive message", async (code) => {
    mockByTable({
      accounts: () => mockJsonResponse(422, { error: "limit", code }),
      transactions: () => mockJsonResponse(200, makeQueryResponse([])),
    });

    const adapter = new InvestmentFlowAdapter(makeAuth());
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_UNAVAILABLE",
      status: 422,
      message: expect.stringContaining(code),
    });
  });

  it("throws FLOWS_UNAVAILABLE on 500 and network failure", async () => {
    mockByTable({
      accounts: () => mockJsonResponse(500, { error: "boom" }),
      transactions: () => mockJsonResponse(200, makeQueryResponse([])),
    });
    const adapter = new InvestmentFlowAdapter(makeAuth());
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_UNAVAILABLE",
      status: 500,
    });

    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(adapter.fetchInvestmentFlows()).rejects.toBeInstanceOf(
      InvestmentFlowsError,
    );
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_UNAVAILABLE",
    });
  });

  it("throws FLOWS_UNAVAILABLE on malformed JSON or invalid LinkedQueryResponse shape", async () => {
    mockByTable({
      accounts: () =>
        ({
          ok: true,
          status: 200,
          json: async () => {
            throw new SyntaxError("Unexpected token");
          },
        }) as unknown as Response,
      transactions: () => mockJsonResponse(200, makeQueryResponse([])),
    });

    const adapter = new InvestmentFlowAdapter(makeAuth());
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_UNAVAILABLE",
    });

    mockByTable({
      accounts: () => mockJsonResponse(200, { records: [] }),
      transactions: () => mockJsonResponse(200, makeQueryResponse([])),
    });
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_UNAVAILABLE",
    });
  });

  it("rejects projected flows with invalid calendar dates as FLOWS_UNAVAILABLE", async () => {
    const badDateTx = makeLinkedRecord("leg-bad-date", {
      source: "transfer",
      transferId: "tr-bad",
      account: "Brokerage",
      currency: "VND",
      date: "2025-02-30",
      amount: 100,
    });
    mockByTable({
      accounts: () => mockJsonResponse(200, makeQueryResponse([sampleAccount])),
      transactions: () => mockJsonResponse(200, makeQueryResponse([badDateTx])),
    });

    const adapter = new InvestmentFlowAdapter(makeAuth());
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_UNAVAILABLE",
      message: expect.stringMatching(/failed validation/i),
    });
  });

  it("wires into ServiceFactory and getAllServices()", () => {
    expect(() => getInvestmentFlowService()).toThrow(
      "InvestmentFlowService not initialized",
    );

    const adapter = new InvestmentFlowAdapter(makeAuth());
    const stub = {} as never;
    setPortfolioService(stub);
    setPortfolioEntryService(stub);
    setCouponPaymentService(stub);
    setDataService(stub);
    setAuthService(stub);
    setSyncService(stub);
    setSellTransactionService(stub);
    setCapitalService(stub);
    setInvestmentFlowService(adapter);

    expect(getInvestmentFlowService()).toBe(adapter);
    expect(getAllServices().investmentFlow).toBe(adapter);
  });

  it("registers InvestmentFlowAdapter in ServiceFactory when FinCatchApp mounts", async () => {
    expect(() => getInvestmentFlowService()).toThrow(
      "InvestmentFlowService not initialized",
    );

    render(createElement(FinCatchApp, { useRouter: false }));

    await waitFor(() => {
      expect(getInvestmentFlowService()).toBeInstanceOf(InvestmentFlowAdapter);
    });
    expect(getAllServices().investmentFlow).toBeInstanceOf(
      InvestmentFlowAdapter,
    );
  });
});
