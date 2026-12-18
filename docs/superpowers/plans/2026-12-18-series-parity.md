# Divine Web Series Feature Parity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver full Divine Web feature parity with Divine Mobile for Video Series across Viewing (Slice 1), Discovery (Slice 2), and Curation (Slice 3).

**Architecture:** Build on Divine Web's existing `kind 30005` video-list hooks, `ListDetailPage`, `FullscreenFeedContext`/`FullscreenFeed`, `DiscoveryPage`, `ProfilePage`, `VideoMetadataForm`, and `watchHistory`. Ship in three clean stacked PR slices (`feat/series-viewing` → `feat/series-discovery` → `feat/series-curation`), keeping Nostr tags, Funnelcake REST contracts, and `kind 30000` `d=notify` subscriptions 100% interoperable with Divine Mobile.

**Tech Stack:** React 18, TypeScript, Vite, TailwindCSS, shadcn/ui, `@phosphor-icons/react`, TanStack Query, `@nostrify/react`, `nostr-tools`, `i18next`, Vitest + React Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-18-series-parity-design.md`

## Global Constraints

- Brand guardrails enforced by CI tests: no Tailwind `uppercase` classes (`tests/brand/no-uppercase-class.test.ts`), no `bg-gradient-*` / `linear-gradient(` / `radial-gradient(` on layout surfaces (`tests/brand/no-gradients.test.ts`), no `lucide-react` imports (`tests/brand/no-lucide-react.test.ts`), always write `Divine` (`tests/brand/no-divine-miscasing.test.ts`).
- Icons come only from `@phosphor-icons/react` (default weight `bold`; active/toggled states use `weight="fill"`).
- Every i18n key added to `src/lib/i18n/locales/en/common.json` must be added to all 20 locales in `src/lib/i18n/locales/*/common.json` with identical `{{...}}` placeholders, full 6-category Arabic plurals (`zero`, `one`, `two`, `few`, `many`, `other`), and no bare English `loop` tokens in `ms`, `ur`, `vi`, `zh`.
- Full-length Nostr IDs everywhere (never truncate hex pubkeys, coordinates, or event IDs in protocol/test fixtures; use synthetic hex keys in tests).
- Never publish `kind 30000` `d=notify` if the baseline read from relays failed; always preserve every unrelated tag (`p`, `a`, unknown).
- Add `'notify'` to `RESERVED_LIST_DTAGS` so `d=notify` never renders as a user People List.
- Every task follows strict TDD (failing test → minimal implementation → passing test → commit). Run `npm run test` (tsc, eslint, vitest, build) before opening each PR.

## Review Focus

1. **Stale negative series membership cache:** a newly published episode or recently appended video fails membership in a cached `kind 30005` query; `useSeriesLookup` must invalidate and perform one fresh relay lookup before suppressing `SeriesChip`.
2. **Missing/age-hidden episodes in a series:** if episode 2 fails to load or is age-hidden, episode 3 must still render as `Ep 3`, and jumping to `?play=<listIndex>` for an unavailable episode must stay on the grid instead of silently playing episode 4.
3. **Destructive `d=notify` overwrite when relay read fails or races:** `useSeriesNotifyBell` must keep the button disabled until a complete relay read succeeds, preserve all `p` tags and other `a` tags, serialize toggles, and revert optimistic UI on publish error.
4. **Concurrent series edit reconciliation:** reordering or removing episodes on web while another device appended a new episode must fetch the latest revision first, keep non-episode tags/items intact, preserve removals, and retain remote additions.
5. **Cross-series move and `published_at` preservation:** adding an already-published video to a series must fetch the newest video event revision, preserve its original `published_at` and all other tags, replace only the `series`-marked `a` tag, confirm before moving out of another series, and leave failed videos selected for retry.

---

## Slice 1 — Series Viewing (`feat/series-viewing`)

### Task 1: Protocol Helpers, Video Series Coordinate Parsing & Watch History Timestamps

**Files:**
- Modify: `src/lib/series.ts`
- Modify: `src/lib/series.test.ts`
- Modify: `src/types/video.ts`
- Modify: `src/types/funnelcake.ts`
- Modify: `src/lib/videoParser.ts`
- Modify: `src/lib/parsedVideoData.ts`
- Modify: `src/lib/funnelcakeTransform.ts`
- Modify: `src/lib/watchHistory.ts`
- Modify: `src/lib/watchHistory.test.ts`
- Modify: `src/lib/parsePeopleListFromEvent.ts`
- Modify: `src/lib/parsePeopleListFromEvent.test.ts`

**Interfaces:**
- Produces in `src/lib/series.ts`:
  - `SERIES_LIST_KIND = 30005`
  - `ParsedSeriesCoordinate { pubkey: string; dTag: string; coordinate: string }`
  - `parseSeriesCoordinate(coordinate: string | undefined | null, expectedAuthorPubkey?: string): ParsedSeriesCoordinate | null`
  - `extractSeriesCoordinateFromTags(tags: string[][] | undefined, videoAuthorPubkey: string): string | undefined`
  - `buildSeriesCoordinate(pubkey: string, listId: string): string`
  - `getSeriesEpisodeNumber(list: VideoList, video: Pick<ParsedVideoData, 'pubkey' | 'vineId'>): { episodeNumber: number; totalEpisodes: number; listIndex: number } | null`
  - `buildSeriesPlayUrl(pubkey: string, listId: string, options?: { listIndex?: number; videoId?: string }): string`
  - `filterSeriesEpisodes<T extends Pick<ParsedVideoData, 'id' | 'pubkey' | 'vineId'>>(list: VideoList, videos: T[]): Array<{ video: T; episodeNumber: number; listIndex: number; coordinate: string }>`
- Produces in `src/lib/watchHistory.ts`:
  - `readWatchedTimestamps(viewerPubkey?: string): Map<string, number>` (unix ms)
  - `readWatchedTimestamp(video: WatchedVideo, viewerPubkey?: string): number | null`
  - Existing `markVideoWatched` also records `Date.now()` in `divine-watched-timestamps:<scope>` (capped at 10,000).
- Produces in `src/types/video.ts`: `ParsedVideoData.seriesCoordinate?: string`.
- Produces in `src/types/funnelcake.ts`: `FunnelcakeVideoRaw.series?: string`.
- Produces in `src/lib/parsePeopleListFromEvent.ts`: `'notify'` added to `RESERVED_LIST_DTAGS`.

- [ ] **Step 1:** Write failing unit tests in `src/lib/series.test.ts`, `src/lib/watchHistory.test.ts`, `src/lib/parsePeopleListFromEvent.test.ts`, and `src/lib/funnelcakeTransform.test.ts` covering:
  - `parseSeriesCoordinate` (valid lowercase hex, rejects foreign author, rejects wrong kind, rejects empty d-tag),
  - `extractSeriesCoordinateFromTags` (only accepts 4-element `["a", "30005:<author>:<d>", ..., "series"]`, ignores unmarked `a` tags and foreign authors),
  - `getSeriesEpisodeNumber` & `filterSeriesEpisodes` (authoritative 1-based numbering with gaps when an episode is missing, excludes foreign-author and `e`-tag entries),
  - `readWatchedTimestamps` recording/pruning/corrupt-storage safety,
  - `parsePeopleListFromEvent` rejecting `d=notify`,
  - `transformFunnelcakeVideo` extracting `seriesCoordinate` from `raw.series` and from `raw.tags`.
- [ ] **Step 2:** Run `npx vitest run src/lib/series.test.ts src/lib/watchHistory.test.ts src/lib/parsePeopleListFromEvent.test.ts src/lib/funnelcakeTransform.test.ts` and confirm failures.
- [ ] **Step 3:** Implement the functions and type additions in the listed files.
- [ ] **Step 4:** Re-run those Vitest suites and verify PASS.
- [ ] **Step 5:** Commit: `feat(series): parse series coordinates, episode numbering, and watch timestamps`.

### Task 2: Exact Series Lookup Hook & `SeriesChip` Component

**Files:**
- Create: `src/hooks/useSeriesLookup.ts`
- Create: `src/hooks/useSeriesLookup.test.tsx`
- Create: `src/components/series/SeriesChip.tsx`
- Create: `src/components/series/SeriesChip.test.tsx`
- Modify: `src/components/VideoCard.tsx`
- Modify: `src/components/FullscreenVideoItem.tsx`
- Modify: `src/pages/VideoPage.tsx`

**Interfaces:**
- Consumes: `parseSeriesCoordinate`, `isSeriesList`, `getSeriesEpisodeNumber`, `buildSeriesPlayUrl` from `@/lib/series`.
- Produces in `src/hooks/useSeriesLookup.ts`:
  - `ResolvedVideoSeries { series: VideoList; episodeNumber: number; totalEpisodes: number; listIndex: number }`
  - `useSeriesLookup(video: Pick<ParsedVideoData, 'pubkey' | 'vineId' | 'seriesCoordinate'> | null | undefined, options?: { enabled?: boolean })` returning TanStack Query result for `ResolvedVideoSeries | null` with 60s `staleTime` and fresh-relay retry on cached negative membership (Review Focus #1).
- Produces in `src/components/series/SeriesChip.tsx`:
  - `SeriesChip({ video, activeSeriesCoordinate?, variant?: 'card' | 'overlay', className? })`: renders `Series name · Ep X of Y` linking to `buildSeriesPlayUrl(series.pubkey, series.id, { listIndex })`; returns `null` when `activeSeriesCoordinate` matches `video.seriesCoordinate` or when lookup returns `null`.

- [ ] **Step 1:** Write failing tests for `useSeriesLookup` (absent coordinate, foreign owner, missing/non-series list, valid membership, cached negative membership triggers one fresh relay fetch before returning `null`) and `SeriesChip` (renders `Series name · Ep 3 of 10`, links to series playback at episode position, hidden when `activeSeriesCoordinate` matches, hidden when invalid).
- [ ] **Step 2:** Run Vitest on the new test files to confirm FAIL.
- [ ] **Step 3:** Implement `useSeriesLookup`, `SeriesChip`, and wire `SeriesChip` into `VideoCard`, `FullscreenVideoItem` (passing `activeSeriesCoordinate` when inside a series player), and `VideoPage`.
- [ ] **Step 4:** Run Vitest on the new tests + `VideoCard`, `FullscreenVideoItem`, `VideoPage` tests.
- [ ] **Step 5:** Commit: `feat(series): add exact series lookup and feed series chip`.

### Task 3: Series Notify Bell (`kind 30000 d=notify`) & Start-from-Ep-1 Nudge Store

**Files:**
- Create: `src/lib/seriesStartNudge.ts`
- Create: `src/lib/seriesStartNudge.test.ts`
- Create: `src/lib/seriesNotifyList.ts`
- Create: `src/lib/seriesNotifyList.test.ts`
- Create: `src/hooks/useSeriesNotifyBell.ts`
- Create: `src/hooks/useSeriesNotifyBell.test.tsx`

**Interfaces:**
- Produces in `src/lib/seriesStartNudge.ts`:
  - `wasSeriesStartNudgeShown(seriesCoordinate: string, scope?: string): boolean`
  - `markSeriesStartNudgeShown(seriesCoordinate: string, scope?: string): void` (key `divine-series-start-nudge-v1:<scope>`, capped at 200 entries)
  - `shouldOfferStartFromFirstEpisode(params: { slots: SeriesEpisodeSlot[]; activeEpisodeNumber: number; seenWhenOpened: ReadonlyMap<string, number | null>; alreadyShown: boolean }): boolean`
- Produces in `src/lib/seriesNotifyList.ts`:
  - `NOTIFY_LIST_KIND = 30000`, `NOTIFY_LIST_DTAG = 'notify'`
  - `parseNotifyListSeries(event: NostrEvent | null): Set<string>`
  - `buildNotifyListTags(existingEvent: NostrEvent | null, seriesCoordinate: string, subscribe: boolean): string[][]` (preserves `d=notify`, all `p` tags, all other `a` tags, and all unknown tags; deduplicates).
- Produces in `src/hooks/useSeriesNotifyBell.ts`:
  - `useSeriesNotifyBell(seriesCoordinate: string | undefined)` returning `{ status: 'loading' | 'ready' | 'unavailable' | 'unauthenticated'; isSubscribed: boolean; isPending: boolean; toggle: () => Promise<void> }`. Serializes mutations per owner, refuses to publish if initial relay read failed (`requireComplete: true`), applies optimistic toggle, reverts + shows destructive toast on failure (Review Focus #3).

- [ ] **Step 1:** Write failing unit/hook tests covering nudge persistence (cap 200, per-account isolation, offer condition) and notify list safety (preserves `p` + other `a` + unknown tags, stays disabled on relay failure, optimistic toggle + revert on publish error, serialized toggles).
- [ ] **Step 2:** Run Vitest to confirm FAIL.
- [ ] **Step 3:** Implement `seriesStartNudge.ts`, `seriesNotifyList.ts`, and `useSeriesNotifyBell.ts`.
- [ ] **Step 4:** Run Vitest and verify PASS.
- [ ] **Step 5:** Commit: `feat(series): add start-from-ep-1 nudge store and safe d=notify bell hook`.

### Task 4: Series Player Strip, All-Episodes Drawer, Fullscreen Context & Series-Aware `ListDetailPage`

**Files:**
- Create: `src/lib/seriesEpisodeSlots.ts`
- Create: `src/lib/seriesEpisodeSlots.test.ts`
- Create: `src/components/series/SeriesNotifyBell.tsx`
- Create: `src/components/series/SeriesStartNudge.tsx`
- Create: `src/components/series/SeriesEpisodesDrawer.tsx`
- Create: `src/components/series/SeriesEpisodeStrip.tsx`
- Create: `src/components/series/SeriesEpisodeStrip.test.tsx`
- Modify: `src/contexts/FullscreenFeedContext.tsx`
- Modify: `src/hooks/useCompilationFullscreen.ts`
- Modify: `src/components/AppLayout.tsx`
- Modify: `src/components/FullscreenFeed.tsx`
- Modify: `src/components/VideoGrid.tsx`
- Modify: `src/pages/ListDetailPage.tsx`
- Modify: `src/pages/ListDetailPage.test.tsx`
- Modify: all 20 `src/lib/i18n/locales/*/common.json`

**Interfaces:**
- Produces in `src/lib/seriesEpisodeSlots.ts`:
  - `SeriesEpisodeProgress = 'unwatched' | 'playing' | 'watched'`
  - `SeriesEpisodeSlot { number: number; coordinate: string; video?: ParsedVideoData; playerIndex?: number; progress: SeriesEpisodeProgress; isNew: boolean }`
  - `buildSeriesEpisodeSlots(params: { series: VideoList; videos: ParsedVideoData[]; currentIndex: number; watchedTimestamps: ReadonlyMap<string, number>; seenWhenOpened: ReadonlyMap<string, number | null> }): SeriesEpisodeSlot[]`
- Extends `FullscreenFeedState` with `seriesContext?: { series: VideoList; seriesCoordinate: string }`.
- Extends `VideoGridProps` with `episodeNumbers?: ReadonlyMap<string, number>`.
- Extends `ListDetailPage`: when `isSeriesList(list)`, filters strictly to owner episodes, passes authoritative `episodeNumbers` to `VideoGrid`, supports `?play=<listIndex>` (staying on grid when invalid/out-of-range/unavailable per Review Focus #2), and registers `seriesContext` with `useCompilationFullscreen`.

- [ ] **Step 1:** Write failing tests for `buildSeriesEpisodeSlots` (gap preservation, playing/watched/unwatched states, `isNew` only when unwatched and published strictly after `lastVisit` and never when `lastVisit == null`), `SeriesEpisodeStrip` + `SeriesEpisodesDrawer` + `SeriesStartNudge` + `SeriesNotifyBell`, and `ListDetailPage` series mode (episode-only filtering, `Ep N` numbering with gaps, `?play=<listIndex>` valid vs missing/invalid staying on grid).
- [ ] **Step 2:** Run Vitest to confirm FAIL.
- [ ] **Step 3:** Implement `seriesEpisodeSlots.ts`, series player components, `FullscreenFeedContext`/`FullscreenFeed`/`AppLayout`/`useCompilationFullscreen` wiring, `VideoGrid` episode number pill, `ListDetailPage` series mode, and localized strings across all 20 locale files.
- [ ] **Step 4:** Run `npm run test` (tsc + eslint + full vitest including `locales.test.ts` and brand guardrails + build) and verify PASS.
- [ ] **Step 5:** Commit, push `feat/series-viewing`, and open Slice 1 PR.

---

## Slice 2 — Series Discovery (`feat/series-discovery`, stacked on `feat/series-viewing`)

### Task 5: Funnelcake `discoverPublicLists` Client & `useSeriesDiscovery` Hook

**Files:**
- Modify: `src/types/funnelcake.ts`
- Modify: `src/lib/funnelcakeClient.ts`
- Create: `src/hooks/useSeriesDiscovery.ts`
- Create: `src/hooks/useSeriesDiscovery.test.tsx`

**Interfaces:**
- Produces in `src/types/funnelcake.ts`:
  - `FunnelcakeListPreview { id: string; pubkey?: string; title?: string; thumbnail?: string }`
  - `FunnelcakeListCard { pubkey: string; d_tag: string; kind: number; title?: string; description?: string; image?: string; item_count: number; updated_at: number; is_series?: boolean; previews?: FunnelcakeListPreview[] }`
  - `FunnelcakeListDiscoverResponse { data: FunnelcakeListCard[]; pagination?: { next_cursor?: string; has_more?: boolean } }`
- Produces in `src/lib/funnelcakeClient.ts`:
  - `discoverPublicLists(apiUrl: string, options: { kind: 30000 | 30005; series?: 'only' | 'exclude'; limit?: number; cursor?: string }, signal?: AbortSignal): Promise<FunnelcakeListDiscoverResponse>`
- Produces in `src/hooks/useSeriesDiscovery.ts`:
  - `DiscoveredSeriesItem` (summary card + optional relay-hydrated `VideoList`, episode previews with watched state & next-unwatched index)
  - `useSeriesDiscovery()` infinite query calling `discoverPublicLists({ kind: 30005, series: 'only' })`, filtering blocked/muted authors, and hydrating page series from relays.

- [ ] **Step 1:** Write failing tests for `discoverPublicLists` URL/query params + response parsing and `useSeriesDiscovery` pagination, blocked-author filtering, non-series card rejection, and relay hydration dropping deleted/non-series/empty revisions.
- [ ] **Step 2:** Run Vitest to confirm FAIL.
- [ ] **Step 3:** Implement client and hook.
- [ ] **Step 4:** Run Vitest and verify PASS.
- [ ] **Step 5:** Commit: `feat(series): add Funnelcake series discovery client and hook`.

### Task 6: Discovery `Series` Tab (`/discovery/series`)

**Files:**
- Create: `src/components/series/SeriesDiscoveryRow.tsx`
- Create: `src/components/series/SeriesDiscoveryTab.tsx`
- Create: `src/components/series/SeriesDiscoveryTab.test.tsx`
- Modify: `src/pages/DiscoveryPage.tsx`
- Modify: `src/pages/DiscoveryPage.test.tsx`
- Modify: all 20 `src/lib/i18n/locales/*/common.json`

**Interfaces:**
- Consumes: `useSeriesDiscovery`, `buildListPath`, `buildSeriesPlayUrl`, `readWatchedVideos`.
- Adds `series` tab (`FilmStrip` icon) to `DiscoveryPage` at `/discovery/series`, hiding the Classics/video-only filter switches when on `series`.

- [ ] **Step 1:** Write failing tests for `SeriesDiscoveryTab` (loading skeletons, series row title/creator/episode count, horizontal `Ep N` preview cards, watched green bar, play pill on first unwatched episode, header navigates to series page, episode card opens playback at that episode, empty + retryable error states) and `DiscoveryPage` tab routing to `/discovery/series`.
- [ ] **Step 2:** Run Vitest to confirm FAIL.
- [ ] **Step 3:** Implement `SeriesDiscoveryRow`, `SeriesDiscoveryTab`, wire into `DiscoveryPage`, and add localized strings across all 20 locales.
- [ ] **Step 4:** Run Vitest and verify PASS.
- [ ] **Step 5:** Commit: `feat(series): add Series tab to Discovery`.

### Task 7: Profile Series Shelf & Excluding Series from Ordinary Lists Surfaces

**Files:**
- Create: `src/components/series/ProfileSeriesShelf.tsx`
- Create: `src/components/series/ProfileSeriesShelf.test.tsx`
- Modify: `src/pages/ProfilePage.tsx`
- Modify: `src/components/ProfileListsSection.tsx`
- Modify: `src/components/ProfileListsSection.test.tsx`
- Modify: `src/pages/ProfileListsPage.tsx`
- Modify: `src/pages/ProfileListsPage.test.tsx`
- Modify: `src/pages/ListsPage.tsx`
- Modify: `src/pages/ListsPage.test.tsx`
- Modify: `src/components/AddToListDialog.tsx`
- Modify: `src/components/AddToListDialog.test.tsx` (create if absent)

**Interfaces:**
- Produces `ProfileSeriesShelf({ pubkey })`: renders creator's public series with episodes, cover image (series image or first episode thumbnail), viewer progress (`Ep X of Y` or episode count), and "See all" → `/series/:pubkey` when creator has series (matching mobile's shelf).
- `ProfileListsSection`, `ProfileListsPage`, `ListsPage`, and `AddToListDialog` filter out `isSeriesList(list)` so series don't duplicate in ordinary Lists or get mutated without video-event tags.

- [ ] **Step 1:** Write failing tests for `ProfileSeriesShelf` (progress calculation, cover fallback, "See all" link, empty hidden), `ProfileListsSection`/`ListsPage` excluding series, and `AddToListDialog` excluding series.
- [ ] **Step 2:** Run Vitest to confirm FAIL.
- [ ] **Step 3:** Implement `ProfileSeriesShelf` and update `ProfilePage`, `ProfileListsSection`, `ProfileListsPage`, `ListsPage`, and `AddToListDialog`.
- [ ] **Step 4:** Run `npm run test` (tsc + eslint + vitest + build) and verify PASS.
- [ ] **Step 5:** Commit, push `feat/series-discovery`, and open Slice 2 PR.

---

## Slice 3 — Series Curation (`feat/series-curation`, stacked on `feat/series-discovery`)

### Task 8: Series Mutation Logic & Hooks (Create, Append, Add Published Videos, Reconciled Reorder/Remove)

**Files:**
- Create: `src/lib/seriesMutations.ts`
- Create: `src/lib/seriesMutations.test.ts`
- Create: `src/hooks/useSeriesMutations.ts`
- Create: `src/hooks/useSeriesMutations.test.tsx`

**Interfaces:**
- Produces in `src/lib/seriesMutations.ts`:
  - `generateSeriesId(): string`
  - `buildNewSeriesTags(params: { id: string; name: string; description?: string }): string[][]` (`d`, `title`, optional `description`, `playorder: manual`, `series: true`)
  - `reconcileSeriesEpisodeOrder(params: { latestMembers: VideoListMember[]; ownerPubkey: string; orderedEpisodeCoordinates: string[]; removedCoordinates: ReadonlySet<string>; reordered: boolean }): VideoListMember[]` (Review Focus #4: preserves non-episode items in place, preserves removals, appends newly added remote episodes at end when reordering, preserves remote order when only removing)
  - `buildRepublishedEpisodeTags(originalEvent: NostrEvent, targetSeriesCoordinate: string): string[][]` (Review Focus #5: preserves `published_at` and all other tags, replaces any prior `series`-marked `a` tag with `['a', targetSeriesCoordinate, '', 'series']`)
- Produces in `src/hooks/useSeriesMutations.ts`:
  - `useCreateSeries()` (relay-confirmed via `useNostrPublish`, updates caches only after relay acceptance)
  - `useAppendEpisodesToSeries()`
  - `useAddPublishedVideosToSeries()` (republishes newest video event revision per selected video, appends succeeded coordinates in one revision, removes moved videos from prior series, returns `{ succeeded: string[]; failed: Array<{ coordinate: string; error: string }> }`)
  - `useSaveSeriesEpisodeOrder()` (reads latest revision with `requireComplete: true`, applies `reconcileSeriesEpisodeOrder`, publishes single revision)

- [ ] **Step 1:** Write failing unit/hook tests covering every invariant in Review Focus #4 and #5 plus relay-rejection failure handling for `useCreateSeries`.
- [ ] **Step 2:** Run Vitest to confirm FAIL.
- [ ] **Step 3:** Implement `seriesMutations.ts` and `useSeriesMutations.ts`.
- [ ] **Step 4:** Run Vitest and verify PASS.
- [ ] **Step 5:** Commit: `feat(series): add relay-confirmed series creation, episode addition, and reconciled reorder mutations`.

### Task 9: Create Series Dialog & Publish-Flow Series Picker

**Files:**
- Create: `src/components/series/CreateSeriesDialog.tsx`
- Create: `src/components/series/CreateSeriesDialog.test.tsx`
- Create: `src/components/series/SeriesPickerField.tsx`
- Create: `src/components/series/SeriesPickerField.test.tsx`
- Modify: `src/hooks/usePublishVideo.ts`
- Modify: `src/hooks/usePublishVideo.test.ts`
- Modify: `src/components/VideoMetadataForm.tsx`
- Modify: `src/pages/CreatorSeriesPage.tsx`
- Modify: `src/pages/ListsPage.tsx`

**Interfaces:**
- `usePublishVideo` accepts optional `seriesCoordinate?: string` and adds `['a', seriesCoordinate, '', 'series']` when valid for the current user.
- `VideoMetadataForm` includes `SeriesPickerField` (choose existing series or `New series…`); at publish time creates new series first (aborting before video publish if relay rejects), publishes video with series tag, then appends episode coordinate to the series.
- `ListsPage` "Create" menu and `CreatorSeriesPage` (when viewing own profile) offer "Create Series".

- [ ] **Step 1:** Write failing tests for `CreateSeriesDialog`, `SeriesPickerField`, `usePublishVideo` series tag emission, and `VideoMetadataForm` publish-into-series sequence (including failed series creation aborting video publish).
- [ ] **Step 2:** Run Vitest to confirm FAIL.
- [ ] **Step 3:** Implement components and wire into `usePublishVideo`, `VideoMetadataForm`, `CreatorSeriesPage`, and `ListsPage`.
- [ ] **Step 4:** Run Vitest and verify PASS.
- [ ] **Step 5:** Commit: `feat(series): add Create Series dialog and publish-flow series picker`.

### Task 10: Manage Series Episodes & Add Published Videos Dialogs

**Files:**
- Create: `src/components/series/AddSeriesEpisodesDialog.tsx`
- Create: `src/components/series/AddSeriesEpisodesDialog.test.tsx`
- Create: `src/components/series/ManageSeriesEpisodesDialog.tsx`
- Create: `src/components/series/ManageSeriesEpisodesDialog.test.tsx`
- Modify: `src/pages/ListDetailPage.tsx`
- Modify: `src/pages/ListDetailPage.test.tsx`
- Modify: all 20 `src/lib/i18n/locales/*/common.json`

**Interfaces:**
- `ManageSeriesEpisodesDialog({ open, onClose, series, episodes })`:
  - Renders numbered episode rows (thumbnail, `Ep N`, title, post date), HTML5 drag-and-drop reorder + accessible Move Up / Move Down buttons, Remove button with confirmation ("This removes it from the series. The video itself is not deleted."), "Add episodes" button, unsaved-changes confirmation when closing with edits, and Save button calling `useSaveSeriesEpisodeOrder`.
- `AddSeriesEpisodesDialog({ open, onClose, series })`:
  - Loads creator's published videos excluding videos already in `series`, numbers picked videos in tap order (`Ep N+1`, …), prompts for confirmation if any picked video belongs to another series by the creator, calls `useAddPublishedVideosToSeries`, and keeps failed videos selected for retry.
- `ListDetailPage`: shows **Manage episodes** button for series owners (including when the series is empty).

- [ ] **Step 1:** Write failing tests for `AddSeriesEpisodesDialog` (tap-order numbering, move-from-other-series prompt, retry keeps failed videos selected) and `ManageSeriesEpisodesDialog` (reorder via buttons/drag updates episode numbers, remove asks confirmation without deleting video, unsaved-changes guard, saves one revision, opens Add episodes picker) and `ListDetailPage` owner button on empty and non-empty series.
- [ ] **Step 2:** Run Vitest to confirm FAIL.
- [ ] **Step 3:** Implement `AddSeriesEpisodesDialog`, `ManageSeriesEpisodesDialog`, wire into `ListDetailPage`, and update all 20 locale files.
- [ ] **Step 4:** Run `npm run test` (tsc + eslint + full vitest + build) and verify PASS.
- [ ] **Step 5:** Commit, push `feat/series-curation`, and open Slice 3 PR.
