import type { FlowsSummary } from "../hooks/useCapitalImport";
import type {
  BondCouponPayment,
  CapitalTransaction,
  CurrencyCode,
  InvestmentFlow,
  SellTransaction,
} from "../shared";
import { isSupportedCurrency } from "./currency";

export type RatesToBaseMap = Partial<Record<string, number>>;

export interface CurrencyReconciliationSummary {
  currency: string;
  isSupported: boolean;
  hasRate: boolean;
  miTransferNet: number;
  fcImportedLinkedNet: number;
  fcManualOnlyNet: number;
  linkedVariance: number;
  hasCrossCurrencyLink: boolean;
  isMatched: boolean;
  initialBalance: number;
  miNonTransferIncome: number;
  miNonTransferExpense: number;
  miNonTransferNet: number;
  fcRealizedGainLoss: number;
  fcCouponPayments: number;
}

export interface CapitalReconciliationSummary {
  baseCurrency: CurrencyCode;
  byCurrency: CurrencyReconciliationSummary[];
  miTransferNetBase: number;
  fcImportedLinkedNetBase: number;
  fcManualOnlyNetBase: number;
  linkedVarianceBase: number;
  fxDriftBase: number;
  hasFxDrift: boolean;
  hasCrossCurrencyLink: boolean;
  hasUnconvertedTransfers: boolean;
  isMatchedBase: boolean;
  initialBalanceTotalBase: number;
  hasInitialBalance: boolean;
  miNonTransferNetBase: number;
  fcRealizedGainLossBase: number;
  fcCouponPaymentsBase: number;
  fcTotalRealizedReturnsBase: number;
  hasNonZeroCoupons: boolean;
  hasUnconvertedReturns: boolean;
  gainGapBase: number;
  unsupportedCurrencies: string[];
  missingRateCurrencies: string[];
}

export interface CapitalReconciliationInput {
  flowsSummary: Pick<
    FlowsSummary,
    "flows" | "nonTransferTotals" | "initialBalanceTotals"
  >;
  capitalTransactions: CapitalTransaction[];
  sellTransactions: SellTransaction[];
  couponPayments: BondCouponPayment[];
  baseCurrency: CurrencyCode;
  ratesToBase?: RatesToBaseMap;
  roundingEpsilon?: number;
}

const ZERO_DECIMAL_CURRENCIES = new Set(["VND", "JPY", "KRW"]);
const NATIVE_EPSILON = 1e-6;

function epsilonForCurrency(currency: string, override?: number): number {
  if (override !== undefined) return override;
  return ZERO_DECIMAL_CURRENCIES.has(currency) ? 1 : 0.01;
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isCapitalFlowRow(row: CapitalTransaction): boolean {
  return row.type === "pay-in" || row.type === "withdraw";
}

function isManualOnlyRow(row: CapitalTransaction): boolean {
  return (!row.source || row.source === "manual") && !row.sourceRef;
}

function signedFlowAmount(flow: InvestmentFlow): number {
  return flow.direction === "in" ? flow.amount : -flow.amount;
}

function signedRowAmount(row: CapitalTransaction): number {
  return row.type === "pay-in" ? row.amount : -row.amount;
}

function signedRowBaseAmount(row: CapitalTransaction): number {
  return row.type === "pay-in"
    ? row.baseCurrencyAmount
    : -row.baseCurrencyAmount;
}

/**
 * Collect all distinct currencies appearing in reconciliation inputs
 * (excluding baseCurrency), useful for fetching FX rates once.
 */
export function collectReconciliationCurrencies(
  input: Omit<CapitalReconciliationInput, "ratesToBase" | "roundingEpsilon">,
): string[] {
  const set = new Set<string>();
  const add = (currency: string) => {
    if (currency && currency !== input.baseCurrency) {
      set.add(currency);
    }
  };

  for (const flow of input.flowsSummary.flows) add(flow.currency);
  for (const nt of input.flowsSummary.nonTransferTotals) add(nt.currency);
  for (const ib of input.flowsSummary.initialBalanceTotals) add(ib.currency);
  for (const row of input.capitalTransactions) {
    if (!row.deleted && isCapitalFlowRow(row)) add(row.currency);
  }
  for (const sell of input.sellTransactions) {
    if (!sell.deleted) add(sell.currency);
  }
  for (const coupon of input.couponPayments) {
    if (!coupon.deleted) add(coupon.currency);
  }

  return Array.from(set).sort();
}

function emptyBucket(
  currency: string,
  baseCurrency: CurrencyCode,
  ratesToBase: RatesToBaseMap,
): CurrencyReconciliationSummary {
  const isSupported = isSupportedCurrency(currency);
  const hasRate =
    currency === baseCurrency || isPositiveFinite(ratesToBase[currency]);
  return {
    currency,
    isSupported,
    hasRate,
    miTransferNet: 0,
    fcImportedLinkedNet: 0,
    fcManualOnlyNet: 0,
    linkedVariance: 0,
    hasCrossCurrencyLink: false,
    isMatched: true,
    initialBalance: 0,
    miNonTransferIncome: 0,
    miNonTransferExpense: 0,
    miNonTransferNet: 0,
    fcRealizedGainLoss: 0,
    fcCouponPayments: 0,
  };
}

/**
 * Pure reconciliation & gain/loss summary across Money Insight flows,
 * fin-catch capital rows, realized sell P&L, and bond coupon payments.
 * Performs no I/O and never throws on unsupported or missing-rate currencies.
 */
export function computeCapitalReconciliationSummary(
  input: CapitalReconciliationInput,
): CapitalReconciliationSummary {
  const {
    flowsSummary,
    capitalTransactions,
    sellTransactions,
    couponPayments,
    baseCurrency,
    ratesToBase = {},
    roundingEpsilon,
  } = input;

  const baseEpsilon = epsilonForCurrency(baseCurrency, roundingEpsilon);
  const bucketMap = new Map<string, CurrencyReconciliationSummary>();
  const unsupportedSet = new Set<string>();
  const missingRateSet = new Set<string>();

  const getBucket = (currency: string): CurrencyReconciliationSummary => {
    let bucket = bucketMap.get(currency);
    if (!bucket) {
      bucket = emptyBucket(currency, baseCurrency, ratesToBase);
      bucketMap.set(currency, bucket);
      if (!bucket.isSupported) {
        unsupportedSet.add(currency);
      } else if (!bucket.hasRate) {
        missingRateSet.add(currency);
      }
    }
    return bucket;
  };

  const toBase = (amount: number, currency: string): number | null => {
    if (currency === baseCurrency) return amount;
    if (!isSupportedCurrency(currency)) return null;
    const rate = ratesToBase[currency];
    if (!isPositiveFinite(rate)) return null;
    return amount * rate;
  };

  let miTransferNetBase = 0;
  let fcImportedLinkedNetBase = 0;
  let fcManualOnlyNetBase = 0;
  let linkedVarianceBase = 0;
  let fxDriftBase = 0;
  let hasCrossCurrencyLink = false;
  let hasUnconvertedTransfers = false;
  let initialBalanceTotalBase = 0;
  let hasInitialBalance = false;
  let miNonTransferNetBase = 0;
  let fcRealizedGainLossBase = 0;
  let fcCouponPaymentsBase = 0;
  let hasNonZeroCoupons = false;
  let hasUnconvertedReturns = false;

  // 1. MI Investment transfer flows
  for (const flow of flowsSummary.flows) {
    if (!Number.isFinite(flow.amount)) continue;
    const signed = signedFlowAmount(flow);
    const bucket = getBucket(flow.currency);
    bucket.miTransferNet += signed;

    const converted = toBase(signed, flow.currency);
    if (converted === null) {
      hasUnconvertedTransfers = true;
    } else {
      miTransferNetBase += converted;
    }
  }

  // 2. FC capital transactions (pay-in / withdraw only)
  const importedRowsBySourceRef = new Map<string, CapitalTransaction[]>();
  for (const row of capitalTransactions) {
    if (row.deleted || !isCapitalFlowRow(row)) continue;
    if (!Number.isFinite(row.amount)) continue;

    const signed = signedRowAmount(row);
    const hasFiniteBase = Number.isFinite(row.baseCurrencyAmount);
    const bucket = getBucket(row.currency);

    if (isManualOnlyRow(row)) {
      bucket.fcManualOnlyNet += signed;
      const converted = toBase(signed, row.currency);
      if (converted !== null) {
        fcManualOnlyNetBase += converted;
      } else if (hasFiniteBase) {
        fcManualOnlyNetBase += signedRowBaseAmount(row);
      }
      continue;
    }

    // Imported or linked row
    bucket.fcImportedLinkedNet += signed;

    if (!hasFiniteBase) {
      hasUnconvertedTransfers = true;
    } else {
      const signedBaseStored = signedRowBaseAmount(row);
      fcImportedLinkedNetBase += signedBaseStored;

      const currentBase = toBase(signed, row.currency);
      if (currentBase === null) {
        hasUnconvertedTransfers = true;
      } else {
        fxDriftBase += signedBaseStored - currentBase;
      }
    }

    if (row.sourceRef) {
      const list = importedRowsBySourceRef.get(row.sourceRef);
      if (list) {
        list.push(row);
      } else {
        importedRowsBySourceRef.set(row.sourceRef, [row]);
      }
    }
  }

  // 3. Linked variance (only for unambiguous 1-to-1 sourceRef matches)
  for (const flow of flowsSummary.flows) {
    if (!Number.isFinite(flow.amount)) continue;
    const matched = importedRowsBySourceRef.get(flow.legTxId);
    if (!matched || matched.length !== 1) continue;

    const row = matched[0];
    if (!Number.isFinite(row.amount)) continue;
    const flowSigned = signedFlowAmount(flow);
    const rowSigned = signedRowAmount(row);

    if (row.currency === flow.currency) {
      const bucket = getBucket(flow.currency);
      bucket.linkedVariance += rowSigned - flowSigned;
    } else {
      hasCrossCurrencyLink = true;
      getBucket(flow.currency).hasCrossCurrencyLink = true;
      getBucket(row.currency).hasCrossCurrencyLink = true;
    }

    const rowCurrentBase = toBase(rowSigned, row.currency);
    const flowCurrentBase = toBase(flowSigned, flow.currency);
    if (rowCurrentBase !== null && flowCurrentBase !== null) {
      linkedVarianceBase += rowCurrentBase - flowCurrentBase;
    } else {
      hasUnconvertedTransfers = true;
    }
  }

  // 4. MI Initial Balance totals (kept strictly separate from transfer & non-transfer)
  for (const ib of flowsSummary.initialBalanceTotals) {
    if (!Number.isFinite(ib.amount)) continue;
    if (Math.abs(ib.amount) > NATIVE_EPSILON) {
      hasInitialBalance = true;
    }
    const bucket = getBucket(ib.currency);
    bucket.initialBalance += ib.amount;
    const converted = toBase(ib.amount, ib.currency);
    if (converted !== null) {
      initialBalanceTotalBase += converted;
    }
  }

  // 5. MI non-transfer totals (income - expense; includes balance_adjustment)
  for (const nt of flowsSummary.nonTransferTotals) {
    const income = Number.isFinite(nt.income) ? nt.income : 0;
    const expense = Number.isFinite(nt.expense) ? nt.expense : 0;
    const net = income - expense;
    const bucket = getBucket(nt.currency);
    bucket.miNonTransferIncome += income;
    bucket.miNonTransferExpense += expense;
    bucket.miNonTransferNet += net;

    const converted = toBase(net, nt.currency);
    if (converted === null) {
      if (Math.abs(net) > NATIVE_EPSILON) {
        hasUnconvertedReturns = true;
      }
    } else {
      miNonTransferNetBase += converted;
    }
  }

  // 6. FC realized sell P&L
  for (const sell of sellTransactions) {
    if (sell.deleted || !Number.isFinite(sell.realizedGainLoss)) continue;
    const bucket = getBucket(sell.currency);
    bucket.fcRealizedGainLoss += sell.realizedGainLoss;

    const converted = toBase(sell.realizedGainLoss, sell.currency);
    if (converted === null) {
      if (Math.abs(sell.realizedGainLoss) > NATIVE_EPSILON) {
        hasUnconvertedReturns = true;
      }
    } else {
      fcRealizedGainLossBase += converted;
    }
  }

  // 7. FC bond coupon payments
  for (const coupon of couponPayments) {
    if (coupon.deleted || !Number.isFinite(coupon.amount)) continue;
    if (Math.abs(coupon.amount) > NATIVE_EPSILON) {
      hasNonZeroCoupons = true;
    }
    const bucket = getBucket(coupon.currency);
    bucket.fcCouponPayments += coupon.amount;

    const converted = toBase(coupon.amount, coupon.currency);
    if (converted === null) {
      if (Math.abs(coupon.amount) > NATIVE_EPSILON) {
        hasUnconvertedReturns = true;
      }
    } else {
      fcCouponPaymentsBase += converted;
    }
  }

  // Finalize per-currency match flags
  const byCurrency = Array.from(bucketMap.values())
    .map((bucket) => {
      const eps = epsilonForCurrency(bucket.currency);
      const isMatched =
        Math.abs(
          bucket.miTransferNet +
            bucket.linkedVariance -
            bucket.fcImportedLinkedNet,
        ) <= eps;
      return {
        ...bucket,
        isMatched,
      };
    })
    .sort((a, b) => a.currency.localeCompare(b.currency));

  const hasFxDrift = Math.abs(fxDriftBase) > baseEpsilon;
  const isMatchedBase =
    !hasUnconvertedTransfers &&
    Math.abs(
      miTransferNetBase +
        linkedVarianceBase +
        fxDriftBase -
        fcImportedLinkedNetBase,
    ) <= baseEpsilon;

  const fcTotalRealizedReturnsBase =
    fcRealizedGainLossBase + fcCouponPaymentsBase;
  const gainGapBase = fcTotalRealizedReturnsBase - miNonTransferNetBase;

  return {
    baseCurrency,
    byCurrency,
    miTransferNetBase,
    fcImportedLinkedNetBase,
    fcManualOnlyNetBase,
    linkedVarianceBase,
    fxDriftBase,
    hasFxDrift,
    hasCrossCurrencyLink,
    hasUnconvertedTransfers,
    isMatchedBase,
    initialBalanceTotalBase,
    hasInitialBalance,
    miNonTransferNetBase,
    fcRealizedGainLossBase,
    fcCouponPaymentsBase,
    fcTotalRealizedReturnsBase,
    hasNonZeroCoupons,
    hasUnconvertedReturns,
    gainGapBase,
    unsupportedCurrencies: Array.from(unsupportedSet).sort(),
    missingRateCurrencies: Array.from(missingRateSet).sort(),
  };
}
