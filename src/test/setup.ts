import 'fake-indexeddb/auto';
import type { AxeMatchers } from 'vitest-axe/matchers';

// vitest-axe 0.1.0 augments the legacy `Vi` namespace; Vitest 5 exports
// `Assertion` (`<R extends void | Promise<void>, T>`) from 'vitest' instead.
// Matcher registration is per-file in the five axe test files so the
// vitest-axe runtime is not evaluated in every test file's setup.
declare module 'vitest' {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type, @typescript-eslint/no-unused-vars -- declaration merging only; params must mirror Vitest 5
  interface Assertion<R extends void | Promise<void> = void, T = unknown> extends AxeMatchers {
    // AxeMatchers folded in via declaration merging.
  }
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- declaration merging only
  interface AsymmetricMatchersContaining extends AxeMatchers {
    // AxeMatchers folded in via declaration merging.
  }
}
