# @fin-catch/app

**Offline-first portfolio tracker for Vietnamese financial markets**

Track stocks (VN), gold (SJC), bonds, crypto, cash, and savings in modern browsers and embedded in glean-hub-app. Syncs seamlessly with glean-hub-server via IndexedDB (Dexie.js).

## Quick Start

### Prerequisites

- Node.js 20.19+ or 22.12+
- pnpm 10.28.2
### Installation

```bash
pnpm install --frozen-lockfile
```

### Development

```bash
# Web standalone dev server (localhost:25095)
pnpm dev

# Type check
pnpm type-check

# Run all tests once
pnpm test:run

# Lint
pnpm lint

# Production build
pnpm build
```

## Exports

- `./embed`: Exported `FinCatchApp`, `FinCatchEmbedProps`, `AuthTokens` from `src/embed/index.ts`
- `./styles`: Global stylesheet with Tailwind CSS v4 from `src/styles/global.css`

## Package Structure

```
fin-catch/
├── src/
│   ├── components/      # Atomic design: atoms, molecules, organisms, templates, pages
│   ├── adapters/        # Browser adapters: IndexedDB, QmServer HTTP/SSE, Dexie
│   ├── embed/           # FinCatchApp embed export for host applications
│   ├── hooks/           # Custom React hooks
│   ├── platform/        # Platform provider and dependency injection
│   ├── services/        # Service facades
│   ├── shared/          # Types, utilities, sync protocol bindings
│   ├── standalone/      # Standalone web shell (App.tsx)
│   ├── styles/          # Tailwind v4 theme and global styles
│   ├── types/           # App-level types
│   ├── utils/           # Helper utilities
│   └── main.tsx         # Standalone entry point
├── public/              # Static assets (vite.svg)
├── docs/                # Architecture and specifications
├── index.html           # HTML template
├── vite.config.ts       # Vite config (port 25095)
├── vitest.config.ts     # Vitest configuration
└── package.json         # Package manifest (@fin-catch/app)
```

## Available Scripts

| Command | Purpose |
|---------|---------|
| `pnpm dev` | Start web dev server (port 25095) |
| `pnpm build` | Type-check and build production bundle |
| `pnpm preview` | Preview production build |
| `pnpm type-check` | Run TypeScript compiler checks |
| `pnpm test` | Run tests in watch mode |
| `pnpm test:run` | Run tests once (CI) |
| `pnpm test:coverage` | Generate coverage report |
| `pnpm lint` | Run ESLint |
| `pnpm clean` | Clean build output |

## Money Insight Capital Bridge

`fin-catch` can pull read-only Investment account transfer flows from `money-insight` via `POST /api/v1/sync/fin-catch/linked/money-insight/query` (generic cross-app linked-query endpoint using an admin-approved `fin-catch → money-insight` grant and live `money-insight` user app access, returning `401`/`403`/`404`).

- **Review Inbox (`CapitalImportInbox`)**: Available from the Capital Account card even when the profile has 0 portfolios. Classifies live flows into `New`, `Changed`, `Gone`, `Conflicts`, and `Ignored` using deterministic RFC 4122 UUIDv5 IDs (`mi:<legTxId>`, `mi-ignore:<legTxId>` under namespace `63535aca-9ae7-4c5b-9c31-9703ada90e62`).
- **Linking & Lifecycle**: `Link` suggests unlinked manual rows within `±0.5%` / `±3d` and offers a `"Choose another unlinked manual row"` fallback picker (`Select`). Linked manual rows preserve their original amount/date, support `"Keep manual & update fingerprint"` vs `"Overwrite with MI"` on `Changed`, and support `Unlink` (restoring `source: "manual"` and clearing `sourceRef`/`sourceFingerprint`) on `Gone`. `Gone` and `Conflicts` are review-only and never auto-applied.
- **Ignore Persistence**: Ignore decisions live in the synced `capitalImportDecisions` Dexie v4 table so they survive 60-day tombstone purges and site-data wipes across devices.
- **Reconciliation & Gain/Loss Panel (`CapitalReconciliationPanel`)**: Read-only collapsible summary showing per-currency native sums, base-currency match status, separate `Linked Variance` and FX drift, separate `fcManualOnlyNet` and `initialBalanceTotals`, Money Insight `nonTransferTotals` (including `balance_adjustment`), and realized returns including `couponPayments`.
- **Auth & Outage States**: `403` keeps the Capital Account card clean, hides the reconciliation panel, and shows `"Grant Money Insight access to this account"` inside the inbox; unreachable server states surface `FLOWS_UNAVAILABLE` with zero writes.
- **Backup & Restore (Partial / Beta)**: Settings exposes local JSON v1 capital backup (`fin-catch-capital-backup`) for `portfolios`, `portfolioEntries`, `sellTransactions`, `couponPayments`, and `capitalTransactions` with FK remapping into an empty DB.
- **Deployment Ordering**: Publish `fin-catch-app-schema.json` (adding nullable `source*` fields and `capitalImportDecisions`) via `PUT /api/v1/apps/fin-catch/schema` with `expectedSchemaVersion` **before** shipping the updated `fin-catch` client build.

## Testing

**Framework**: Vitest + jsdom

```bash
pnpm test:run
```

Test suites:
- `src/adapters/shared/QmServerAuthAdapter.test.ts`
- `src/adapters/web/sync/IndexedDBSyncAdapter.test.ts`
- `src/adapters/web/sync/IndexedDBSyncStorage.test.ts`
