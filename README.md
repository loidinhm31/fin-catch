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

## Testing

**Framework**: Vitest + jsdom

```bash
pnpm test:run
```

Test suites:
- `src/adapters/shared/QmServerAuthAdapter.test.ts`
- `src/adapters/web/sync/IndexedDBSyncAdapter.test.ts`
- `src/adapters/web/sync/IndexedDBSyncStorage.test.ts`
