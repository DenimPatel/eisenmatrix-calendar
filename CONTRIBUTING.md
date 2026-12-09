# Contributing

Thanks for contributing to EisenMatrix Calendar. This file is the short
contributor path; [AGENTS.md](./AGENTS.md) is the canonical architecture and
conventions document — read it before changing shared engines, persistence,
or dates, and follow it where this file summarises it.

By participating in this project you agree to follow the
[Code of Conduct](./CODE_OF_CONDUCT.md).

## Prerequisites

- Node 24, as pinned in `.nvmrc` (CI also uses Node 24). `package.json`
  `engines` requires Node `>=22.12.0`; use Node 24 for `npm ci`, as a
  Node 22 `npm ci` against the current lockfile can fail on a missing
  optional win32 entry.
- Install dependencies from the lockfile:

```bash
npm ci
```

- Run the app locally (optional, for manual checks):

```bash
npm run dev
```

## Required gates

Run all of these under Node 24 before opening a pull request:

```bash
npm run check
npm run build
```

`npm run check` runs `npm run typecheck`, `npm run lint`,
`npm run format:check`, and `npm run test` in sequence. It does not run
the production build, so also run:

- `npm run typecheck` — `tsc --noEmit`, plus the service-worker project
- `npm run lint` — ESLint
- `npm run format:check` — Prettier check
- `npm run test` — Vitest
- `npm run build` — typecheck and Vite production build

CI additionally runs `npm audit --audit-level=critical` and
`npm run typecheck:sw`. Fix formatting with `npm run format` (Prettier
`--write`) scoped to the files you changed if `format:check` fails on them.

## Conventions (summary)

The full rules are in [AGENTS.md](./AGENTS.md). The load-bearing layering
rules:

- No direct Dexie outside `src/db/` — `src/db/repository.ts` is the only
  production module that touches Dexie tables (the sanctioned exception
  inside `src/db/` is `src/db/migrations/legacyTasks.ts`); add a repository
  method instead of querying a table from a feature.
- Mutations only via `src/domain/itemActions.ts`, which records history,
  pushes undo, and toasts — do not write to repositories directly for item
  changes.
- Reads via `src/hooks/useData.ts` wrappers (`useItems`, `useItem`,
  `useLists`, etc.), not ad-hoc queries in components.
- Dates only via `src/lib/date.ts`: local `YYYY-MM-DD` strings (see
  `formatISODate`), never `Date.toISOString()` for a date key — that is a
  UTC conversion and causes off-by-one bugs.
- No direct `localStorage` in features; persistence is IndexedDB via
  repositories. Use `newId()` from `src/lib/id.ts` for IDs and the semantic
  Tailwind tokens (`bg-bg`, `text-fg`, …) rather than hardcoded colours.

## Adding a test for a domain change

Tests are colocated Vitest files using the `*.test.ts` / `*.test.tsx`
convention next to the code under test — for a domain change, put the test
beside the module in `src/domain/`, e.g. `src/domain/recurrence.ts` is
tested by `src/domain/recurrence.test.ts`. Name the file
`<module>.test.ts`, cover the changed behaviour (including edge cases such
as month-end clamping or empty inputs where relevant), and run just that
file while iterating:

```bash
npx vitest run src/domain/recurrence.test.ts
```

Then run the full `npm run test` gate above before submitting. A known
intermittent failure in `src/test/eslintConfig.test.ts` (a Vitest timeout
loading ESLint) is documented on the improver Lessons issue (#104); if it
fails in isolation, re-run the single file once before attributing it to
your change.

## Pull requests

Use the pull request template (`.github/PULL_REQUEST_TEMPLATE.md`): fill in
Summary, Testing (the exact gate commands you ran and their result),
Screenshots for any UI change, and the related issue. Keep changes scoped
to one concern and do not hand-edit unrelated generated or ignored files.
