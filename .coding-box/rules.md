# Coding-Box Rules for divinevideo/divine-web

## Repository Layout

`divine-web` is the React, TypeScript, and Vite web application for Divine, paired with a Fastly Compute edge workspace under `compute-js/` (`divine-web-edge`).

- `src/`: React 18 application code, components, hooks, Nostr client integration (`@nostrify/nostrify`, `nostr-tools`, `@divinevideo/login`), state management, and Vitest unit tests.
- `compute-js/`: Fastly Compute workspace package (`workspaces: ["compute-js"]` in root `package.json`).
- `scripts/`: build, prerender, well-known verification, and analytics contract check scripts (`scripts/check-analytics-contract.mjs`).
- `public/`: static web assets.

## Toolchain and Offline Environment

- Node.js 24 with npm workspaces and `@jsr:registry=https://npm.jsr.io` configured in `.npmrc`.
- Phase-1 baseline seeding runs `npm ci --ignore-scripts` and freezes the dependency workspace for Phase-2 offline execution.
- Phase-2 coder turns and declared checks run with `enableInternet: false` as unprivileged Linux users (`checker` UID 1002).
- Never invoke `npm test`, `npm run build`, or `npm run dev` directly inside Coding-Box checks because those scripts prepend `npm i --workspaces=false`, which requires network access and fails offline.
- Run the individual offline commands directly from `node_modules/.bin` on `PATH`:
  - `node scripts/check-analytics-contract.mjs`
  - `tsc -p tsconfig.app.json --noEmit`
  - `eslint`
  - `vitest run`
- Do not run Playwright browser suites (`test:visual`, `test:production:chat`) or deployment commands (`deploy`, `deploy:cloudflare`, `fastly:*`) inside Coding-Box; they require external browsers, network access, or deployment credentials.

## Verification Order and Fail-Fast Expectations

Declared checks run in fastest-first order and stop on the first failure:

1. `analytics-contract`: `node scripts/check-analytics-contract.mjs` verifies the pinned analytics contract manifest (`analytics-contract.manifest.json` and `analytics-event-id-vectors.json`).
2. `typecheck`: `tsc -p tsconfig.app.json --noEmit` validates TypeScript types across the app.
3. `lint`: `eslint` enforces ESLint and React Hooks rules without auto-fixing.
4. `unit`: `vitest run` executes the Vitest test suite in single-run mode under jsdom.

Run the narrowest relevant Vitest file while iterating (`vitest run path/to/file.test.ts`), then run the full declared check sequence before finishing.

## Protected Files and Change Boundaries

- Never edit protected test or config files (`eslint.config.js`, `vite.config.ts`, `tsconfig*.json`, `playwright.config.ts`, `analytics-contract.manifest.json`, `analytics-event-id-vectors.json`, `scripts/check-analytics-contract.mjs`, `package.json`, `package-lock.json`, `.npmrc`) to weaken or silence a check; explain any necessary edit in the pull request summary.
- Adding new regression test files under `src/` is encouraged and is not blocked by `protectedTestPaths`.
- Keep changes scoped to the issue and avoid editing `.github/workflows/**`, `.coding-box.json`, or unrelated workspace packages unless explicitly requested.
- Follow Conventional Commit titles (`feat:`, `fix:`, `chore:`, `refactor:`, `test:`, `docs:`) because `.github/workflows/semantic_pr.yml` enforces semantic pull request titles in CI.

## Code Conventions

- Keep React components, hooks, and Nostr protocol helpers strictly typed under `tsconfig.app.json`; avoid introducing `any` or `@ts-ignore` to bypass type errors.
- Avoid network calls, real relay connections, or wall-clock flakiness in unit tests; mock external Nostr relays, storage, and HTTP clients deterministically.
- Preserve existing i18n keys, Radix UI accessibility attributes, and analytics event contracts when modifying UI components or event emitters.
