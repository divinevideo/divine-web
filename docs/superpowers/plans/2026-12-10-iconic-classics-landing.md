# Iconic Classics Landing Feed Implementation Plan

Historical implementation plan. The design spec records the shipped approach.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pre-burn Divine HQ's curated iconic classic Vines list at build time into both the SPA bundle and Fastly edge static store so `/` (signed-out) and `/discovery/classics` open with iconic all-time Vines immediately and seamlessly continue into the archive feed on scroll.

**Architecture:** A build script fetches Divine HQ's NIP-51 `kind: 30005` list from Funnelcake (`/api/v2/lists/{pubkey}/{d_tag}/items?include=details&kind=30005`), enriches avatars via `/api/users/bulk`, compacts items with `compactVideoForHydration`, and emits two gitignored files (`src/data/iconicClassics.generated.json` for Vite `import.meta.glob` and `public/iconic-classics.json` for Fastly `readPublishedStaticFile`). Both `useInfiniteVideosFunnelcake` and `compute-js` read the pre-burned list first and fall back/continue into the archive Classics feed with deduplication.

**Tech Stack:** TypeScript, React 18, TanStack Query, Vite (`import.meta.glob`), Vitest, Fastly Compute JS (`compute-js`), Node.js ESM build scripts.

**Spec:** [2026-12-10-iconic-classics-landing-design.md](../specs/2026-12-10-iconic-classics-landing-design.md)

## Global Constraints
- Never commit real end-user or creator pubkeys/identifiers to git; only Divine HQ's official operational list coordinate (`pubkey` + `d_tag`) is tracked in source control, and pre-burned snapshots are gitignored.
- Fresh clones without generated files must pass `tsc -p tsconfig.app.json --noEmit`, `eslint`, `vitest run`, and `vite build`.
- All tests use synthetic full-length 64-character hex IDs/pubkeys (never truncated, never real user accounts).
- Follow `coding-conventions` (named exports, `@/` imports, no `eslint-disable`, no placeholder comments) and `testing-guidelines` (deterministic tests, no live network in unit tests).

## Review Focus
1. **Stale edge-injected payload vs pre-burned SPA data:** If `window.__DIVINE_FEED__` is injected for `classics` when pre-burned iconic Classics are present, the SPA must still consume and clear the window globals without duplicating page 0 or losing the transition to archive pagination.
2. **All-deduplicated archive page:** If every video on an archive continuation page was already shown in the iconic prefix, `fetchedRows` and `offset` must still advance using Funnelcake's raw row count so infinite scroll never stalls (`divine-web#380`).
3. **Corrupted or empty pre-burned snapshot:** If the generated JSON is missing, empty, or contains only unparseable entries, both SPA and Fastly edge worker must fall back cleanly to the existing archive Classics query without rendering an empty screen.
4. **Pagination across >25 curated items:** Funnelcake caps `include=details` at 25 items per page; the pre-burn script must follow `pagination.next_cursor` until `has_more` is false (with a safety loop guard) so growing the list to 100+ Vines works automatically.
5. **Fastly edge cache/test isolation:** Reading `/iconic-classics.json` in `compute-js` must not leak cached entries across different published static asset versions (or across unit tests with different KV states) and must fall back cleanly when the static file is absent.

---

### Task 1: Iconic Classics Config, Loader, and Gitignore

> **Changed in review:** `src/config/iconicClassics.ts` was removed. Only the pre-burn script reads the list coordinate, so the coordinate and its `VITE_ICONIC_CLASSICS_*` overrides live in `scripts/preburn-iconic-classics.mjs`. The config steps below record the original plan.

**Files:**
- Create: `src/config/iconicClassics.ts`
- Create: `src/data/iconicClassics.ts`
- Create: `src/data/iconicClassics.test.ts`
- Modify: `.gitignore`

**Interfaces:**
- Produces in `src/config/iconicClassics.ts`:
  - `ICONIC_CLASSICS_LIST`: `{ readonly pubkey: string; readonly dTag: string; readonly kind: 30005 }`
  - `getIconicClassicsListConfig(env?: Record<string, string | undefined>): { pubkey: string; dTag: string; kind: 30005 }`
- Produces in `src/data/iconicClassics.ts`:
  - `parseIconicClassicsPayload(payload: unknown): FunnelcakeVideoRaw[]`
  - `getPreburnedIconicClassics(): FunnelcakeVideoRaw[]`

- [ ] **Step 1: Write failing tests in `src/data/iconicClassics.test.ts`**
  - Tests `parseIconicClassicsPayload` accepts an array of valid `FunnelcakeVideoRaw` rows, filters out malformed/non-object entries or rows missing `id`/`pubkey`/`video_url`, and returns `[]` for non-arrays/null/undefined.
  - Tests `getPreburnedIconicClassics()` returns an array safely even when no generated file exists on disk.
  - Tests `getIconicClassicsListConfig` returns default Divine HQ coordinate and respects `VITE_ICONIC_CLASSICS_PUBKEY` / `VITE_ICONIC_CLASSICS_DTAG` overrides.
- [ ] **Step 2: Run test to verify it fails**
  - Run: `npx vitest run src/data/iconicClassics.test.ts`
  - Expected: FAIL (modules do not exist).
- [ ] **Step 3: Implement `src/config/iconicClassics.ts`, `src/data/iconicClassics.ts`, and update `.gitignore`**
  - `src/data/iconicClassics.ts` loads `./iconicClassics.generated.json` via `import.meta.glob('./iconicClassics.generated.json', { eager: true, import: 'default' })` and validates through `parseIconicClassicsPayload`.
  - `.gitignore` ignores `src/data/iconicClassics.generated.json` and `public/iconic-classics.json`.
- [ ] **Step 4: Run test to verify it passes**
  - Run: `npx vitest run src/data/iconicClassics.test.ts`
  - Expected: PASS.
- [ ] **Step 5: Commit**

---

### Task 2: Build-Time Pre-Burn Script and `package.json` Wiring

**Files:**
- Create: `scripts/preburn-iconic-classics.mjs`
- Create: `scripts/preburn-iconic-classics.test.mjs`
- Modify: `package.json`

**Interfaces:**
- Consumes: `compactVideoForHydration` from `compute-js/src/feedHydration.js`
- Produces in `scripts/preburn-iconic-classics.mjs`:
  - `fetchIconicClassicsFromApi({ apiBaseUrl, pubkey, dTag, kind, fetchImpl, maxPages }): Promise<object[]>`
  - `enrichIconicClassicsAvatars({ apiBaseUrl, videos, fetchImpl }): Promise<object[]>`
  - `preburnIconicClassics({ rootDir, env, fetchImpl, logger }): Promise<{ count: number; skipped: boolean; failed?: boolean }>`

- [ ] **Step 1: Write failing tests in `scripts/preburn-iconic-classics.test.mjs`**
  - Paginates across multiple pages (`has_more: true` + `next_cursor`) and stops when `has_more: false` or cursor repeats (guards infinite loop).
  - Enriches missing `author_avatar` from `POST /api/users/bulk` without failing if bulk enrichment errors.
  - Compacts output rows (drops `proofmode`/`device_attestation` tags, preserves `platform`, `tags`, `loops`, `video_url`, `thumbnail`, `dimensions`, `sha256`, `author_name`, `author_avatar`) and writes both `src/data/iconicClassics.generated.json` and `public/iconic-classics.json`.
  - Respects `SKIP_ICONIC_CLASSICS_PREBURN=1` by removing stale generated files and returning `{ count: 0, skipped: true }`.
  - When fetch fails without `REQUIRE_ICONIC_CLASSICS_PREBURN=1`, removes stale files, logs a warning, and returns `{ count: 0, skipped: false, failed: true }` without throwing.
- [ ] **Step 2: Run test to verify it fails**
  - Run: `npx vitest run scripts/preburn-iconic-classics.test.mjs`
  - Expected: FAIL.
- [ ] **Step 3: Implement `scripts/preburn-iconic-classics.mjs` and wire into `package.json` `build` script**
  - Add `"preburn:classics": "node scripts/preburn-iconic-classics.mjs"` and run it before `vite build` inside `"build"`.
- [ ] **Step 4: Run test to verify it passes**
  - Run: `npx vitest run scripts/preburn-iconic-classics.test.mjs`
  - Expected: PASS.
- [ ] **Step 5: Commit**

---

### Task 3: SPA Two-Phase Classics Feed Pagination and Deduplication

**Files:**
- Modify: `src/hooks/useInfiniteVideosFunnelcake.ts`
- Modify: `src/hooks/useInfiniteVideosFunnelcake.test.ts`

**Interfaces:**
- Consumes: `getPreburnedIconicClassics()` from `@/data/iconicClassics`
- Updates `FunnelcakeVideoPage` and `useInfiniteVideosFunnelcake` for `feedType === 'classics'`:
  - Page param union adds `{ mode: 'iconic'; offset: number }` and `{ mode: 'archive'; offset: number; seenVideoKeys: string[] }`.
  - When `getPreburnedIconicClassics()` is non-empty, serves slices of size `pageSize` synchronously without calling `fetchVideos`, clears any matching `window.__DIVINE_FEED__`, and transitions to `{ mode: 'archive', offset: 0, seenVideoKeys }` once exhausted.
  - In `archive` mode, calls `fetchVideos(effectiveApiUrl, { limit: pageSize, classic: true, platform: 'vine', sort: 'loops', offset: pageParam.offset, signal })`, parses with `cursorType = 'offset'`, removes videos whose `videoAddress` is in `seenVideoKeys`, keeps `fetchedRows` equal to Funnelcake's raw row count, and advances `offset` using `page.offset`.
  - When `getPreburnedIconicClassics()` is empty or parses to 0 valid videos on page 0, falls through to the existing edge-injection / network fetch path unchanged.

- [ ] **Step 1: Write failing tests in `src/hooks/useInfiniteVideosFunnelcake.test.ts`**
  - Serves pre-burned iconic Classics across multiple pages without calling `fetchVideos`, preserving curated order, and clears stale `window.__DIVINE_FEED__`.
  - Transitions seamlessly to `fetchVideos` (`classic: true, platform: 'vine', sort: 'loops', offset: 0`) after the last iconic page, deduplicating videos already shown from the iconic prefix.
  - Preserves raw `fetchedRows` and continues paginating (`offset: 12`) even if every item on an archive page is deduplicated.
  - Falls back to network fetch when pre-burned snapshot is empty or parses to zero videos.
- [ ] **Step 2: Run test to verify new tests fail**
  - Run: `npx vitest run src/hooks/useInfiniteVideosFunnelcake.test.ts`
  - Expected: FAIL on new tests.
- [ ] **Step 3: Implement two-phase iconic-to-archive classics pagination in `src/hooks/useInfiniteVideosFunnelcake.ts`**
- [ ] **Step 4: Run test to verify all tests pass**
  - Run: `npx vitest run src/hooks/useInfiniteVideosFunnelcake.test.ts`
  - Expected: PASS.
- [ ] **Step 5: Commit**

---

### Task 4: Fastly Edge Worker Pre-Burned Classics Support

**Files:**
- Create: `compute-js/src/iconicClassics.js`
- Create: `compute-js/src/iconicClassics.test.js`
- Modify: `compute-js/src/index.js`
- Modify: `compute-js/src/index.test.js`

**Interfaces:**
- Consumes: `readPublishedStaticFile` from `./staticContent.js`
- Produces in `compute-js/src/iconicClassics.js`:
  - `loadPreburnedIconicClassics({ readStaticFile, limit }): Promise<object[] | null>`
- Modifies `compute-js/src/index.js`:
  - `fetchFeedData('classics', ...)` checks `loadPreburnedIconicClassics` first (returning up to 12 items with zero Funnelcake fetch when present); falls back to Funnelcake if missing/empty/invalid.

- [ ] **Step 1: Write failing tests in `compute-js/src/iconicClassics.test.js` and `compute-js/src/index.test.js`**
  - `iconicClassics.test.js`: loads and slices valid `/iconic-classics.json`, returns `null` when file is missing, empty, or malformed JSON.
  - `index.test.js`: renders `/` and `/discovery/classics` from published `/iconic-classics.json` with zero Funnelcake requests and embeds the iconic titles + `window.__DIVINE_FEED_TYPE__="classics"` in the HTML; falls back cleanly when `/iconic-classics.json` is not published.
- [ ] **Step 2: Run test to verify it fails**
  - Run: `npx vitest run compute-js/src/iconicClassics.test.js compute-js/src/index.test.js`
  - Expected: FAIL.
- [ ] **Step 3: Implement `compute-js/src/iconicClassics.js` and wire into `compute-js/src/index.js`**
- [ ] **Step 4: Run test to verify it passes**
  - Run: `npx vitest run compute-js/src/iconicClassics.test.js compute-js/src/index.test.js`
  - Expected: PASS.
- [ ] **Step 5: Commit**

---

### Task 5: Full End-to-End Verification & Pre-Burn Smoke Test

- [ ] **Step 1: Run full `npm test`** (type-check, ESLint, full Vitest suite, offline Vite build).
- [ ] **Step 2: Run `npm run preburn:classics` against live Funnelcake API and verify generated artifacts** (`src/data/iconicClassics.generated.json` and `public/iconic-classics.json` have 24 iconic Vines with valid URLs/titles, `git status` confirms both are gitignored, and `npm run build` bundles them into `dist/`).
- [ ] **Step 3: Clean up gitignored artifacts if needed or verify `git status` is clean, commit spec/plan if uncommitted, and verify `ARCHITECTURE.md` doesn't need updates.**
