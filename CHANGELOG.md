# Changelog

## 0.1.2 - 2026-12-28

- Add the `command-test` harness for command registrations and support slot factories and async effects.
- Return disposers from `provide` and `inject` so tests can exercise service cleanup.

## 0.1.1 - 2026-12-26

- Resolve `react`, `react/jsx-runtime`, and default UI primitives lazily in `loadClientBundle`
  so non-React client bundles run without `react` installed.
- Support package-local lazy chunks via `chunk` registration and `require.async('./client.<name>.js')`,
  exposing `requiredAsyncModules` and `loadedChunks` while rejecting path traversal and mismatched chunk ids.

## 0.1.0 - 2026-12-26

- Initial release with `loadClientBundle`, `installDomEnvironment`, `createTestContext`, `createTestSlotRegistry`,
  `createTestLocaleRuntime`, `assertEightLocaleParity`, `createTestConfigForm(s)`, `createTestPrimitives`,
  `createSlotElement`, `createDomRootManager`, `createObservableSource`, and `createMemoryStorage`.
