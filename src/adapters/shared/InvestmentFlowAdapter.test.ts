import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { InvestmentFlowsError, type InvestmentFlowsResponse } from "../../shared";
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

const validPayload: InvestmentFlowsResponse = {
  version: 1,
  generatedAt: "2026-12-19T00:00:00Z",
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
      fingerprint: "abc123",
    },
  ],
  nonTransferTotals: [{ currency: "VND", income: 50000, expense: 10000 }],
  initialBalanceTotals: [{ currency: "VND", amount: 2000000 }],
};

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

describe("InvestmentFlowAdapter", () => {
  beforeEach(() => {
    resetServices();
  });

  it("fetches and returns valid version 1 payload with expected headers and URL", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValueOnce(mockJsonResponse(200, validPayload));

    const auth = makeAuth();
    const adapter = new InvestmentFlowAdapter(auth);
    const result = await adapter.fetchInvestmentFlows();

    expect(result).toEqual(validPayload);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:3000/api/v1/sync/fin-catch/linked/money-insight/investment-flows",
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          "X-App-Id": "fin-catch",
          "X-API-Key": "fc-key",
          Authorization: "Bearer token-1",
        },
      },
    );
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

  it("refreshes token once on 401 and retries successfully", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce(mockJsonResponse(401, { error: "expired" }))
      .mockResolvedValueOnce(mockJsonResponse(200, validPayload));

    let token = "expired-token";
    const auth: InvestmentFlowAuthProvider = {
      getSyncConfig: vi.fn(() => ({
        serverUrl: "http://localhost:3000",
        appId: "fin-catch",
        apiKey: "fc-key",
      })),
      getAccessToken: vi.fn(async () => token),
      refreshToken: vi.fn(async () => {
        token = "fresh-token";
      }),
    };

    const adapter = new InvestmentFlowAdapter(auth);
    const result = await adapter.fetchInvestmentFlows();

    expect(result).toEqual(validPayload);
    expect(auth.refreshToken).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe(
      "Bearer fresh-token",
    );
  });

  it("throws FLOWS_UNAUTHENTICATED if retry after 401 still returns 401", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce(mockJsonResponse(401, {}))
      .mockResolvedValueOnce(mockJsonResponse(401, {}));

    let token = "expired";
    const auth: InvestmentFlowAuthProvider = {
      getSyncConfig: () => ({
        serverUrl: "http://localhost:3000",
        appId: "fin-catch",
        apiKey: "fc-key",
      }),
      getAccessToken: async () => token,
      refreshToken: vi.fn(async () => {
        token = "still-bad";
      }),
    };

    const adapter = new InvestmentFlowAdapter(auth);
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_UNAUTHENTICATED",
      status: 401,
    });
    expect(auth.refreshToken).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("throws FLOWS_UNAUTHENTICATED if refreshToken rejects", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValueOnce(mockJsonResponse(401, {}));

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
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("throws FLOWS_UNAUTHENTICATED if re-read token after refresh is null", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValueOnce(mockJsonResponse(401, {}));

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

    const adapter = new InvestmentFlowAdapter(auth);
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_UNAUTHENTICATED",
      status: 401,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("throws FLOWS_FORBIDDEN on 403", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValueOnce(mockJsonResponse(403, { error: "denied" }));

    const adapter = new InvestmentFlowAdapter(makeAuth());
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_FORBIDDEN",
      status: 403,
    });
  });

  it("throws FLOWS_FORBIDDEN if retry after 401 returns 403", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce(mockJsonResponse(401, {}))
      .mockResolvedValueOnce(mockJsonResponse(403, {}));

    const adapter = new InvestmentFlowAdapter(makeAuth());
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_FORBIDDEN",
      status: 403,
    });
  });

  it("throws FLOWS_UNAVAILABLE on 500 or 422", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValueOnce(mockJsonResponse(500, { error: "boom" }));
    const adapter = new InvestmentFlowAdapter(makeAuth());
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_UNAVAILABLE",
      status: 500,
    });

    fetchMock.mockResolvedValueOnce(
      mockJsonResponse(422, { code: "TOO_MANY_FLOWS" }),
    );
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_UNAVAILABLE",
      status: 422,
    });
  });

  it("throws FLOWS_UNAVAILABLE on network failure", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));

    const adapter = new InvestmentFlowAdapter(makeAuth());
    await expect(adapter.fetchInvestmentFlows()).rejects.toBeInstanceOf(
      InvestmentFlowsError,
    );
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_UNAVAILABLE",
    });
  });

  it("throws FLOWS_UNAVAILABLE on malformed JSON", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected token");
      },
    } as unknown as Response);

    const adapter = new InvestmentFlowAdapter(makeAuth());
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_UNAVAILABLE",
    });
  });

  it("throws FLOWS_UNAVAILABLE on version mismatch or invalid shape", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    const adapter = new InvestmentFlowAdapter(makeAuth());

    fetchMock.mockResolvedValueOnce(
      mockJsonResponse(200, { ...validPayload, version: 2 }),
    );
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_UNAVAILABLE",
    });

    fetchMock.mockResolvedValueOnce(
      mockJsonResponse(200, {
        ...validPayload,
        flows: [{ ...validPayload.flows[0], amount: "100" }],
      }),
    );
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_UNAVAILABLE",
    });

    fetchMock.mockResolvedValueOnce(
      mockJsonResponse(200, {
        version: 1,
        generatedAt: "2026-12-19T00:00:00Z",
        flows: [],
        nonTransferTotals: [],
        // missing initialBalanceTotals
      }),
    );
    await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
      code: "FLOWS_UNAVAILABLE",
    });
  });

  it("rejects flows with non-positive amounts or invalid calendar dates as FLOWS_UNAVAILABLE", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    const adapter = new InvestmentFlowAdapter(makeAuth());

    for (const badFlow of [
      { ...validPayload.flows[0], amount: 0 },
      { ...validPayload.flows[0], amount: -500 },
      { ...validPayload.flows[0], date: "2025-02-30" },
      { ...validPayload.flows[0], date: "2025/03/01" },
    ]) {
      fetchMock.mockResolvedValueOnce(
        mockJsonResponse(200, { ...validPayload, flows: [badFlow] }),
      );
      await expect(adapter.fetchInvestmentFlows()).rejects.toMatchObject({
        code: "FLOWS_UNAVAILABLE",
      });
    }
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
