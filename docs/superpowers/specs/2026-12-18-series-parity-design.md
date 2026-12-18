# Divine Web Series Feature Parity — Design

Date: 2026-12-18
Status: Approved

## Intent

Bring Divine Web to feature parity with Divine Mobile (`origin/main`) across all three parts of Video Series:

1. **Viewing** — identify which series any video belongs to, jump straight into the series player at that episode, browse episode-only numbered grids, navigate episodes from an in-player strip/drawer with watched progress and "New" markers, offer to start from Episode 1 when landing mid-series, and subscribe to new-episode notifications via the Notify bell.
2. **Discovery** — browse public series in a dedicated **Series** tab in Discovery (powered by Funnelcake's `/api/v2/lists/discover?kind=30005&series=only`), showcase each creator's series in a dedicated Profile **Series** shelf with progress and "See all" → `/series/:pubkey`, and keep series separated from ordinary Lists surfaces.
3. **Curation** — create public, non-collaborative manual series (relay-confirmed), post newly recorded videos into a series from the web publish flow, add already-published videos to a series (republishing each video with the marked `series` tag while preserving `published_at`, confirming moves from another series), reorder and remove episodes in a single reconciled list revision, and exclude series from the generic "Add to list" dialog.

## Goals, Non-Goals, and Anti-Goals

### Goals
- 100% Nostr protocol interoperability with Divine Mobile and Funnelcake.
- REST-first discovery via `https://api.divine.video/api/v2/lists/discover?kind=30005&series=only|exclude` and video `series` metadata, with relay lookup/hydration where required by replaceable-event freshness.
- Full adherence to Divine Brand guardrails (Phosphor icons only, no Tailwind `uppercase`, no gradients on layout surfaces, `Divine` casing, WCAG AA contrast) and all 20 web i18n locales (including Arabic 6-form plurals).

### Non-Goals (Out of Scope)
- Features currently unmerged on Divine Mobile: custom episode cover picker (`#12214`), gapless single-video series playback (`#12012`), default series tags (`#12195`), and 60-second multi-part recording (`#11774`).
- Backend changes to Funnelcake or push notification delivery (already live for `series` fields and `lists/discover?series=only|exclude`; push delivery for `d=notify` `a` tags is owned by backend/push services).
- Collaborative series or private/sealed series.

### Anti-Goals
- **Never corrupt `d=notify`**: never publish a `kind 30000` `d=notify` replacement if the existing list could not be read from relays, and always preserve all existing `p`, `a`, and unknown tags.
- **Never leak `d=notify` as a People List**: add `'notify'` to `RESERVED_LIST_DTAGS` in `src/lib/parsePeopleListFromEvent.ts`.
- **Never desync series membership and video tags**: exclude series from generic `AddToListDialog` (which only mutates kind 30005 without tagging the video event).
- **Never collapse episode numbers on missing/filtered videos**: episode numbers always reflect 1-based position in the authoritative same-author `a`-tag episode list.

## Protocol & Data Model

- **Series list (`kind 30005`)**: public, non-collaborative (`collaborative` absent), `["playorder", "manual"]`, `["series", "true"]`. Episodes are ordered `["a", "34236:<lowercase_creator_pubkey>:<d_tag>"]` entries whose author matches the list author. Foreign-author `a` tags and `e` tags are ignored as episodes (and preserved untouched on edits).
- **Episode video tag (`kind 34236`)**: `["a", "30005:<lowercase_creator_pubkey>:<series_d_tag>", "", "series"]`. The creator pubkey in the coordinate must match the video author. Funnelcake REST video payloads also return `series?: string` with this coordinate.
- **Validation rule**: a video shows series UI only when its `seriesCoordinate` references a `kind 30005` list by the same author, marked `["series", "true"]`, whose episode list contains the video's `34236:<pubkey>:<d_tag>` coordinate. Negative membership results are never served stale from cache (invalidate + fresh relay lookup before suppressing).
- **Notify subscription (`kind 30000`, `d=notify`)**: public replaceable event storing `["p", "<creator_pubkey>"]` and `["a", "30005:<creator_pubkey>:<series_d_tag>"]`. Mutations serialize per owner and refuse to write if the baseline read failed.
- **Watch history & "New" episodes**: extend `src/lib/watchHistory.ts` to record watched timestamps (`divine-watched-timestamps:<scope>`) alongside existing watched addresses (`divine-watched-videos:<scope>`) without breaking existing callers. An episode is marked `New` when it is unwatched, the viewer has previously watched at least one episode of the series (`lastVisit != null`), and the episode's publish time (`originalVineTimestamp ?? createdAt`) is strictly after `lastVisit`.
- **Start-from-Ep-1 nudge**: stored per account in `localStorage` (`divine-series-start-nudge-v1:<scope>`, capped at 200 entries). Shown once per series when opening mid-series (`episodeNumber > 1`) with no earlier episode watched, auto-dismissing after 8 seconds or when the viewer navigates away or dismisses.

## Approaches Considered

1. **Monolithic single PR for all three areas**: fast to start, but produces an oversized diff (~50+ files) that mixes viewing, discovery, and write-path curation mutations and slows review.
2. **Three stacked, independently testable slices (Selected)**:
   - **Slice 1 (`feat/series-viewing`)**: Data parsing, series lookup, `SeriesChip`, series-aware `ListDetailPage` + `VideoGrid`, fullscreen series player bar (episode strip, all-episodes drawer, Ep-1 nudge, Notify bell).
   - **Slice 2 (`feat/series-discovery`)**: Funnelcake `discoverPublicLists` (`series=only|exclude`), Discovery `Series` tab (`/discovery/series`), Profile `Series` shelf + "See all", and series exclusion from ordinary Lists views and generic `AddToListDialog`.
   - **Slice 3 (`feat/series-curation`)**: Relay-confirmed Create Series, series picker in `VideoMetadataForm` / `usePublishVideo`, Add Published Videos picker (with video tag republish + cross-series move prompt), and Manage Series Episodes (drag-and-drop + accessible up/down reorder + episode removal in one reconciled relay revision).
3. **Viewing + Discovery only, defer Curation**: leaves creators unable to create or organize series on web. Rejected because Rabble confirmed full parity across all three areas.

## Slice Designs

### Slice 1 — Series Viewing
- **Video parsing**: Add optional `seriesCoordinate?: string` to `ParsedVideoData` (`src/types/video.ts`) and `series?: string` to `FunnelcakeVideoRaw` (`src/types/funnelcake.ts`). Extract from `raw.series` or marked `["a", "30005:<author>:<d>", "", "series"]` tag in `videoParser.ts`, `parsedVideoData.ts`, and `funnelcakeTransform.ts`.
- **Series lookup (`useSeriesLookup`)**: Fetch `kind 30005` by exact `(author, dTag)` with 60s `staleTime`, validate `isSeriesList`, matching owner, and episode membership; on cached negative membership, force one fresh relay fetch before concluding not a member.
- **Feed chip (`SeriesChip`)**: Renders `Series name · Ep X of Y` on `VideoCard`, `FullscreenVideoItem`, and `VideoPage` (suppressed when already playing inside that same series). Clicking navigates directly to `/list/:pubkey/:listId/play#<episodeIndex>` (using the episode's 1-based position in the playable episode list, or `?play=<listIndex>` supported on `ListDetailPage` for mobile URL parity).
- **Series detail page (`ListDetailPage`)**: When `isSeriesList(list)`:
  - Show Series header badge (`FilmStrip` + `Series`), episode count (`N episodes`), and "Back to creator's series" (`/series/:pubkey`).
  - Filter displayed videos strictly to the creator's own episode coordinates in authoritative list order, preserving each episode's true 1-based `episodeNumber` even if earlier episodes fail to load or are age-hidden.
  - Render `Ep N` overlay pill on each `VideoGrid` tile via an optional `episodeNumbers?: ReadonlyMap<string, number>` prop.
  - Support `?play=<zeroBasedListIndex>` (mobile deep-link format) in addition to `/play#<1-based>` so shared links open directly at the requested episode (staying on the grid if invalid/out-of-range/unavailable).
- **Series fullscreen player (`FullscreenFeed` + `FullscreenFeedContext`)**:
  - Extend `FullscreenFeedState` with optional `seriesContext?: FullscreenSeriesContext` (`series: VideoList`, `seriesCoordinate: string`). The strip derives its episode slots from the series and the player queue (`buildSeriesEpisodeSlots`).
  - Render `SeriesEpisodeStrip` along the bottom of the fullscreen player: 44×72 episode tiles with `Ep N`, watched progress bar (full = watched, partial/active = playing with green border, empty = unwatched), "New" dot, an "All episodes" drawer trigger, and the `SeriesNotifyBell` tile at the end.
  - Render `SeriesEpisodesDrawer` listing every episode with thumbnail, title, `Ep N`, watched/playing/"New" badge, and click-to-jump.
  - Render `SeriesStartNudge` pill ("Jumping in at Ep N? Start from Ep 1") above the strip when eligible.

### Slice 2 — Series Discovery
- **Funnelcake discovery client**: Add `FunnelcakeListCard`, `FunnelcakeListPreview`, and `discoverPublicLists(apiUrl, { kind: 30005, series?: 'only' | 'exclude', limit, cursor }, signal)` to `src/types/funnelcake.ts` and `src/lib/funnelcakeClient.ts`, calling `GET /api/v2/lists/discover`.
- **Series discovery hook (`useSeriesDiscovery`)**: Infinite query paging `discoverPublicLists({ kind: 30005, series: 'only' })`, filtering blocked/muted creators, and hydrating each page's series from relays to resolve authoritative episode counts/positions while rendering Funnelcake previews immediately.
- **Discovery `Series` tab**: Add `series` tab (`/discovery/series`) to `DiscoveryPage.tsx` (with `FilmStrip` icon). Renders `SeriesDiscoveryTab` → list of `SeriesDiscoveryRow` cards: series title, description, creator avatar/name, episode count, horizontal scrolling `Ep N` preview cards with watched progress bar and a green play pill on the first unwatched episode. Clicking the header opens `/list/:pubkey/:listId`; clicking an episode opens playback at that episode.
- **Profile Series shelf (`ProfileSeriesShelf`)**: Rendered on `ProfilePage.tsx` above `ProfileListsSection` when the creator has public series with episodes. Shows up to 3 series cards with cover (series image or first episode thumbnail), progress (`Ep X of Y` or episode count), and "See all" → `/series/:pubkey`.
- **Lists separation**:
  - `ProfileListsSection` and `ProfileListsPage` exclude series shown by the series shelf/gallery (using `excludeSeries` filter on `VideoList[]`).
  - `ListsPage` excludes series from `My Lists`, `Trending`, and `Discover` (and adds a quick link / tab awareness to Series).
  - `AddToListDialog` excludes series from selectable lists so ordinary list edits never break series/video tag agreement.

### Slice 3 — Series Curation
- **Series mutation library (`src/lib/seriesMutations.ts` + `src/hooks/useSeriesMutations.ts`)**:
  - `createSeries({ name, description? })`: builds a fresh unique `d` tag (`series-<timestamp>-<rand>`), public non-collaborative manual `kind 30005` event with `["series", "true"]`, publishes through `useNostrPublish` (relay-confirmed via `publishListToPrimary`), and updates/invalidates caches only after relay acceptance.
  - `appendEpisodesToSeries({ ownerPubkey, listId, episodeCoordinates })`: fetches latest relay revision (`requireComplete: true`), preserves all non-episode/unknown tags, appends deduplicated same-author `34236:<owner>:<d>` coordinates, publishes single revision.
  - `addPublishedVideosToSeries({ targetSeries, videos })`: for each selected video (in pick order), fetches its newest `kind 34236` event from relays, preserves all existing tags and original `published_at` (replacing any prior `series`-marked `a` tag with the target series coordinate), republishes the video event; appends all succeeded videos to `targetSeries` in one revision; removes moved videos from their previous series in one revision per previous series; returns per-video outcomes so failed videos remain selected for retry.
  - `saveSeriesEpisodeOrder({ ownerPubkey, listId, orderedEpisodeCoordinates, removedCoordinates })`: fetches latest relay revision, reconciles concurrent changes (keeps non-episode items in place, preserves removals, appends newly added remote episodes to the end when reordering, or preserves remote order when only removing), publishes one revision.
- **Create Series UI (`CreateSeriesDialog`)**: Simple modal asking for name + optional description, launched from `ListsPage`, `CreatorSeriesPage` (when viewing own series), and `SeriesPickerField`.
- **Web Publish Integration (`SeriesPickerField` + `VideoMetadataForm` + `usePublishVideo`)**: Optional "Part of a series" selector on `VideoMetadataForm` listing the creator's series plus `New series…`. On publish: (1) if creating a new series, confirm relay creation before publishing video; (2) publish `kind 34236` with `["a", "30005:<pubkey>:<d>", "", "series"]`; (3) append video coordinate to the series list.
- **Manage Series UI (`ManageSeriesEpisodesDialog` + `AddSeriesEpisodesDialog`)**:
  - Shown to series owners on `ListDetailPage` (even when the series is empty, so they can add episodes).
  - `ManageSeriesEpisodesDialog`: numbered episode rows with thumbnail, title, date, drag-and-drop reorder + accessible Move Up / Move Down buttons, Remove button with confirmation ("This removes it from the series. The video itself is not deleted."), unsaved-changes guard, "Add episodes" trigger, and single-revision Save.
  - `AddSeriesEpisodesDialog`: grid of the owner's published videos not yet in this series, numbered in tap/click order (`Ep N+1`, `Ep N+2`, …), with a confirmation modal before moving any selected videos that already belong to another series.
