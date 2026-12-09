# Iconic Classics Landing Feed

## Intent & Why
Visitors landing on `divine.video` (signed-out `/` and `/discovery/classics`) currently see classic Vines ranked by recent Divine view counts (`GET /api/videos?classic=true&platform=vine&sort=loops`), which surfaces ~48k–139k-view clips instead of the culturally iconic all-time Vines everyone recognizes. Pure original-loop sorting also fails because it puts news clips and random viral videos ahead of iconic Vine memes.

Leading the `classics` feed with Divine HQ's curated **"The Classics - Divine HQ"** list (`kind: 30005`, currently 24 iconic Vines and growing toward Top 100)—pre-burned into the app at build time—delivers those iconic Vines immediately with zero extra runtime API round-trips.

## Goals, Non-Goals, Anti-Goals
- **Goals:**
  - Show Divine HQ's curated iconic Vines first on signed-out `/` and `/discovery/classics` with instant first paint (both Fastly edge HTML and SPA bundle).
  - Seamlessly continue infinite scroll into the existing Classic Vines archive feed (`classic=true&platform=vine&sort=loops`) once a visitor scrolls past the curated items, deduplicating any repeats.
  - Keep `Unwatched only`, `Classic Viners`, and existing Discovery tabs working unchanged.
  - Automatically pick up list edits and moderation/DMCA removals on every build/deploy.
- **Non-Goals:**
  - Changing `divine-mobile`, `divine-funnelcake`, or the live Featured tab.
  - Changing logged-in `/` (Following feed) or `/discovery` default (`For You`).
- **Anti-Goals:**
  - Committing real creator pubkeys/metadata snapshots into git (violates repo identifier policy and risks serving stale/removed videos until manual edits).
  - Breaking offline CI/tests (`tsc`, `eslint`, `vitest`) when no pre-burned snapshot exists on disk.
  - Ending the feed after 24 videos instead of rolling into the full Classic Vines archive.

## Constraints
- **No real creator identifiers in git:** Only Divine HQ's official operational list coordinate (`_@divinehq.divine.video` pubkey + `list_1786035330778` d-tag, overridable by env) lives in source control. Pre-burned video payloads are generated at build time into gitignored files.
- **Fastly + SPA parity:** Both the Fastly Compute edge worker (`compute-js`) and the React SPA must render the same iconic first page so hydration never flashes or swaps out the opening videos.
- **Resilient fallback:** If a build runs offline (no pre-burned items) or the pre-burned snapshot is empty, both edge and SPA fall back cleanly to the existing Classics archive query.

## Approaches Considered
1. **Runtime fetch of Divine HQ's list in `divine-web`:** Fetch `/api/v2/lists/{pubkey}/{d_tag}/items?include=details&kind=30005` on load and roll into the archive feed. Picks up edits between deploys, but adds an extra API call and latency on first paint.
2. **Prepend curated list inside `divine-funnelcake`:** Updates web, mobile, and TV together, but requires a backend PR/deploy and changes `sort=loops` semantics for callers expecting pure loop ordering.
3. **Reuse `/api/featured-tabs` as the landing default:** Admin-configurable without code changes, but collides with the live Featured campaign tab and stops at the end of the collection.
4. **Build-time pre-burn of Divine HQ's list into `divine-web` (Selected):** A build script fetches Divine HQ's curated list (all pages, compact hydration shape + optional avatar enrichment) into gitignored generated artifacts consumed by both Vite (SPA) and Fastly's static-publish store (`compute-js`). Combines zero runtime list-fetch latency with clean git history and automatic freshness on every deploy.

## Decided Design
- **Config:** The pre-burn script owns the curated list coordinate and its optional environment overrides.
- **Build-time pre-burn (`scripts/preburn-iconic-classics.mjs`):**
  - Runs at the start of `npm run build` (which also backs `fastly:deploy`, `fastly:publish`, and `deploy:cloudflare`), and can be skipped in offline builds via `SKIP_ICONIC_CLASSICS_PREBURN=1`.
  - Paginates `GET /api/v2/lists/{pubkey}/{d_tag}/items?include=details&kind=30005` until `has_more` is false, optionally enriches missing `author_avatar` via `POST /api/users/bulk`, compacts items with the same hydration fields (`platform`, `tags`, `loops`, `video_url`, `thumbnail`, `dimensions`, `sha256`, etc.), and writes two gitignored outputs:
    - `src/data/iconicClassics.generated.json` (imported as text and validated by the SPA, with an optional glob for builds without the file).
    - `public/iconic-classics.json` (copied into `dist/` and read by Fastly `compute-js` via `readPublishedStaticFile('/iconic-classics.json')`).
  - The SPA and Fastly require the snapshot's source API to match the feed API. Staging and production feeds use their own snapshots or fall back to their own archive.
- **SPA Classics feed (`src/hooks/useInfiniteVideosFunnelcake.ts`):**
  - When pre-burned iconic Classics are present and `feedType === 'classics'`, serve them in page-sized chunks (`FEED_PAGE_SIZE`, preserving Divine HQ's curated order) synchronously with zero network call.
  - Once the pre-burned pages finish, seamlessly transition pagination to `GET /api/videos?classic=true&platform=vine&sort=loops` starting at offset `0`, filtering out any videos already shown (deduped by `videoAddress`) so scrolling never repeats an iconic video.
  - If the pre-burned list is empty (e.g. offline build or test without fixture), behave identically to today's archive query.
- **Fastly edge worker (`compute-js/src/index.js`):**
  - For `feedType === 'classics'` (which serves `/` and `/discovery/classics`), resolve the HTML shell and `/iconic-classics.json` from the same Fastly publish index. Cache rendered HTML by the bundle and snapshot versions.
  - If `/iconic-classics.json` is missing or empty, fall back to the existing Funnelcake fetch (`getFeedApiUrl('classics')`).

## Left to the Builder
- Exact pagination cursor union type for the two-phase (`curated` -> `archive`) classics query in `useInfiniteVideosFunnelcake.ts`.
- Interaction between edge-injected `window.__DIVINE_FEED__` and pre-burned SPA data (ensuring the SPA does not duplicate or lose the transition into the archive feed).
- Unit tests covering pre-burn script compaction/offline fallback, two-phase SPA pagination + deduplication, `Unwatched only` compatibility, and edge worker static-file rendering + fallback.
