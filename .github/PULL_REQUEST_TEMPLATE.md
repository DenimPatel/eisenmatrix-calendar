## Summary

<!-- What changed and why. Link the related issue below. -->

## Testing

<!-- List the exact commands you ran (under Node 24 per .nvmrc) and their results. -->

- [ ] `npm ci` completed under Node 24
- [ ] `npm run check` passed (typecheck, lint, format:check, test)
- [ ] `npm run build` passed
- [ ] Added or updated a colocated Vitest `*.test.ts` test for any domain change
- [ ] Formatting fixed with Prettier for changed files (`npm run format:check` passes)

Verification notes:

## Screenshots

<!-- For UI changes, attach before/after screenshots at desktop and mobile widths. Write "N/A — no UI change" otherwise. -->

## Related issue

<!-- e.g. Closes #123. Write "None" if there is no related issue. -->

## Checklist

- [ ] No direct Dexie outside `src/db/`; item mutations go via `src/domain/itemActions.ts`
- [ ] Data reads use `src/hooks/useData.ts`; dates use `src/lib/date.ts` (local `YYYY-MM-DD`, never `Date.toISOString()` for a date key)
- [ ] No direct `localStorage` added in features
- [ ] Conventions in `AGENTS.md` followed (see `CONTRIBUTING.md` for the summary)
