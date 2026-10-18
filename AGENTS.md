# AGENTS.md

This file provides guidance to AI coding agents and developers working with code in this repository.

## Build & Development Commands

```bash
pnpm dev                  # Web dev server (port 25095)
pnpm build                # Build production bundle
pnpm type-check           # TypeScript compiler check
pnpm lint                 # ESLint checks
pnpm test                 # Vitest watch mode
pnpm test:run             # Single test run (CI)
pnpm test:coverage        # Coverage report
```

## Architecture

Single browser package (`@fin-catch/app`) targeting web browsers and embedding inside host applications (`glean-hub-app`).

### Exports

- `./embed`: `FinCatchApp`, `FinCatchEmbedProps`, `AuthTokens` from `src/embed/index.ts`
- `./styles`: `src/styles/global.css`

### Structure

```
src/
  components/             # Atomic design (atoms, molecules, organisms, templates, pages)
  adapters/               # IndexedDB (Dexie) and QmServer HTTP/SSE adapters
  embed/                  # FinCatchApp embed export
  hooks/                  # Custom React hooks
  platform/               # PlatformProvider and DI
  services/               # Service facades
  shared/                 # Domain types and sync protocol bindings
  standalone/             # Standalone shell (App.tsx)
  styles/                 # Tailwind CSS v4 and theme styles
  types/                  # Application types
  utils/                  # Helpers and formatters
  main.tsx                # Standalone entry point
```

### Data Model & Invariants

All local types and database schemas use camelCase field names matching the server API:

- Database: `FinCatchDB` (standalone) or `FinCatchDB_${prefix}` (authenticated, SHA-256 slice(0, 12) hex hash of userId).
- Schema versions: 1, 2, 3 in `src/adapters/web/database.ts` preserved with exact stores and schema declarations.
- On logout: sync flush followed by `deleteCurrentDb()`.

### Conventions

- Pure relative internal imports (no `@fin-catch/ui`, `@fin-catch/shared`, or `@/` aliases).
- React 19, Tailwind CSS v4, TypeScript strict mode.
- Base element styles in `global.css` within `@layer base` to avoid leaking outside shadow roots.
