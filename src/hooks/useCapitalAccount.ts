import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CapitalSummary, CapitalTransaction, CurrencyCode } from "../shared";
import {
  createCapitalTransaction,
  listCapitalTransactions,
} from "../services";
import {
  convertCurrency,
  getExchangeRate,
  isSupportedCurrency,
} from "../utils/currency";

export type CapitalSummaryRates = Partial<Record<string, number>>;

export const computeCapitalSummary = (
  txs: CapitalTransaction[],
  baseCurrency: CurrencyCode,
  ratesToBase: CapitalSummaryRates = {},
): CapitalSummary => {
  let totalPayIn = 0;
  let totalWithdraw = 0;
  let totalBuyDeduction = 0;
  let totalSellCredit = 0;
  let unconvertedCount = 0;

  for (const tx of txs) {
    if (tx.deleted || !Number.isFinite(tx.amount)) continue;

    let converted: number | null = null;
    if (tx.currency === baseCurrency) {
      converted = tx.amount;
    } else {
      const rate = ratesToBase[tx.currency];
      if (typeof rate === "number" && Number.isFinite(rate) && rate > 0) {
        converted = tx.amount * rate;
      }
    }

    if (converted === null || !Number.isFinite(converted)) {
      unconvertedCount += 1;
      continue;
    }

    switch (tx.type) {
      case "pay-in":
        totalPayIn += converted;
        break;
      case "withdraw":
        totalWithdraw += converted;
        break;
      case "buy-deduction":
        totalBuyDeduction += converted;
        break;
      case "sell-credit":
        totalSellCredit += converted;
        break;
    }
  }

  return {
    baseCurrency,
    totalPayIn,
    totalWithdraw,
    totalBuyDeduction,
    totalSellCredit,
    availableCapital:
      totalPayIn - totalWithdraw - totalBuyDeduction + totalSellCredit,
    totalInvested: totalBuyDeduction - totalSellCredit,
    netCapitalFlow: totalPayIn - totalWithdraw,
    unconvertedCount,
  };
};

export const useCapitalAccount = (baseCurrency: CurrencyCode) => {
  const [transactions, setTransactions] = useState<CapitalTransaction[]>([]);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [ratesState, setRatesState] = useState<{
    baseCurrency: CurrencyCode;
    rates: CapitalSummaryRates;
  }>({ baseCurrency, rates: {} });
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setIsLoading(true);
    setLoadError(null);
    try {
      const txs = await listCapitalTransactions();
      if (seq !== loadSeqRef.current) return;

      const distinctCurrencies = Array.from(
        new Set(
          txs
            .filter((tx) => !tx.deleted && tx.currency !== baseCurrency)
            .map((tx) => tx.currency),
        ),
      );
      const nextRates: CapitalSummaryRates = {};
      if (distinctCurrencies.length > 0) {
        const supported = distinctCurrencies.filter(
          (c): c is CurrencyCode => isSupportedCurrency(c),
        );
        const results = await Promise.allSettled(
          supported.map(async (curr) => ({
            curr,
            rate: await getExchangeRate(curr, baseCurrency),
          })),
        );
        if (seq !== loadSeqRef.current) return;
        for (const res of results) {
          if (res.status === "fulfilled") {
            const { curr, rate } = res.value;
            if (typeof rate === "number" && Number.isFinite(rate) && rate > 0) {
              nextRates[curr] = rate;
            }
          }
        }
      }

      setTransactions(txs);
      setHasLoaded(true);
      setRatesState({ baseCurrency, rates: nextRates });
    } catch (err) {
      if (seq === loadSeqRef.current) {
        setLoadError(
          err instanceof Error
            ? err.message
            : "Failed to load capital transactions",
        );
      }
      console.error("Failed to load capital transactions:", err);
    } finally {
      if (seq === loadSeqRef.current) {
        setIsLoading(false);
      }
    }
  }, [baseCurrency]);

  const activeRatesToBase = useMemo<CapitalSummaryRates>(
    () => (ratesState.baseCurrency === baseCurrency ? ratesState.rates : {}),
    [ratesState, baseCurrency],
  );

  const hasPendingCrossCurrency = useMemo(
    () =>
      transactions.some((tx) => !tx.deleted && tx.currency !== baseCurrency),
    [transactions, baseCurrency],
  );

  const isRatesLoading =
    !loadError &&
    hasPendingCrossCurrency &&
    (isLoading || ratesState.baseCurrency !== baseCurrency);

  const summary = useMemo(
    () =>
      hasLoaded
        ? computeCapitalSummary(transactions, baseCurrency, activeRatesToBase)
        : null,
    [hasLoaded, transactions, baseCurrency, activeRatesToBase],
  );

  const payIn = useCallback(
    async (amount: number, currency: CurrencyCode, date?: number, notes?: string) => {
      const now = Math.floor(Date.now() / 1000);
      const baseCurrencyAmount = await convertCurrency(amount, currency, baseCurrency);
      const tx: CapitalTransaction = {
        id: crypto.randomUUID(),
        type: "pay-in",
        amount,
        currency,
        baseCurrencyAmount,
        notes,
        source: "manual",
        date: date ?? now,
        createdAt: now,
        syncVersion: 0,
      };
      await createCapitalTransaction(tx);
      await load();
    },
    [baseCurrency, load],
  );

  const withdraw = useCallback(
    async (amount: number, currency: CurrencyCode, date?: number, notes?: string) => {
      const now = Math.floor(Date.now() / 1000);
      const baseCurrencyAmount = await convertCurrency(amount, currency, baseCurrency);
      const tx: CapitalTransaction = {
        id: crypto.randomUUID(),
        type: "withdraw",
        amount,
        currency,
        baseCurrencyAmount,
        notes,
        source: "manual",
        date: date ?? now,
        createdAt: now,
        syncVersion: 0,
      };
      await createCapitalTransaction(tx);
      await load();
    },
    [baseCurrency, load],
  );

  useEffect(() => {
    void load();
  }, [load]);

  return {
    summary,
    transactions,
    ratesToBase: activeRatesToBase,
    isLoading,
    isRatesLoading,
    loadError,
    payIn,
    withdraw,
    refresh: load,
  };
};
