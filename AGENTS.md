# AGENTS.md

This file provides guidance to coding agents when working with code in this repository.

## Commands

- `pnpm run typecheck` — `tsc --noEmit` over `src/`, `tests/` and the config files. Run after touching `src/`.
- `pnpm test` — `vitest run`. Unit tests live in `tests/`.
- `pnpm run build` — `vite build && node scripts/build-package.mjs`. Emits `package.zip` at the repo root. Run after typecheck for anything that could affect bundling.
- `pnpm run dev` — watch build.
- `pnpm run icon` — re-renders `assets/icon.png`, then re-shoots and quantizes `assets/preview.png`.
- `pnpm run preview` — re-shoots `assets/preview.png` from `assets/preview.html` alone.

There is no linter. The tests cover what can run outside SiYuan: protocol request bodies and response parsing (`src/api/`), body truncation, prompt rendering, settings merging, the i18n tables, and the dialog fallback (bottom sheet on a host that exports `openMobileSheetDialog`, plain `Dialog` otherwise). Everything that needs the kernel — exporting a note, renaming a document, the settings panel — is still verified by loading the plugin in SiYuan.

`vitest.config.ts` aliases `siyuan` to `tests/stubs/siyuan.ts`: the SDK ships types only, and the runtime symbols are injected by the host. The stub's `setFetchSyncPost` lets a test drive `chat()` end to end, including retries and the `max_tokens` fallback.

## Layout

```
src/
├── index.ts   plugin entry: commands, event wiring, top bar
├── index.scss
├── i18n/      runtime tables; the host loads this directory, so the path is fixed
├── core/      config, debug, i18n lookup, icons, secret encryption, device-local state
├── api/       transport: chat client, custom headers, JSON extraction, protocol adapters, provider lookup
├── title/     generation: prompt rendering and the batched pipeline
├── doc/       note I/O: content export, title write-back, blank-note paste trigger
└── ui/        dialog and settings panel
```

Dependencies point inward: `ui → title / doc / api / core`, `title → api / core`, `doc → core`, `api → core`.

## Build constraints

The bundle must stay **CommonJS**. SiYuan's plugin loader wraps plugin code in `(function anonymous(require, module, exports){...})` and `eval`s it, so ESM output dies at runtime with `SyntaxError: Cannot use import statement outside a module`. Keep `formats: ["cjs"]` and the `index.js` entry in `vite.config.ts`, and keep `siyuan` external — the host injects it.

`dist/`, `package.zip`, `index.js`, `index.css`, `kernel.js` and `i18n/` are build outputs and gitignored. Never edit or commit them. `scripts/build-package.mjs` performs the packaging renames (`README.zh-CN.md` → `README_zh_CN.md`, `src/i18n/` → `i18n/`).

`scripts/render-icon.mjs` writes `assets/icon.png` at the marketplace's 160x160 and fails above 64 KiB. `scripts/render-preview.mjs` drives the Playwright CLI to screenshot `assets/preview.html` into a temp file, then writes a quantized `assets/preview.png` at 1024x768; it fails on any other size or above 512 KiB, and leaves the existing file untouched when it fails. Its Chromium comes from `pnpm exec playwright install chromium` (once per machine).

## CI

`.github/workflows/ci.yml` runs on every push to `main`, on every pull request and on demand: `pnpm install --frozen-lockfile`, `pnpm run typecheck`, `pnpm test`, `pnpm run build`, and finally it checks that `package.zip` still contains the files SiYuan needs — `plugin.json`, `index.js`, `index.css`, `icon.png` and both i18n tables. A green test run with an unpackable zip would still ship nothing.

`node-version` is pinned to 24 in both workflows; keep them in step.

## Release

`.github/workflows/cd.yml` runs on every push to `main`. Bump `plugin.json` and `package.json` to the *same* version — CI errors out if they differ — and it must be higher than the latest `v*` tag. Pushing to `main` tags and publishes the release automatically.

## Conventions

- Conventional Commits in English, imperative, lowercase description (e.g. `fix(api): disable thinking with reasoning_effort`). Commit in separate logical points, not one lump.
- Code comments are in Chinese. User-facing strings are never hardcoded — put them in both `src/i18n/en.json` and `src/i18n/zh-CN.json`, which must keep identical key sets.
- Strict TypeScript with `noUnusedLocals`, `noUnusedParameters` and `verbatimModuleSyntax`. An unreferenced local or function is a build error, not a warning — export deliberately-retained code rather than leaving it dead.
- Deprecated settings fields are cleared in `mergeSettings` (`src/core/config.ts`) and must never be reintroduced into the request body.
