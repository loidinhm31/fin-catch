/**
 * FinCatchApp - Embeddable wrapper component for fin-catch
 *
 * This component can be used to embed fin-catch into other applications
 * like glean-hub-app. It sets up all necessary services and providers.
 */

import {
  IndexedDBCapitalAdapter,
  IndexedDBCouponPaymentAdapter,
  IndexedDBPortfolioAdapter,
  IndexedDBPortfolioEntryAdapter,
  IndexedDBSellTransactionAdapter,
  IndexedDBSyncAdapter,
  IndexedDBSyncStorage,
  deleteCurrentDb,
  initDb,
} from "@fin-catch/ui/adapters/web";
import {
  MarketDataAdapter,
  QmServerAuthAdapter,
  QmServerDataAdapter,
  TradingAuthAdapter,
} from "@fin-catch/ui/adapters/shared";
import { TauriDataAdapter } from "@fin-catch/ui/adapters/tauri";
import type { FinCatchEmbedProps } from "./types";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { IPlatformServices, PlatformProvider } from "@fin-catch/ui/platform";
import { AppShell } from "@fin-catch/ui/components/templates";
import { BrowserRouter } from "react-router-dom";
import { BasePathContext, PortalContainerContext } from "../hooks/useNav";
import { DialogProvider, ThemeProvider } from "@fin-catch/ui/contexts";
import { isTauri } from "@fin-catch/ui/utils";
import {
  getAllServices,
  getSyncService,
  setAuthService,
  setCapitalService,
  setCouponPaymentService,
  setDataService,
  setMarketDataService,
  setPortfolioEntryService,
  setPortfolioService,
  setSellTransactionService,
  setSyncService,
  setTradingAuthService,
} from "@fin-catch/ui/adapters";
import { useAutoSync } from "../hooks/useAutoSync";
import { useSyncToast } from "../hooks/useSyncToast";
import { SyncToastProvider } from "@fin-catch/ui/contexts";
import { SyncToast } from "@fin-catch/ui/components/atoms";
import type { ISyncService } from "@fin-catch/ui/adapters/factory/interfaces";

function SyncAutoSyncManager({
  syncService,
  enabled,
}: {
  syncService: ISyncService | null;
  enabled: boolean;
}) {
  const { handleSyncStart, handleSyncResult } = useSyncToast();
  useAutoSync({
    syncService,
    enabled,
    onSyncStart: handleSyncStart,
    onSyncResult: handleSyncResult,
  });
  return null;
}

/**
 * FinCatchApp - Main embeddable component
 */
export function FinCatchApp({
  authTokens,
  embedded = false,
  useRouter = true,
  onLogoutRequest,
  className,
  basePath,
  registerLogoutCleanup,
}: FinCatchEmbedProps) {
  const [dbReady, setDbReady] = useState(false);
  const [tokensReady, setTokensReady] = useState(!embedded);

  useEffect(() => {
    setDbReady(false);
    setTokensReady(!embedded);
    initDb(authTokens?.userId)
      .then(() => setDbReady(true))
      .catch(console.error);
  }, [authTokens?.userId, embedded]);

  // Register logout cleanup with hub after DB is ready
  useEffect(() => {
    if (!dbReady || !registerLogoutCleanup) return;
    const unregister = registerLogoutCleanup("fin-catch", async () => {
      try {
        const storage = new IndexedDBSyncStorage();
        const hasPending = await storage.hasPendingChanges();
        if (hasPending) {
          const syncService = getSyncService();
          const result = await syncService.syncNow();
          if (!result.success) return { success: false, error: result.error };
        }
        await deleteCurrentDb();
        return { success: true };
      } catch (e) {
        return { success: false, error: e instanceof Error ? e.message : "Cleanup failed" };
      }
    });
    return unregister;
  }, [dbReady, registerLogoutCleanup]);

  // Initialize services only after DB is ready
  const platform = useMemo<IPlatformServices>(() => {
    if (!dbReady) return {} as IPlatformServices;

    // Data storage services - all platforms use IndexedDB
    setPortfolioService(new IndexedDBPortfolioAdapter());
    setPortfolioEntryService(new IndexedDBPortfolioEntryAdapter());
    setCouponPaymentService(new IndexedDBCouponPaymentAdapter());
    setSellTransactionService(new IndexedDBSellTransactionAdapter());
    setCapitalService(new IndexedDBCapitalAdapter());

    // Data service - platform-specific for performance
    if (isTauri()) {
      setDataService(new TauriDataAdapter());
    } else {
      setDataService(new QmServerDataAdapter());
    }

    // Auth service - single source of truth for tokens
    const auth = new QmServerAuthAdapter();
    setAuthService(auth);

    // Sync service - configured with auth token provider and dynamic config
    const syncAdapter = new IndexedDBSyncAdapter({
      getConfig: () => auth.getSyncConfig(),
      getTokens: () => auth.getTokens(),
      saveTokens: (accessToken, refreshToken, userId) =>
        auth.saveTokensExternal(accessToken, refreshToken, userId),
    });
    setSyncService(syncAdapter);

    // Trading services (optional)
    setTradingAuthService(new TradingAuthAdapter());
    setMarketDataService(new MarketDataAdapter());

    return getAllServices();
  }, [dbReady]);

  const isAuthenticated = !!(authTokens?.accessToken && authTokens?.refreshToken);
  const autoSyncEnabled = dbReady && tokensReady && isAuthenticated && embedded;

  // Write embedded SSO tokens before child auto-sync effects are allowed to run.
  useLayoutEffect(() => {
    if (dbReady && authTokens?.accessToken && authTokens?.refreshToken) {
      platform.auth
        .saveTokensExternal?.(
          authTokens.accessToken,
          authTokens.refreshToken,
          authTokens.userId || "",
        )
        .then(() => setTokensReady(true))
        .catch(console.error);
    }
  }, [dbReady, authTokens, platform.auth]);

  // Determine if we should skip auth (tokens provided externally)
  const skipAuth = !!(authTokens?.accessToken && authTokens?.refreshToken);

  const containerRef = useRef<HTMLDivElement>(null);
  const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(
    null,
  );

  useEffect(() => {
    if (containerRef.current) setPortalContainer(containerRef.current);
  }, [dbReady]);

  if (!dbReady) return null;

  const content = (
    <AppShell
      skipAuth={skipAuth}
      embedded={embedded}
      onLogoutRequest={onLogoutRequest}
    />
  );

  return (
    <div ref={containerRef} className={className}>
      <PlatformProvider services={platform}>
        <ThemeProvider embedded={embedded}>
          <DialogProvider>
            <BasePathContext.Provider value={basePath || ""}>
              <PortalContainerContext.Provider value={portalContainer}>
                <SyncToastProvider position="top-right">
                  {useRouter ? <BrowserRouter>{content}</BrowserRouter> : content}
                  <SyncAutoSyncManager
                    syncService={dbReady ? getSyncService() : null}
                    enabled={autoSyncEnabled}
                  />
                  <SyncToast />
                </SyncToastProvider>
              </PortalContainerContext.Provider>
            </BasePathContext.Provider>
          </DialogProvider>
        </ThemeProvider>
      </PlatformProvider>
    </div>
  );
}
