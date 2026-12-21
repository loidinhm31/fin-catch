import { useCallback, useRef, useState } from "react";
import { getCapitalService } from "../adapters/factory";
import { fetchInvestmentFlows } from "../services";
import {
  InvestmentFlowsError,
  type CurrencyCode,
  type InitialBalanceTotal,
  type InvestmentFlow,
  type InvestmentFlowsErrorCode,
  type NonTransferTotal,
} from "../shared";
import {
  applyChanged as runApplyChanged,
  applyChangedKeepManual as runApplyChangedKeepManual,
  applyConflictKeep as runApplyConflictKeep,
  applyGone as runApplyGone,
  applyIgnore as runApplyIgnore,
  applyImport as runApplyImport,
  applyLink as runApplyLink,
  applyUnignore as runApplyUnignore,
  applyUnlink as runApplyUnlink,
  CapitalImportError,
  type CapitalImportErrorCode,
} from "../utils/capital-import-apply";
import {
  reconcile,
  type ReconcileResult,
} from "../utils/capital-import-reconcile";
import { isSupportedCurrency } from "../utils/currency";

export type CapitalImportStatus = "idle" | "loading" | "ready" | "error";

export type CapitalImportHookErrorCode =
  | InvestmentFlowsErrorCode
  | CapitalImportErrorCode;

export interface FlowsSummary {
  generatedAt: string;
  flows: InvestmentFlow[];
  nonTransferTotals: NonTransferTotal[];
  initialBalanceTotals: InitialBalanceTotal[];
}

const EMPTY_RECONCILE_RESULT: ReconcileResult = {
  new: [],
  changed: [],
  gone: [],
  conflicts: [],
  linkedOk: [],
  ignored: [],
  fallbackManualByType: {
    "pay-in": [],
    withdraw: [],
  },
};

function extractError(err: unknown): {
  message: string;
  code: CapitalImportHookErrorCode | null;
} {
  if (err instanceof InvestmentFlowsError) {
    return { message: err.message, code: err.code };
  }
  if (err instanceof CapitalImportError) {
    return { message: err.message, code: err.code };
  }
  if (err instanceof Error) {
    return { message: err.message, code: null };
  }
  return { message: "Unexpected error during capital import.", code: null };
}

export function useCapitalImport(
  baseCurrency: CurrencyCode,
  onCapitalRefresh?: () => Promise<void> | void,
) {
  const [status, setStatus] = useState<CapitalImportStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] =
    useState<CapitalImportHookErrorCode | null>(null);
  const [groups, setGroups] = useState<ReconcileResult>(EMPTY_RECONCILE_RESULT);
  const [flowsSummary, setFlowsSummary] = useState<FlowsSummary | null>(null);

  const lastFlowsRef = useRef<InvestmentFlow[]>([]);
  const hasLoadedFlowsRef = useRef(false);
  const groupsRef = useRef<ReconcileResult>(EMPTY_RECONCILE_RESULT);
  const requestIdRef = useRef(0);
  const reconcileSeqRef = useRef(0);
  const mutationQueueRef = useRef<Promise<void>>(Promise.resolve());
  const onCapitalRefreshRef = useRef(onCapitalRefresh);
  onCapitalRefreshRef.current = onCapitalRefresh;

  const updateGroups = useCallback((next: ReconcileResult) => {
    groupsRef.current = next;
    setGroups(next);
  }, []);

  const reconcileFromLocal = useCallback(
    async (flows: InvestmentFlow[]) => {
      const seq = ++reconcileSeqRef.current;
      const capitalService = getCapitalService();
      const [rows, decisions] = await Promise.all([
        capitalService.listCapitalTransactions(),
        capitalService.listImportDecisions(),
      ]);
      const reconciled = await reconcile(flows, rows, decisions, {
        now: Math.floor(Date.now() / 1000),
      });
      if (seq !== reconcileSeqRef.current) return;
      updateGroups(reconciled);
    },
    [updateGroups],
  );

  const refresh = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    setStatus("loading");
    setError(null);
    setErrorCode(null);

    try {
      const response = await fetchInvestmentFlows();
      if (requestId !== requestIdRef.current) return;

      lastFlowsRef.current = response.flows;
      await reconcileFromLocal(response.flows);
      if (requestId !== requestIdRef.current) return;

      hasLoadedFlowsRef.current = true;
      setFlowsSummary({
        generatedAt: response.generatedAt,
        flows: response.flows,
        nonTransferTotals: response.nonTransferTotals,
        initialBalanceTotals: response.initialBalanceTotals,
      });
      setStatus("ready");
    } catch (err) {
      if (requestId !== requestIdRef.current) return;

      const parsed = extractError(err);
      reconcileSeqRef.current++;
      hasLoadedFlowsRef.current = false;
      lastFlowsRef.current = [];
      updateGroups(EMPTY_RECONCILE_RESULT);
      setFlowsSummary(null);
      setError(parsed.message);
      setErrorCode(parsed.code ?? "FLOWS_UNAVAILABLE");
      setStatus("error");
    }
  }, [reconcileFromLocal, updateGroups]);

  const runMutation = useCallback(
    (action: () => Promise<boolean>): Promise<void> => {
      const execute = async (): Promise<void> => {
        setError(null);
        setErrorCode(null);
        let didChange = false;

        try {
          didChange = await action();
        } catch (err) {
          const parsed = extractError(err);
          setError(parsed.message);
          setErrorCode(parsed.code);
        } finally {
          if (hasLoadedFlowsRef.current) {
            try {
              await reconcileFromLocal(lastFlowsRef.current);
            } catch (reconcileErr) {
              console.error(
                "Failed to re-reconcile capital import:",
                reconcileErr,
              );
            }
          }
          if (didChange) {
            try {
              await onCapitalRefreshRef.current?.();
            } catch (refreshErr) {
              console.error("Failed to refresh capital account:", refreshErr);
            }
          }
        }
      };

      const next = mutationQueueRef.current.then(execute, execute);
      mutationQueueRef.current = next;
      return next;
    },
    [reconcileFromLocal],
  );

  const importOne = useCallback(
    (flow: InvestmentFlow) =>
      runMutation(async () => {
        const res = await runApplyImport(
          flow,
          baseCurrency,
          getCapitalService(),
        );
        return res.applied;
      }),
    [baseCurrency, runMutation],
  );

  const importAllWithoutSuggestions = useCallback(
    () =>
      runMutation(async () => {
        if (!isSupportedCurrency(baseCurrency)) {
          throw new CapitalImportError(
            "UNSUPPORTED_CURRENCY",
            `Unsupported base currency: ${baseCurrency}`,
          );
        }
        const capitalService = getCapitalService();
        const candidates = groupsRef.current.new.filter(
          (item) =>
            item.suggestions.length === 0 &&
            isSupportedCurrency(item.flow.currency),
        );
        let anyApplied = false;
        let firstError: unknown = null;
        for (const item of candidates) {
          try {
            const res = await runApplyImport(
              item.flow,
              baseCurrency,
              capitalService,
            );
            if (res.applied) anyApplied = true;
          } catch (err) {
            if (!firstError) firstError = err;
          }
        }
        if (firstError) {
          const parsed = extractError(firstError);
          setError(parsed.message);
          setErrorCode(parsed.code);
        }
        return anyApplied;
      }),
    [baseCurrency, runMutation],
  );

  const linkOne = useCallback(
    (flow: InvestmentFlow, manualRowId: string) =>
      runMutation(async () => {
        const res = await runApplyLink(flow, manualRowId, getCapitalService());
        return res.applied;
      }),
    [runMutation],
  );

  const unlinkOne = useCallback(
    (rowId: string) =>
      runMutation(async () => {
        const res = await runApplyUnlink(rowId, getCapitalService());
        return res.applied;
      }),
    [runMutation],
  );

  const ignoreOne = useCallback(
    (flow: InvestmentFlow) =>
      runMutation(async () => {
        const res = await runApplyIgnore(flow, getCapitalService());
        return res.applied;
      }),
    [runMutation],
  );

  const unignoreOne = useCallback(
    (decisionId: string) =>
      runMutation(async () => {
        const res = await runApplyUnignore(decisionId, getCapitalService());
        return res.applied;
      }),
    [runMutation],
  );

  const applyChanged = useCallback(
    (flow: InvestmentFlow, rowId: string) =>
      runMutation(async () => {
        const res = await runApplyChanged(
          flow,
          rowId,
          baseCurrency,
          getCapitalService(),
        );
        return res.applied;
      }),
    [baseCurrency, runMutation],
  );

  const applyChangedKeepManual = useCallback(
    (flow: InvestmentFlow, rowId: string) =>
      runMutation(async () => {
        const res = await runApplyChangedKeepManual(
          flow,
          rowId,
          getCapitalService(),
        );
        return res.applied;
      }),
    [runMutation],
  );

  const applyAllChanged = useCallback(
    () =>
      runMutation(async () => {
        if (!isSupportedCurrency(baseCurrency)) {
          throw new CapitalImportError(
            "UNSUPPORTED_CURRENCY",
            `Unsupported base currency: ${baseCurrency}`,
          );
        }
        const capitalService = getCapitalService();
        const items = [...groupsRef.current.changed];
        let anyApplied = false;
        let firstError: unknown = null;
        for (const item of items) {
          try {
            const res = await runApplyChanged(
              item.flow,
              item.row.id,
              baseCurrency,
              capitalService,
            );
            if (res.applied) anyApplied = true;
          } catch (err) {
            if (!firstError) firstError = err;
          }
        }
        if (firstError) {
          const parsed = extractError(firstError);
          setError(parsed.message);
          setErrorCode(parsed.code);
        }
        return anyApplied;
      }),
    [baseCurrency, runMutation],
  );

  const applyGone = useCallback(
    (rowId: string, mode: "delete" | "unlink" = "delete") =>
      runMutation(async () => {
        const res = await runApplyGone(rowId, getCapitalService(), mode);
        return res.applied;
      }),
    [runMutation],
  );

  const applyAllGone = useCallback(
    () =>
      runMutation(async () => {
        const capitalService = getCapitalService();
        const items = [...groupsRef.current.gone];
        let anyApplied = false;
        let firstError: unknown = null;
        for (const item of items) {
          try {
            const res = await runApplyGone(
              item.row.id,
              capitalService,
              "delete",
            );
            if (res.applied) anyApplied = true;
          } catch (err) {
            if (!firstError) firstError = err;
          }
        }
        if (firstError) {
          const parsed = extractError(firstError);
          setError(parsed.message);
          setErrorCode(parsed.code);
        }
        return anyApplied;
      }),
    [runMutation],
  );

  const keepConflict = useCallback(
    (sourceRef: string, keepRowId: string) =>
      runMutation(async () => {
        const res = await runApplyConflictKeep(
          sourceRef,
          keepRowId,
          getCapitalService(),
        );
        return res.applied;
      }),
    [runMutation],
  );

  return {
    status,
    error,
    errorCode,
    groups,
    flowsSummary,
    refresh,
    importOne,
    importAllWithoutSuggestions,
    linkOne,
    unlinkOne,
    ignoreOne,
    unignoreOne,
    applyChanged,
    applyChangedKeepManual,
    applyAllChanged,
    applyGone,
    applyAllGone,
    keepConflict,
  };
}
