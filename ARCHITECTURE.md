# Architecture

> Short-form video platform built as a TypeScript/React SPA on the Nostr
> protocol. Accurate as of the last commit to this file. When changing files
> referenced here, update this document in the same commit.

## Stack

[TypeScript 5.5](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-5.html), [React 18](https://18.react.dev), [Vite 6](https://github.com/vitejs/vite/blob/main/packages/vite/CHANGELOG.md#500-2024-11-26), TailwindCSS 3. npm for package management.
Output to `dist/`.

## Entry Point Flow

```
index.html → src/lib/stripSignInCode.ts → src/main.tsx
           → src/App.tsx → src/AppRouter.tsx
```

The first module removes a callback sign-in code before app startup,
without reserializing other query or fragment values. It suppresses analytics
before attempting the history update, so a rejected update does not abort boot
or enable analytics. Sentry also scrubs navigation timing URLs, which keep the
original address after the history update.

[`src/main.tsx`](./src/main.tsx) sets up root services (Sentry, i18n, etc),
hydrates login from cross-subdomain cookies, registers the PWA service worker
(apex domain only), then mounts the React tree inside an `ErrorBoundary`.
If the browser cannot load a lazy module needed to render the page, the
boundary tries one automatic reload per tab and build and reports the error.
If the full page fails while offline, that same recovery runs on reconnect
only while the failed page is still open. Dialogs never schedule a later reload.
The offline page disables reload controls and checks the same-origin app
manifest on reconnect, up to three times, two and then four seconds
apart. Checks cut short by another disconnect resume on the next reconnect,
and three failed checks in total leave manual retry available without
spending the automatic attempt. Forward preserves this limit for the same failed import.
Going Back to another URL clears the failed page and remounts the router
without reloading. Going Forward to the same rejection reuses the pending
Sentry report. Analytics records the failure once under the original account
and consent, before any wait for reconnect. React can log the error
before the boundary catches it, so the transport holds the scrubbed event
until the boundary decides how to recover. This lets the SDK finish a
background flush while offline. After a network failure or a 5xx response,
the transport retries the envelope once if another online event arrives
within ten minutes. A reconnect during the original send also counts.
Both sends respect Sentry’s backoff and share a deadline ten minutes
after the boundary decides the recovery outcome.
Each send refreshes the envelope send time and keeps the original event
timestamp so offline time is not counted as device clock skew.
Handled manifest probes use a dedicated query parameter so only the
original import error reports the outcome. Delivery is best effort within
the original document. A successful reconnect can trigger a reload before
a Sentry backoff expires or a retry runs. Reloading or closing the page
discards the pending report. Recovery never waits for telemetry.
Try again waits while offline and requests a fresh page when online
because React remembers the rejected import. Other errors still reset the component tree in place.
Only a failure that reaches a boundary reloads the page. Background prefetches
and code that handles a failed `import()` itself do not, because a reload would
discard what the person is typing; that is why there is no global
`vite:preloadError` listener.
Lazily loaded video card dialogs show a loading dialog while their chunks
arrive. Their error boundaries run the same recovery and offer a dismissible
reload prompt if the dialog cannot open. The fullscreen feed's error boundary
closes its request. While the fullscreen chunk downloads, a closable black
modal placeholder covers the page, makes it inert, and takes focus; Escape
or its back button closes it. Leaving the history entry the
request was opened on before the feed first shows, or leaving the layout,
cancels that request, so it cannot open late or close a new fullscreen request
from the destination. A page rewriting its own URL in place (a replace on the
same path) keeps the request.
[`src/App.tsx`](./src/App.tsx) assembles multiple provider layers and UI
primitives (toast, tooltip). Add new providers there. [`src/AppRouter.tsx`](./src/AppRouter.tsx) defines all routes using
react-router-dom `BrowserRouter`. Primary feed routes (`Index`, `DiscoveryPage`,
`AppLayout`) import directly; other routes (including `ProfilePage`) load via
`React.lazy()` with a `<Suspense>` boundary inside `AppLayout` around
`<Outlet />` (and an outer boundary for standalone routes) so lazy transitions
keep the app shell mounted. Add new routes there.

On the main site, the desktop sidebar and mobile navigation both offer Home
at `/` to signed-in and signed-out visitors. Signed-out visitors see the
discovery feed at that URL. An empty Home feed offers Explore Videos and
a failed request offers a retry. Neither one navigates away automatically.

`Index` links the homepage to the 2026 awards countdown
at `https://badges.divine.video/2026`. The link stays off the separate
`/play` entry point and individual profile subdomains.

## Source Layout

```
src/
  components/    reusable UI (Radix-based design system in components/ui/)
  pages/         route-level components, named *Page.tsx
  hooks/         custom React hooks, named useX.ts
  lib/           utilities, helpers, external integrations
  contexts/      React context providers
  types/         shared TypeScript definitions
  config/        relay lists and app configuration
  data/          static data files
  generated/     vendored generated code, never hand-edited
  styles/        global stylesheets
  test/          test setup (setup.ts) and utilities
```

Import alias: `@/` maps to `src/` ([`tsconfig.json`](./tsconfig.json) +
[`vite.config.ts`](./vite.config.ts) resolve.alias).

## State Management

Component-local state uses `useState` and `useReducer` through custom hooks in
[`src/hooks/`](./src/hooks/). Cross-component state flows through React
contexts (`AppContext`, `VideoPlaybackContext`, `FullscreenFeedContext`,
`NWCContext`, `LoginDialogContext`). Server state comes from
`@tanstack/react-query` via `@nostrify/react`, which handles queries, mutations,
and subscriptions against Nostr relays. Auth uses `@divinevideo/login` with
`NostrLoginProvider`, hydrated from cross-subdomain cookies.

The provider shortcuts in both tabs open the hosted OAuth page at the
selected provider’s control. The provider still requires a click there.
The general sign-in and registration buttons keep the usual session behavior.
Under “Use Nostr instead”, NIP-46 pairing uses a short-lived client and
a private QR link. After confirmation it stores the same bunker login as
a pasted URI, keeping the client key for future signing requests.
Key imports accept nsec, hex and password-encrypted NIP-49 keys. A worker
unlocks encrypted keys locally before the existing nsec login flow. Closing
the dialog or restricting key handover unmounts the import and pairing UI.

`FullscreenFeedContext` gives each feed a release callback for its own queue.
Disabling a grid leaves the list’s newly registered pagination callback intact.

When video navigation falls back to the relay, `useVideoEvents` lets TanStack
Query poll Recent every 30 seconds and Home every 10 minutes. Home requires
a signed-in viewer who follows at least one account. Only Home includes the
follow list in its cache key. Disabled queries still expose cached rows for
navigation and moderation. Polling pauses in hidden tabs and during a fetch.
On return, the feed refreshes only if a full interval has passed since the
last success or failure, independently of the five-minute stale time.

`useCurrentUser()` only returns a user that can sign. While a saved sign-in is
still loading (a hosted session resolving, or a saved browser-extension login
waiting up to two seconds for the extension to load), it returns no user and
sets `isAuthPending`. Treat that as "still signing in", not "logged out":
logged-in-only routes show a loading state until a user appears, and code that
redirects or resets state for signed-out visitors waits for the flag to clear.
A hosted session renewing its token is pending too, for the account already on
screen, and also sets `isRenewingSession`; the routes keep the page mounted
through that so it keeps what it holds. A new token counts as a renewal only
when it names the same account as the last one (the audience of keycast's UCAN
access token). An expired hosted session is kept, so the account's minor status
still fails closed (a "not protected" answer stops counting once the token
expires), but its token is no longer sent: the status check and the hosted signer
both stop until a renewal brings a new one. At start-up, a valid session in the
shared cookie replaces an expired one if that origin has no refresh token and no
other saved login. The hosted signer checks the token
before every RPC request, including retries after a rate limit. One timeout
covers the whole RPC, including backoff and reading the response. A refused
request fails with the login server's own reason. A 401 asks the person to sign
in again instead, and a 429, a 500 or an answer without a reason gives only the
status. A stale lookup cannot install a signer after logout or an account switch.
While that renewal runs, the account stays pending; only when it fails, or takes over ten seconds, does the page act
signed out or use another saved login. A refresh token the login server refuses
is forgotten, and one that could not be checked is kept and tried again, after a
minute at first and at most ten. Tabs renew one after another where the browser
has Web Locks, because a refresh token works once; a tab kept waiting for ten
seconds goes ahead. The extension check
(`useNip07Availability`) is shared by the whole app and looks again on focus, on
tab switch, and when a component mounts, so a slow extension still signs the
page in. It ignores the app's own hosted signer, which is also installed as
`window.nostr` when no browser extension is there. The app never replaces or
removes an extension's `window.nostr`, since extension logins sign through it.

Profile metadata remains raw through the fetch layer because `name` is also used
as a handle. Display surfaces resolve `display_name`, then `name`, then a
deterministic fallback through [`resolveDisplayName`](./src/lib/resolveDisplayName.ts);
handle surfaces deliberately keep their separate `name`-only fallback.

`VideoPlaybackContext` keeps viewport activation separate from an explicit user
pause. A paused active video stays paused through overlays, rerenders, and mute
changes; moving another video into the active position clears the pause so feed
autoplay resumes when the user scrolls back.

Per-video view and loop counters respect host and video cooldowns without claiming
a recovery probe or changing circuit health. When the circuit breaker counts a failed
core read, its breadcrumb records the configured operation name, failure category
and elapsed milliseconds. Dynamic identifiers and query values stay out of the
operation name.

### Notifications

Notification targets retain `root_event_kind` (or the referenced kind when it
describes the same target). Kinds 34235 and 34236 are videos, because Funnelcake
serves both through its video API. Known non-video activity uses a post row and
opens `/event/:id`, or the addressable route when the grouping key is a strict
`kind:pubkey:d-tag` coordinate; the event resolver can read text posts from
public fallback relays. Only video targets or older responses with no target
kind enter thumbnail hydration and preview lookup, and a target is skipped once
any row marks it as non-video. Untyped hex event IDs use the event resolver for
navigation, which can redirect videos and render posts, unless hydration already
returned a thumbnail or media URL; video d-tags keep their video route. Resolved
video redirects retain the unique event ID. Addressable post lookup decodes the
raw URL segment once, preserving literal percent escapes.

Web and mobile both write the same Funnelcake per-pubkey notification read
marker through `POST /api/users/{pubkey}/notifications/read` with an empty body.
On web, [`src/pages/NotificationsPage.tsx`](./src/pages/NotificationsPage.tsx)
marks the All tab read once per page mount after the notifications query
successfully loads, even when the fetched list is empty or already read. Filtered
tabs do not mark read.

Web deliberately does not mark read on `refetchOnWindowFocus`. Mobile marks
after an explicit unfiltered pull-to-refresh, but excludes app resume; the web
window-focus refetch maps to app resume, not to that deliberate refresh gesture.

Until Funnelcake supports bounded read-marker writes (divine-funnelcake #938),
the empty-body request advances the marker to server time. That can cover
notifications whose source events existed before the request but whose inbox
rows had not materialized yet. Web accepts that tradeoff only for the
once-per-mount All-tab write.

## Routing

Client-side SPA routing via react-router-dom v6.
[`src/AppRouter.tsx`](./src/AppRouter.tsx) handles all routes. Subdomain-based
routing resolves user profiles (e.g., `alice.divine.video/`) by reading the
subdomain and loading the corresponding Nostr profile. Static hosts use
`404.html` (copied from [`index.html`](./index.html) during build) as a
catch-all fallback.
FAQ links in the app and prerendered pages point to `/faq`. Both hosts serve
the local FAQ so direct visits and links to `/faq#vine-account-recovery`
reach the same creator support instructions.
The development-only [Six at Six preview](./src/pages/SixAtSixPage.tsx) at
`/six/YYYY-MM-DD` loads an approved local edition after 6 pm local time. The
[preview guide](./docs/six-at-six.md) covers the manifest and playback policy.
The route is excluded from production builds.
The `/settings/linked-accounts` route keeps its URL while a visitor signs in.
Signed-out visitors see a login prompt. The protected settings page mounts
after authentication, with the same session loading guard as other settings.
Supported compilation routes append `/play` to the source path and use a
one-based clip index or clip ID in the fragment. The root `/play` route uses
the same feed as `/`, including the creator profile on a subdomain. Older
`?play=compilation` links still open fullscreen on their source page.
The public `/download` marketing route detects the visitor's mobile platform
in the browser and presents the matching app-store link without automatically
redirecting; unknown and desktop platforms receive every store choice.
The sidebar recovered-Vines count links to `/archive`, a dedicated page documenting
the completed restoration of 125 million classic Vines. The legacy
`/discovery/classics/restored` feed remains behind
`VITE_POPULAR_RESTORATIONS_ENABLED` for direct bookmarks, but the hourly "Popular
restorations" links in the sidebar and Classics tab have been removed now that
importing has stopped. The archive publisher ranks the last completed import hour
by original Vine loops and keeps up to 1,000 clips. When enabled, the page scrolls
through 24-entry pages from Funnelcake's `/api/videos/recent-restorations`
endpoint. Following pages pin the same batch across an hourly refresh, and
Funnelcake applies current public visibility.
Opening a clip carries the batch and originating history-entry key into the
video page, which reuses the filtered list and loads following pages in rank
order. Copied playback links reload the pinned batch. Restorations keyboard
navigation replaces the video history entry so Back returns to the cached grid.
The open grid checks for a newer hour every minute and when the tab regains
focus or visibility. A newer batch replaces its pages from rank one, while
playback remains pinned to the batch selected when the clip was opened.
A failed freshness check keeps loaded clips visible with retry feedback.
Production builds expose the grid, playback context, navigation links and
sitemap entry by default through `.env.production`, including Cloudflare Git
previews. A `VITE_POPULAR_RESTORATIONS_ENABLED` build variable set to anything
other than `true` disables them, an empty value included: Vite lets an
environment variable override `.env.production` even when it is blank. The
deploy and OG-audit workflows pass the repository variable through, so keep it
set to `true`; deleting or clearing it turns the feed off in production. While
disabled, grid links return to Classics and playback links open the individual
video. The hourly exporter and public API are enabled in production. The dev
server (`npm run dev`) runs in development mode and never reads
`.env.production`, so it keeps the feed off unless `.env.local` sets the
variable to `true`.

The retired `/discovery/new` chronological feed redirects to
`/discovery/hot`; Discovery does not expose or mount an all-new-video feed.
Hashtag RSS channel links at `/tag/:tag` redirect to `/hashtag/:tag`,
preserving the encoded tag, query string, and fragment.
Incoming `/privacy-policy` links redirect to `/privacy`. The legacy
`/v/:legacyVineId` route looks up Vine archive IDs and renders `VideoPage` at
the original path with its query string and fragment intact. Explicit Nostr
video references (`naddr1`, `nevent1`, `note1`, and video coordinates) go
straight to `VideoPage`. Both video routes decode the raw path segment once,
preserving literal percent escapes in a `d` tag. An archive lookup pins the
exact event ID for playback. Sharing a plain archive link still uses the video
address so it follows later versions. Sharing from an author or feed context
uses the resolved event ID.
Retired `/invite/:code` links discard the obsolete code and redirect signed-out
visitors to ordinary registration; signed-in visitors return to `/home`.
Legacy auth hashes and retired invite links queue the registration dialog in
session storage, with a one-time in-memory fallback when the browser denies
storage access.
Community chat `/chat/*` and `/invite/<naddr>` capability routes always support
verified real invites. Without a held or configured invite they show an
invite-required state; only dev and `VITE_CHAT_POC_ENABLED=true` builds permit
POC fallback. A nonempty `VITE_CONCORD_INVITE_URL` enables the default community
and shell navigation through [`src/lib/chat/config.ts`](./src/lib/chat/config.ts).
The desktop sidebar and mobile More menu expose that entry. Production’s Build
step reads public repository variable `vars.VITE_CONCORD_INVITE_URL`; PR previews
keep their POC flag and never inject the production default.
[`ChatInviteProvider`](./src/contexts/ChatInviteProvider.tsx), above route changes,
holds only the verified invite selection in memory for the current account.
Canonical channel navigation keeps the selected community even when a different
default is configured. Logout/account changes synchronously clear the selection
and fence stale verification callbacks. Pending pre-login invites are consumed
after verification. Reloading without a default requires the original invite
again; no persistent capability/key cache is added.
Capability links therefore support private acceptance of the exact production
revision before publishing a default. Their fragment remains client-side.
Invite classification and locator parsing share React Router matching, including
case-insensitive route segments and exactly one URI decode. A login redirect
returns to the invite link without its fragment, so a fragment-less link resumes
the pending pre-login invite for the same locator. Otherwise missing or
malformed explicit invite fragments fail closed rather than selecting another
stashed invite, default community, or POC. A configured real-community load
failure likewise never substitutes POC channels. Other retired `/invite/:code`
links retain their redirect behavior. Release steps are in
[`docs/community-chat-release.md`](./docs/community-chat-release.md).
`/discovery/:tab` accepts the built-in Discovery tabs plus the currently
eligible server-configured featured tab slug, when Funnelcake serves one.
Public profiles expose a compact mixed NIP-51 list shelf and a filterable
`/profile/:npub/lists` gallery. Kind `30005` video sets and kind `30000`
people sets use separate owner-aware detail routes: `/list/:pubkey/:listId`
for video lists and `/people-lists/:pubkey/:listId` for people lists. Keeping
people lists outside `/list/*` preserves compatibility with installed mobile
apps, which claim `/list/*` for video-list deep links. `/series/:pubkey` lists a
creator's series, the kind `30005` lists they tagged `["series", "true"]`.
Opening a series at `/list/:pubkey/:listId` shows only its creator's own
episodes, numbered in list order. Series hydration resolves only the creator's
kind `34236` address members. `?play=<listIndex>`, the mobile app's series-chip
link, opens the player at that list member. The
iOS association file does not claim `/series/*` yet: installed apps without a
series route would open those links on an error screen, so the claim waits for
an app release that handles them. Kind `30000`
is not uniformly a people set: reserved system lists such as mute, block, DM-contact,
hidden, deny, and the series notify (`d=notify`) lists also use kind `30000` events. Their normalized d-tags
are rejected by
[`parsePeopleListFromEvent`](./src/lib/parsePeopleListFromEvent.ts), so the
route builders in [`src/lib/eventRouting.ts`](./src/lib/eventRouting.ts) leave
them on the generic event route rather than sending them to a detail page that
cannot render them. Divine clients no longer author `d=block` kind `30000`
lists; web reads that list only for legacy compatibility with pre-retirement
accounts and older or non-Divine clients.
People-list detail routes preserve `?relays=` hints from NIP-19 addresses and
generic event redirects so lists published only to non-default relays can still
be resolved.
A video named by its author (an `naddr1` or a raw `kind:pubkey:d` coordinate)
can route to `/video/<naddr>` or `/video/<kind>:<pubkey>:<d>`. New video
shares encode the complete address as `naddr` before requesting a short link;
regular events use `nevent`. Existing bare IDs, d tags, coordinates and
`?author=<hex>` video links remain readable, including legacy d tags that
start like a NIP-19 reference but do not decode. Divine's `d` tag is
the sha256 of the uploaded file, so accounts that upload the same file share
one, and any account can publish under any `d` tag.
[`parseVideoRouteId`](./src/lib/videoRoute.ts) turns that route into a lookup
held to the author, even with an empty `d` tag. Standard `naddr` references and
raw kind 34235 coordinates also require the original event kind. An `nevent`
requires the exact event ID. Both NIP-19 forms can carry optional relay hints for
fallback lookups. Historical kind 34236 raw coordinates retain their existing
compatibility behavior. Videos of other event kinds can be played and shared.
Inline and fullscreen cards hide interactions and skip social metrics that
assume kind 34236. Direct permalinks to addressable normal videos (kind 34235)
tagged `yearinreview` play for up to 89 seconds, the longest recap the app
renders, instead of looping at 6.3 seconds. `VideoPage` rejects a REST answer
by another account, checks the author's own newest videos, then falls
back to a relay query with `authors` and `#d`, and shows "not found" if the
author has no such video. A bare `/video/<id>` names no author and still
resolves by event id or `d` tag. For bare 64-hex IDs the production single-video
API can also return a current kind 34236 revision by the old event’s author,
kind and `d` tag. Only non-archive revisions with a tagged HTTPS video source
qualify. Caption links and image fields cannot establish a match. Feed, relay
and direct results contribute moderation flags to the query cache by full
video address, even before the requested address is known. Regular events
use the event ID. These flags follow the same identity across ordinary video
routes until cache eviction.
Only the direct bare-ID lookup may substitute a revision. A cached navigation
row waits for that initial lookup. A 410 from the profile list does not
remove a video. A profile fallback
can recover a matching ID or d tag beyond the navigation window until a 410
has been recorded. It cannot clear that removal. Before displaying a replacement, check the
raw or wrapped event at `/api/event/{id}` and retain the original warnings,
including warnings that still apply after age verification. On a 404, ask
the Divine video relay for the exact ID unless the viewer disabled it.
Retry a skipped relay check on the next visit. Viewer gates discovered by the
player or grid follow the address and update inline and fullscreen controls
during playback. Only addressable kinds share new discoveries across event IDs.
Older regular-event tag entries stay gated until a player can check that
individual event. Only contact Divine media for this check and leave the
gate in place on uncertain results. A public HLS manifest does not establish
that its segments are public. This includes fallback playlists derived from
the primary media URL. A probe redirected to another origin leaves
the decision unchanged. Store decisions by event ID.
A checked exact event takes precedence over a tag-only match. A profile
fallback can add restrictions without displacing a previously checked
source. When the profile is the only source, a refresh can update its URL.
Keep archive metadata from an exact list row. If a direct lookup omits the proof verdict, keep a verified verdict only for the same event and unchanged playable sources. Conflicting hash declarations block proof reuse even when the filename resembles a hash. An incomplete refresh of
the same event or a newer revision at
the same address can add warnings without replacing checked media.
When a checked event leaves the source window, an exact Play all link
can still open a single-clip queue. On a shared bare-ID Play all link, the
event anchor follows the selected clip even when the path still names the
first video. Share the selected row’s position before deduplication to load
its neighbours. Featured, Classics and For You links use the page number and raw
slot within the page so an opaque cursor can be replayed within the five-page
limit. Cache recommendations by viewer. Retain the original page position on
grid and feed links even when the visible list has fewer rows.
Popular and Category links lack the original feed settings. Play the
selected clip alone instead of attaching unrelated relay results.
Check that selected event before restoring the queue. Keep its declared MP4
mirrors and retain checked sources across a temporary miss. A direct 410
still removes the clip. Reload
the relay feed for neighbours when a shared compilation opens cold. A verified revision takes precedence over a stale feed match. The replaced
row still contributes warnings. A player can retry with authentication
after verification only for the refused event and source combination.
Playback refusals do not turn on poster authentication. Protected posters
and GIFs use the same HTTPS origin check as video playback. A failed
public GIF can trigger a check and one authenticated load after verification.
Defer GIF loading and signing until the same preparation threshold as video.
Route previews and the shared feed prefetcher respect pending legacy gates.
An exact event without its address can still restrict the same feed or
relay event. Never authorize a media request from that partial response.
Inline and fullscreen downloads share [downloadVideo](./src/lib/downloadVideo.ts).
Playback verification does not grant a download. Omit credentials and save only complete public
media files with a recognized response type. A generic file type is
inconclusive even when the request URL ends in a video extension.
Keep a validated series coordinate from the same event when a detail
response omits it. Use its text-track tag when no caption field is projected. With hls.js a verified
viewer gets one automatic authenticated retry after a refused unsigned
Divine manifest. Native HLS cannot attach these headers. A refusal records
the viewer gate in either player layout, even for a verified viewer, only
when the final response after redirects belongs to Divine media. Other hosts can retry
without setting an age gate. The hls.js loader checks the HTTPS media
origin separately for each request. Progressive retries resume at the refused
URL and check the same origin before authentication. A restored exact
event uses its direct media URLs and keeps captions, engagement totals
and stricter warnings from its original slot. A failed external thumbnail
does not record a viewer gate.
An exact row without usable media contributes warnings only. A cached
removal is checked again on revisit. Fullscreen hides the tap layer
and stickers while Retry is visible so the action takes pointer input.
A matching cached feed slot keeps its neighbours when replaced. Play all
keeps checked rows on the detail queue. The original event anchor follows
its verified revision in history, autoplay and compilation shares. The
player still uses the current event ID. When the original leaves the feed,
reuse the replacement slot or open just the checked clip. Other anchors
remain exact. With only a relay
result and no direct restrictions, Play all uses the paginated source. Removal
releases the registered fullscreen queue and closes the replacement.
Stop at the first match, with a four-second deadline. A 410 on either bare-ID lookup
suppresses the stale event and its relay fallback through later misses
until an authoritative match or verified revision restores playback.
Only an original at the same address permits substitution. Otherwise a miss or conflict keeps
the exact relay fallback, including an ID query when an ordinary feed or
people list misses the clip. Cached relay rows wait for a confirmed target
but still contribute stricter flags. An empty relay response never authorizes
a replacement.
A temporary failure skips automatic retries and offers manual retry when no exact clip loads.
If verification fails, a matching relay clip still inherits the current flags.
A restriction from another revision keeps the adult viewer gate in place
without enabling authenticated requests for the replacement’s media.
The grid, player, series thumbnails and prefetch checks respect that gate.
Remember media authentication only for matching event IDs and media
sources, including the HLS manifest, fallback URLs, poster and text track.
Inline and fullscreen reveals apply to the same event and warning set.
A newly discovered warning covers the player again. Covered players block
downloads and subtitle loads. Changed media sources remount the player
so it cannot reuse authentication state from an earlier source.
Fastly and Cloudflare omit media from HTML, previews and
embeds for bare hex responses matching neither the event ID nor the d tag.
Those embeds show a Watch on Divine link to the player that checks the
original. They never autoplay a replacement or expose its metadata.
Fastly uses a new cache key for bare hex video pages so older cached HTML
cannot autoplay before the removal and viewer checks. A revision
without a matching feed row opens on its own, even if fallback rows for a
removed featured tab are cached. Feed rows,
relay results, named authors, exact references and pinned archive clips
keep their existing playback matching rules.
Exact event redirects and re-shares preserve the event ID and admitted relay
hints. If a hint exceeds the NIP-19 byte limit, a note link carries the
hints in its query string. The mobile app accepts the same coordinate as
a `/video/:id` route id. The Cloudflare function skips its per-video metadata
lookup for coordinate and NIP-19 routes, because `/api/videos/{id}` would read
the whole coordinate as one `d` tag, omits its oEmbed link, and falls back to
the shell's generic metadata. The Fastly edge (`compute-js`) resolves these
routes with `addressableVideoLookup`: it asks `/api/videos/{id}` for the
`d` tag of a kind 34235 or 34236 address, or for an `nevent` or `note` event ID, and keeps the answer
only when the event carries the `d` tag, the author and, except for a raw kind
34236 coordinate, the kind the address names, or the exact event ID and any
author or kind hint the `nevent` carries. It does not
scan the author's videos as `VideoPage` does, so when another account's video
answers for the `d` tag, crawlers get the "Video on Divine" card and browsers
the SPA shell. Fastly keeps generic metadata for these routes under `/v/`.
Links of the older form `/video/<id>?author=<hex>` are held to that author on
both edges and in the app: the video the API returns for the event ID or `d`
tag is used only when the named author published it. Otherwise Fastly sends
social crawlers the "Video on Divine" card and browsers and search crawlers the
SPA shell, Cloudflare serves the shell, and `/embed/<id>?author=<hex>` is a 404.
Fastly caches these pages under their own key, apart from the plain
`/video/<id>` page. Cloudflare
omits the oEmbed alternate for author-held links because the oEmbed API cannot
hold the lookup to an author. Any other `author` value is ignored, as is the
parameter on `/v/` and on routes that already name their author.

Fastly serves edge-rendered video HTML for clip IDs at both `/v/:id` and
`/video/:id`. Cloudflare Pages injects video metadata for both paths, and serves
the SPA shell for dotted video coordinate paths on both routes. For original
Vine URLs, both edges and the app use the original path as the canonical link.
The app resolves the exact Nostr event even when the Vine archive ID differs
from the event ID and the `d` tag. Until the exact event is verified, the app
withholds playback and preview media. Temporary failures retry in the
background, then offer a manual retry. Missing or conflicting hashes,
bad requests, rejected moderation answers and unmatched revisions without
a verified clip stay covered without a retry button. A failed
background refresh keeps the previously verified clip and its restrictions.

Public archive pages use the same thumbnail and player previews as `/video/`.
Funnelcake detail reads identify the event but do not supply a per-blob age
decision. The app checks the resolved event and both edges check archive
previews and archive embeds against `https://moderation-api.divine.video/check-result/{sha256}`.
Fastly uses the static `archive-moderation` TLS backend. New services must
provision that named backend before deployment using the settings in
`compute-js/fastly.toml`. Local Compute uses the matching local server entry.

The archive alias and the exact event must agree on the selected media hash.
The service must return that hash and a consistent decision. An explicit `status: unknown` with `moderated: false` and no
restrictions means the blob has not been scanned. It plays on direct links
and keeps its preview, matching mobile. Failed lookups and malformed responses
keep media covered. HLS fallbacks must belong to the same blob.
Blocked, quarantined or deleted media is unavailable,
and an age restriction still requires verification in the player. Edge
previews of age-restricted clips already omit media, so a confirmed block
still removes them while a failed check keeps the media-free card. Both edges
also check clips tagged as Vine archives on `/video/` and `/embed/`. Ordinary
non-archive embeds do not depend on the archive moderation lookup.

## Styling

TailwindCSS utility classes throughout. `tailwind-merge` resolves class
conflicts. Radix UI primitives wrapped in
[`src/components/ui/`](./src/components/ui/) with `class-variance-authority`
for variant management. No CSS modules or styled-components.

## Build Pipeline

```
vite build
cp dist/index.html dist/404.html
node scripts/copy-well-known.mjs
node scripts/prerender-legal.mjs      # legal pages, /delete-account, /faq, /services: full body + table head
node scripts/prerender-marketing.mjs  # /family/*: React SSG body + table head
node scripts/prerender-pages.mjs      # every other fixed page: shell + table head; sitemap.xml; self-check
node scripts/verify-well-known.mjs
```

The legal prerender shell leaves links marked `text-foreground` in the theme's
foreground color. The Safety Standards contact links use it with an underline
so the links remain distinct and readable before and after React loads.


Fixed public pages (legal, family, kids, support, and the rest) take their
title, description, and preview image from `src/seo/pageSeo.ts`, the only
place that copy is written. The build writes each page's tags into a static
`dist/<path>/index.html` so any link-preview app sees them without running
JavaScript, generates `dist/sitemap.xml` while retaining the indexed discovery
and category routes, and fails if any page's tags do not
match the table. In the browser, `src/components/PageSeoForRoute.tsx` sets the
tab title from the same table. Adding a public route without a table row or an
exclusion reason fails `src/seo/pageRoutes.test.ts`.

Dev server runs on port 8080 with CORS proxies for `/cdn-proxy`
(cdn.divine.video) and `/api/moderation` (moderation-api.divine.video).
Configuration lives in [`vite.config.ts`](./vite.config.ts). Deploy targets are
`nostr-deploy-cli` or Cloudflare Pages (`wrangler pages deploy`).

## Edge Shell And The Content-Security-Policy

On Fastly, some routes are not served from
[`index.html`](./index.html) at all. The Compute worker in
[`compute-js/`](./compute-js) renders its own HTML document from
[`compute-js/src/templates/shell.js`](./compute-js/src/templates/shell.js) —
identifiable by the `x-divine-edge: template` response header — and that shell
boots the same SPA bundle. `/`, `/discovery/classics`, `/discovery/hot`,
`/video/:id`, `/v/:id`, `/@username`, and vanity subdomains go through it today;
[`compute-js/src/index.js`](./compute-js/src/index.js) can route more.
On the apex and creator subdomains, `GET /api/auth/time` returns an uncached
edge timestamp in milliseconds. Notification, account status, supporter,
Lightning address and account export/snapshot reads share this time for up to
five minutes when signing NIP-98 requests. The same sample timestamps the POST
that marks notifications read, the POST that flushes signed product analytics,
the PATCH that changes supporter recognition, and the Lightning address wallet
registration, removal and collected-quote writes. Other writes use device time.
A device clock change or sleep that separates wall time from elapsed time
invalidates the sample. If the clock request fails, or its answer is more than
an hour from device time, signing uses device time.

Feed HTML is cached by path so the homepage and discovery pages keep
their own titles and canonical URLs (`/` and `/discovery/classics` inject the
classics feed matching the anonymous default without redirecting `/`, while
`/discovery/hot` injects the trending feed);
`/index.html` shares the `/` entry. During `npm run build`,
[`scripts/preburn-iconic-classics.mjs`](./scripts/preburn-iconic-classics.mjs)
fetches Divine HQ's curated iconic Classics list (`kind: 30005`), sorts it by
archived loop count descending (preserving curated list order on ties), and
writes it into gitignored
`src/data/iconicClassics.generated.json` (bundled into the SPA via
[`src/data/iconicClassics.ts`](./src/data/iconicClassics.ts)) and
`public/iconic-classics.json` (read by [`compute-js/src/iconicClassics.js`](./compute-js/src/iconicClassics.js)
from Fastly's static store). The edge reads the shell and snapshot from the
same published index. Both readers use the snapshot only when its API matches
the feed's API. The build and the SPA validate archived loop tags and text with
the same parser so malformed values cannot appear as loop counts after hydration.
Both edge HTML and SPA open with iconic classic Vines
without a runtime list fetch and continue into the Funnelcake archive query
once scrolled past (or if pre-burn data is absent). Stale KV entries are served immediately
while `event.waitUntil()` refreshes them in the background (stale-while-revalidate),
and edge hydration JSON strips bulky `proofmode` and `device_attestation` tags
while preserving compact verification fields.
Whether a video's proof counts is decided once, in
[`src/lib/proofVerdict.ts`](./src/lib/proofVerdict.ts): the backend's verdict outranks the
video's tags, and the transform, relay enrichment, badge, details dialog, and verified-only
filter all read that decision.
Edge templates in [`compute-js/src/templates/`](./compute-js/src/templates/) mirror the
real desktop sidebar (including top account CTA and store badges), mobile header and bottom nav,
Discovery header/tabs, `ClassicVinersRow` (sharing `CLASSIC_VINERS`), and `VideoCard`'s
`max-h-[70vh]` media box and action bar on feed and single-video routes. On public feed Card #1
and direct `/video/:id` routes except bare 64-hex IDs, the edge renders an instant autoplaying
`#divine-ssr-video` with a working pre-hydration Unmute button (legacy `/v/:id` archive
aliases withhold autoplay until strict client verification completes). Before `createRoot` replaces
`#root`, [`src/lib/ssrVideoHandoff.ts`](./src/lib/ssrVideoHandoff.ts) parks that live
`HTMLVideoElement` outside `#root` at its captured viewport box (muted while parked, using
`moveBefore` when available) and holds it across lazy route downloads via `AppRouter` and
`AppLayout`'s nested `Suspense` fallbacks so [`VideoPlayer`](./src/components/VideoPlayer.tsx)
adopts the exact playing DOM element without reloading `src`, losing buffered frames, or re-muting
a viewer who already unmuted.
[`useVideoByIdFunnelcake`](./src/hooks/useVideoByIdFunnelcake.ts) consumes the edge
single-video payload (`window.__DIVINE_FEED_TYPE__ === 'single'`) as initial query data on
eligible `/video/:id` loads so `VideoCard` mounts while revalidating in the background.
Bare 64-hex links defer both the poster and video in the browser body until the
client checks the current record. Strict `/v/` archive lookups with
`distinguishNotFound` also withhold playback until client verification completes. Unclaimed parked videos are paused and disposed immediately
when the route settles without adopting them (`usePageContentReady`), navigates away, lands on a
non-adoptable route, or hits `ErrorBoundary` (with a fallback safety timer if a mount never settles).
Search crawlers receive edge-rendered HTML at `/`, `/discovery/hot`,
`/discovery/classics`, `/video/:id` and `/v/:id` (with `VideoObject` JSON-LD),
`/category`, `/category/:name`, `/profile/:npub` and `/@username`; social link
preview bots continue to receive compact OG responses, with the discovery routes'
own canonical URLs. `/discovery` gives search crawlers the Classics page and its
canonical URL, because the app sends visitors there. When a discovery feed,
category or creator page can't render, search crawlers get its OG response too,
rather than the SPA shell's homepage metadata.
Category pages live in KV for 30 minutes, and an empty or failed result for five,
so crawlers do not keep repeating a failing query. Only names that
`/api/categories` lists reach the video query. That query asks for
`include=sticker_tags`, because category rows carry content warnings only then.
Creator pages are not kept in KV, so removed profiles and videos drop out when
the edge copy expires. Their canonical URL is
the creator's own subdomain when `divine-names` ties that name to the same
pubkey, and `/profile/:npub` otherwise. Creators with no public videos, and
accounts with a vanish request, are `noindex`. Browsers still get the SPA shell
on category and `/profile/` routes.
When edge video page rendering returns no page at an original Vine URL (for
example, if the asset index or upstream lookup fails), search crawlers fall back
to its compact preview card with the `/v/` canonical URL.
On Fastly and Cloudflare Pages, `/embed/:id` tries the 720p MP4 of a Divine
blob before the original. Direct social video metadata still names the original:
unfurlers have no fallback source, and the video's age does not establish that
its rendition is ready.
The feed player and its prefetch never derive a rendition or HLS playlist from
a blob hash alone: they play the original blob unless the video's metadata
advertises a progressive rendition or the Bunny playback lookup approves one.
In that case they try the faststart 480p MP4 first for migrated Vine archive
clips (720p for modern Divine uploads), falling back to the original blob and
remembering unavailable renditions for ten minutes. A priority player that
adopts the edge-rendered video keeps the rendition the edge chose. A long video
streams HLS only when its metadata advertises a playlist.
An HLS playlist the media server refuses with a 422 cannot be made, so players
skip it for ten minutes too, unless the video has no other source or an approved
CDN mirror of the playlist can play instead. When the MP4 fails, a video card
still offers the stream while that mirror lookup is pending. The cache is
checked when preparing media. A child playlist or segment error from hls.js
does not mark the main playlist as unavailable. Any other playlist failure falls
back to the MP4 without being remembered, except an age-check refusal (401 or
403), which shows the age gate, and a failing CDN mirror, which falls back to
the canonical playlist first. The browser's built-in HLS player falls back on
its first error. hls.js falls back when it reports a fatal error and can
recover from nonfatal ones. A media error while hls.js is attached moves to
the next MP4 URL and retries the stream. On the last URL, an element error
gets one second to recover or receive a fatal callback before the player
tries the MP4. Protected media gets three seconds so the authorization
check can return an age refusal. If the stream is the primary URL,
progressive alternatives are tried directly. A video with only the stream
shows its playback error instead: at the built-in player's first error, when
the hls.js deadline runs out, or after a fatal hls.js error in a browser that
cannot play HLS itself.
`checkMediaAuth` shares concurrent checks of a URL. It reuses answers about the
media itself (401, 403, 404, 410, 422) for ten minutes, and every other answer,
including successes and server errors, for one, so an age gate behind them is
soon noticed. Network errors are not kept.
The feed warms upcoming progressive videos one request at a time once its active
player has started, paused, or reached a playback error or age gate. The warmer
tracks the active playback ID so inline and fullscreen players cannot release each
other’s requests. Clips that start with HLS only receive an image hint. Video
warming stops during buffering and respects Save-Data. When a canonical MP4
or original returns 404 or 410, the warmer skips that exact URL for up to ten
minutes, retaining at most 40 misses. A preload miss never changes playback
order. The rendition may be ready by the time the viewer reaches the card.
Fullscreen mounts only the active clip and its immediate neighbors and
defers media setup for neighbors until they first become active. With Auto-play
on, the next clip buffers early so the advance is instant: in fullscreen once
the active clip has loaded or started, and in the video page's scrolling feed
as soon as Auto-play is on. Neither buffers early under Save-Data.
The SPA updates discovery titles and canonical URLs on client navigation through
`DiscoverySeo`; the homepage keeps its metadata in `Index`. Discovery titles and
descriptions come from `src/lib/discoveryMeta.ts`, which Cloudflare's function
and Fastly's crawler responses and feed template share.
On Fastly, the homepage copy comes from
[`compute-js/src/siteCopy.js`](./compute-js/src/siteCopy.js), which the feed
templates, the shell defaults, and the apex crawler response in
`compute-js/src/crawlerHandlers.js` share. The SPA fallback `index.html` repeats
it, and Cloudflare's `functions/[[path]].ts` uses `getDefaultPageMeta` in
`src/lib/serverSocialMeta.ts` for the homepage and generic fallback; tests keep
these paths aligned.
Fastly's static OG cards for hashtag, search, and download use one hour of
shared-cache freshness and one hour of stale-while-revalidate. Hashtag cards
use the brand image without a Funnelcake lookup. Dynamic OG cards retain the
five-minute policy so the longer cache does not extend the lifetime of removed
profile metadata or video thumbnails.
divine-router sends the apex and every vanity subdomain to this worker under
one backend `Host`, passing the visitor's host in `X-Original-Host` and
`X-Forwarded-Host`. `/sw.js`, `/api/auth/time`, `/api/report` and
`/api/auth/persist-cookie` are answered before the subdomain branch, so they
work the same on every host. The subdomain branch then answers every other
path, so `index.js` adds both headers to `Vary` on every response
([`compute-js/src/hostCachePolicy.js`](./compute-js/src/hostCachePolicy.js)),
keeping any tokens already there. Every subdomain response with a 4xx or 5xx
status, such as `Profile not found`, is `private, no-store` so a shared cache
never serves it at `/` on the apex. `.well-known` misses on any host and
errors that escape a handler get the same `no-store` 404 or 500. So does a
missing file under `/assets/`, which must never fall back to the app's HTML: a
tab left open across a deploy would load that HTML as a script.
`compute-js/src/index.test.js` sends
requests through the worker entry point to pin both rules.
Templates with distinct crawler responses vary by host, user agent and the
router's `X-Divine-Client-Class`. User-agent variance keeps crawler and browser
responses separate in downstream caches, where incoming requests lack the
router's internal header. Bare vanity-subdomain profiles serve the same HTML
to crawlers and browsers. Templates that offer gzip vary by `Accept-Encoding`
for both compressed and uncompressed responses.

The CSP therefore exists as **two copies**: the meta tag in `index.html` and
`SHELL_CSP` in `shell.js`. They must stay byte-identical. A directive present
in one and not the other makes a feature work on some routes and fail silently
on others, with no server-side error — the failure surfaces only as a blocked
request in the visitor's console.

- `index.html` is the source of truth. Edit it, then copy the same string into
  `SHELL_CSP`.
- [`tests/csp-single-source.test.ts`](./tests/csp-single-source.test.ts) fails
  the build if they diverge.
- [`scripts/verify-live-bundle.mjs`](./scripts/verify-live-bundle.mjs) checks
  the policy the edge actually serves after deploy, because the two halves ship
  separately: `fastly:deploy` publishes the Wasm worker carrying `SHELL_CSP`,
  `fastly:publish` pushes `index.html` to the KV store. Run **both**.

Note the app-shell CSP is meta-only — the shell routes carry no CSP response
header, so `report-uri` and `report-to` are ignored and violations are never
reported back. (The embed routes are the exception: they are separate static documents, and
the worker sets a `frame-ancestors *` response header on them — the `/embed`
widget via [`compute-js/src/embedWidget.js`](./compute-js/src/embedWidget.js),
the `/embed/:id` oEmbed player inline in `index.js`.)

## Key Dependencies

`@nostrify/nostrify` and `@nostrify/react` provide the Nostr protocol client
and React bindings. `@divinevideo/login` handles authentication.
`@tanstack/react-query` manages server state. `react-router-dom` handles
client-side routing. `@radix-ui/*` provides headless UI primitives.
`react-hook-form`, `@hookform/resolvers`, and `zod` handle forms and
validation. `i18next` and `react-i18next` power internationalization across 20
locales. `@fontsource-variable/inter` supplies typography.
`@phosphor-icons/react` is the icon library (migrated from lucide-react).
`hls.js` handles HLS video playback and is dynamically imported on demand when
an HLS stream is played. `@sentry/react` tracks errors when `VITE_SENTRY_DSN`
is configured at build time.
`@unhead/react` manages the document head. `sonner` and `vaul` provide toast
and drawer UI. `vite-plugin-pwa` generates the PWA service worker.

### Account Archive Export

The `/exit/start` flow reads raw signed events through the owner-export API and
builds archive metadata in `src/lib/exit/`. Its media option writes a store-only
Zip64 archive directly to a user-selected file, downloads one unique blob at a
time, verifies advertised SHA-256 hashes, and records partial failures without
changing signed events. Bare media requests follow content-delivery redirects,
while requests carrying viewer authorization refuse redirects and are retried
only for the exact `https://media.divine.video` origin; third-party media
requests remain bare. The completed archive omits an empty checksum file, adds
a readable failure report for downloads and quarantined hash mismatches, and
keeps the final on-screen result aligned with the media actually saved. Media
discovery reads URL-bearing event tags plus the `picture` and `banner` fields in
kind-0 profile metadata.

The same page shows the signed-in account's full npub and separates hosted,
local-nsec, and external-signer key ownership. Hosted accounts may export their
nsec through Keycast's password-confirmed `/api/user/export-key` endpoint. The
secret exists only in transient component state, is cleared on hide or account
change, and is never added to the archive. Keycast remains authoritative for
raw-key policy: a policy denial changes only the key section and leaves every
other portability step available.

The same page can lazily check for a private pre-ban snapshot and redeem it with
the signed-in owner's NIP-98 proof. Snapshot status and redemption keep their
lifecycle validation and HTTP error classification in
[`banSnapshotClient.ts`](./src/lib/exit/banSnapshotClient.ts); ordinary and
snapshot exports share only signed GET transport, event-envelope validation,
and the bounded cursor walk. Every page URL is completed before signing so the
NIP-98 `u` tag includes the enforcement id and opaque cursor. Recovered events
enter the existing archive, media verification, mirror, and republish pipeline.
The manifest records snapshot provenance, while partial pages remain usable if
the snapshot expires or becomes unavailable during retrieval.

Additive moderation annotations are accumulated across pages, while the
withheld-event acknowledgement is accepted only from the terminal page. The
manifest records supported, incomplete, and unsupported metadata distinctly;
`events.json` keeps the bare signed events unchanged.

After an archive is built, the same page can mirror its unique source blobs to a
custom HTTPS Blossom destination with BUD-04 `PUT /mirror`. Destination URLs
normalize to the domain root because BUD-01 serves every Blossom endpoint there.
The first eligible
copy is the destination capability canary, kind-24242 upload authorization is
scoped to one advertised hash, and later file failures do not stop the remaining
copies. Hashless profile images are read through a five-megabyte streaming cap,
hashed in the browser, and sent through BUD-02 `PUT /upload`; other hashless
media and generated HLS manifests are skipped. Source-advertised hashes,
browser-computed upload hashes, descriptor hashes, and redirect-aware `HEAD`
readback results remain distinct. Confirmed copy results also establish
the delivery origins used by republish summaries. Those origins come from the
destination-provided copy descriptor because Blossom servers may deliver through
a separate CDN; HTTPS and readback are validated, but ownership by the typed
destination is not independently established. The summary therefore trusts the
chosen destination's reported delivery origin. An unconfirmed result for a
specific URL remains conservative even when another copy confirms that origin.

After mirroring finishes, the page can republish durable public events to one
custom `wss://` relay. Migration writes use a standalone authenticated relay
session instead of the app's `NPool`; the same session primitive also publishes
the discovery pointers described below. Only media with a confirmed destination
result is rewritten, while already-hosted destination URLs affect reporting
without changing or re-signing the exported event.
Changed replaceable and addressable events are re-signed with the move run's
timestamp, falling back to one second past the original when that original is
already newer. The migrated copy therefore supersedes the old media references
deterministically, and a later move run supersedes an earlier one. Other changed
events keep their original timestamp.
Referenced owner events are prepared first so `e`, `E`, and `q` tags keep
pointing at valid event IDs, and unchanged events retain their original ID and
signature.
Encrypted messages, ephemeral or authentication events, deletion requests,
and vanish requests are skipped. Relay refusals remain per-event results and
do not stop unrelated publishes.

The moving flow also states the boundary of that rewrite: copies already held
by independent relays are not updated or removed, and their original media
links may continue loading files from Divine.

Before preparing the event graph, the move flow reads the destination's NIP-11
`created_at_lower_limit`. When the relay does not declare one, the flow assumes
the common three-year admission window. NIP-71 videos older than that window
are re-signed with the current event timestamp before references are rewritten;
their original publication time remains in `published_at`. This age rule covers
video kinds only: no other kind is given video-specific metadata or re-dated to
satisfy a relay's age policy.

Once at least one event is present at the destination relay, the page can publish
destination-only discovery metadata: a NIP-65 kind-10002 relay list and a BUD-03
kind-10063 Blossom server list. Each pointer is signed once, then published to
the destination and the public metadata relays that other clients query. Divine's
own relay is one of those publication targets so an app that knows the old home
can follow the move, but it never counts toward discovery: the UI reports success
only when a metadata relay outside Divine accepts the pointer. Replacement
timestamps explicitly exceed the owner's archived pointer, and a pointer that
would require more than one second of future clock skew blocks that publication
rather than relying on relay tie-breaking or guessing the destination's clock
policy.

## Linting

ESLint 9 with TypeScript, React Hooks, HTML, and three custom rules in
[`eslint-rules/`](./eslint-rules/):

- [`no-inline-script`](./eslint-rules/no-inline-script.js): prevents inline
  `<script>` tags in HTML
- [`no-placeholder-comments`](./eslint-rules/no-placeholder-comments.js):
  catches TODO/FIXME without issue tracking
- [`require-webmanifest`](./eslint-rules/require-webmanifest.js): enforces web
  manifest presence

## Testing

Unit tests use Vitest with `@testing-library/react` on jsdom. Setup lives in
[`src/test/setup.ts`](./src/test/setup.ts), and [`vite.config.ts`](./vite.config.ts)
declares the root Vitest project. Test setup copies Node TextEncoder output
into a same-realm Uint8Array for real cryptographic round trips. Tests colocate with source as
`*.test.ts` or `*.test.tsx`. Visual regression uses Playwright with snapshot
assertions via `npm run test:visual`. The CI gate runs `npm run test`, which
executes type-check, lint, unit tests, then build.

## Naming Conventions

Components use `PascalCase.tsx`. Hooks use `useX.ts`. Pages use `*Page.tsx`.
Tests use `*.test.ts(x)` next to the file under test. Utilities use
`camelCase.ts`.

## External Integrations

Nostr relays are configured in [`src/config/relays.ts`](./src/config/relays.ts).
Firebase Analytics and product analytics remain inactive without explicit
consent; the public app does not load a cookie banner or tracking script at
startup. First-party newsletter signup forms post directly to `newsletter.divine.video`. Sentry handles
error tracking. Media assets come from cdn.divine.video. Content moderation
uses moderation-api.divine.video.

### Built-in wallet and zaps

A first-pass Cashu ecash wallet and zap button, switched off unless the build
sets `VITE_CASHU_WALLET_ENABLED=true`. With the variable unset, the wallet
engine, the Cashu library and the zap button are not in the production build,
and no wallet code loads at startup: the wallet panel and the zap dialog are
emitted as their own chunks, which nothing requests. Keep it that way. The
account menu loads the panel with `lazy()` and, for a signed-in user, fetches
its code once the page is idle. The desktop sidebar's wallet entry
([`src/components/SidebarWalletEntry.tsx`](./src/components/SidebarWalletEntry.tsx))
fetches it on the first click if that has not happened yet, and video cards
take their zap target from [`src/lib/zaps/zapTarget.ts`](./src/lib/zaps/zapTarget.ts),
which holds no Lightning or network code.

| Build variable | Effect |
|---|---|
| `VITE_CASHU_WALLET_ENABLED` | Shows the wallet panel in the account menu, a wallet entry in the desktop sidebar's navigation, and the zap button on video cards. |
| `VITE_CASHU_DEFAULT_MINTS` | Comma-separated mint URLs. Empty by default: a mint holds users' funds, so none is assumed, and a wallet is created when the user adds one. When set, a hosted account gets a wallet with these mints at sign-in, but only once every relay that might hold a wallet for it has answered that it holds none (see below); otherwise, and for any other account, the first mint is prefilled in the add-mint form. |
| `VITE_CASHU_NUTZAPS_ENABLED` | Sends zaps as NIP-61 nutzaps where the recipient shares a mint, publishes the account's kind 10019 so others can send them, and collects incoming ones. Keep off until the Divine relay accepts kind 9321: until then a nutzap cannot be delivered there, and advertising a wallet would invite ecash that never arrives. |
| `VITE_CASHU_LIGHTNING_ADDRESS_API` | Origin of the name server's Lightning address API, over https (or loopback http in Vite dev). Unset by default, and then the wallet never contacts that server. When set, a loaded wallet registers its key there and collects what was paid to the account's Lightning address. Keep unset for real funds until `divine-name-server` enables Lightning addresses and adds conditional registration writes (`PUT`/`DELETE` preconditions). |

- [`src/lib/cashu/`](./src/lib/cashu) is the engine. `wallet.ts` holds the
  rules that keep ecash from being lost; `mint.ts` is the only file that
  imports `@cashu/cashu-ts` (pinned to an exact version, loaded on demand);
  `walletStore.ts` is the per-account record in IndexedDB;
  `nip60.ts` and `nip61.ts` encode the wallet, token and nutzap events;
  `relayRead.ts` is a relay read that succeeds only on the relay's own EOSE.
  `testVectors.ts` holds the interop vectors shared with the mobile client.
- [`src/hooks/useCashuWallet.ts`](./src/hooks/useCashuWallet.ts) gives React
  one wallet per signed-in account. An account gets a wallet only once two
  things are confirmed: it is not a protected minor, and it is not suspended,
  banned or closed (see "Accounts that may not send or receive" below). While
  either is unknown there is no wallet. Hosted and local-key accounts load
  their wallet at sign-in; extension and bunker accounts load it when the
  wallet panel or a zap dialog opens, so signing in raises no approval prompts.
- [`src/hooks/useZaps.ts`](./src/hooks/useZaps.ts) pays a zap by the first of:
  nutzap, Divine wallet, Nostr Wallet Connect, WebLN, then a QR invoice. It
  reads the recipient's kind-10019 nutzap info from Funnelcake REST
  (`GET /api/users/{pubkey}/events/10019`, `no-store`) via
  [`src/lib/zaps/nutzapInfo.ts`](./src/lib/zaps/nutzapInfo.ts), verifying the
  event signature and author pubkey first (treating an authentically signed
  expired or empty winner, or Funnelcake `404 Event not found`/`403`, as
  terminal without falling back to an older relay revision) and falling back to
  an EOSE-complete primary relay WebSocket read (`readUntilEose`) when REST is
  unavailable. `useZaps` keeps its send lookup out of the observer cache,
  resolves live LNURL zap eligibility (`allowsNostr` + `https:` `callback` +
  BIP-340 `nostrPubkey`) and sat mint support on kind 10019 before enabling the
  send form, and revalidates kind 10019 inside the wallet lock (after settling
  any earlier pending send, before committing `sendLocked`) so replaced,
  withdrawn, or expired routing is never used. `useAuthor` and
  `useBatchedAuthors` propagate `profile.lud06` from Funnelcake profile/bulk
  responses; `VideoCard` keeps `ZapButton` mounted whenever the wallet feature
  flag is on because Funnelcake's `has_nutzap_info: false` is non-authoritative
  and keeping `ZapButton` mounted preserves both verified zap history and any
  open `ZapDialog` holding an issued invoice. It
  moves to the next only after a definite failure: for the Divine wallet, one
  the mint confirms; for Nostr Wallet Connect, a failure before the request
  was sent or a NIP-47 error code with which a wallet declines to attempt the
  payment ([`src/lib/zaps/nwcOutcome.ts`](./src/lib/zaps/nwcOutcome.ts); the
  wording of an error is never used). Anything else stops there, so the same
  invoice is not paid twice. The invoice a creator's Lightning service returns
  is decoded and refused unless it is for exactly the amount asked
  ([`src/lib/zaps/zapRequest.ts`](./src/lib/zaps/zapRequest.ts)), and the
  wallet is given that amount as a ceiling. LNURL bech32 addresses must have a
  valid checksum, the LNURL prefix, and at most 2048 characters before an
  HTTPS metadata lookup.
- [`src/hooks/useVideoZaps.ts`](./src/hooks/useVideoZaps.ts) and
  [`src/lib/zaps/verifyVideoZaps.ts`](./src/lib/zaps/verifyVideoZaps.ts) load
  keyset-paginated raw kind-9321 and kind-9735 receipts from
  `GET /api/videos/{id}/zaps` (preserving authoritative `403` and
  `Video not found` `404` denials on both initial and cursor loads, preserving
  loaded REST pages across transient refresh outages, and falling back to
  EOSE-complete WebSocket reads on initial REST unavailability) when the lazy
  `ZapDialog` opens on a video. Historical `e`-tag revisions are confirmed via
  single-ID relay lookup with `GET /api/event/{id}` fallback.
  Observer verification remains fail-closed under NIP-57 Appendix F and NIP-61
  D11 (never counting receipts without authenticated creator routing).
  Funnelcake's `GET /api/users/{pubkey}/events/10019` returns `404 Event not found`
  once a creator's kind `10019` is deleted or NIP-40 expired, so Cashu receipts
  fail closed after Funnelcake hides routing; if a relay fallback returns an
  authentically signed NIP-40 expired kind `10019`, send routing treats it as
  terminal `null` while observer verification checks `created_at < expiresAt`.
  For Lightning, LNURL `nostrPubkey` (validated as a BIP-340 secp256k1 point)
  is read via `resolveZapReceiptAuthorizer` even if `allowsNostr` is now false.
  Specifically, NIP-57 receipts require signer authorization against the
  recipient's LNURL `nostrPubkey` (8-second timeout), valid outer and embedded
  kind-9734 signatures carrying identical single-recipient/single-video targets,
  mandatory BOLT11 `description_hash` and `payment_hash` checks, and exact
  amount matching; NIP-61 nutzaps require a valid signature, unambiguous target
  match, recipient kind-10019 mint and unconditional single-key P2PK lock match
  (with no duplicate NUT-11 tags), per-proof secret deduplication, and observer
  NUT-12 DLEQ verification (`verifyObserverDleq`, caching verified `sat`
  keysets and refreshing `/v1/keysets` once on a warm miss, at most every
  5 seconds per mint) enforcing
  `redirect: 'error'` and an 8-second per-mint budget strictly on default mints
  and the viewer's own wallet mints. Because NUT-12 DLEQ establishes mint
  issuance to the creator's wallet rather than exclusive sender or video
  attribution, public `9321` display rows omit unverified sender/comment
  attribution, display a neutral Cashu nutzap label, and keep wallet-verified
  Cashu totals (`cashuTotalSats`) labeled separately from video-attributed
  Lightning zap totals (`lightningTotalSats`). The dynamic `@/lib/cashu/mint`
  import stays build-time gated on `isCashuWalletEnabled()`, so a flag-off
  build drops it from the zap dialog's chunk. The build still emits the `mint`
  and `cashu-ts` chunks for the wallet's own lazy import.
- [`src/lib/cashu/lightningAddress.ts`](./src/lib/cashu/lightningAddress.ts)
  is the client for the name server's Lightning address API (5 endpoints:
  `GET`/`PUT`/`DELETE /api/lightning/wallet`, `GET /api/lightning/quotes`,
  `POST /api/lightning/quotes/collected`), and
  `CashuWallet.syncLightningAddress()` uses it. For this wallet endpoint the
  Sentry HTTP integration defers GET 404 and PUT 409 classification to the
  client. Only the name server's explicit missing registration and inactive
  username responses are routine. Unexpected answers throw and the wallet
  reports the failed step through its existing warning.
  The server hands a payer an
  invoice from one of the wallet's mints, locked to the wallet key (NUT-20),
  and lists the quote to the account; it never holds the money. The wallet
  registers only durable mints persisted in kind 17375 (never ephemeral
  local-only balance mints) that it can collect from, refreshing mint
  capabilities (NUT-09 and an active supported sat keyset) before registering or
  minting. If the registered mint no longer qualifies, the wallet fails over to
  another eligible durable mint; when no replacement qualifies, it avoids
  sending an unconditional `DELETE`. Before first registration or overwriting a
  different registered key, it reconciles kind 17375 from the relay, requires
  relay confirmation (unless the server names a known retired key of ours), and
  re-checks the server registration and kind 17375 after mint capability checks
  so a slow check cannot clobber a newer device's registration. Strict atomic
  compare-and-swap across simultaneous `PUT`s and conditional `DELETE` on mint
  retirement remain server-side follow-ups in `divine-name-server` before real
  funds. It treats the list as data: it acts on a quote only on a mint the
  active wallet or a replaced wallet event for that key uses, for a key it
  holds, and only after the mint itself reports the quote locked to that key.
  The amount is the mint's (using remaining `amount_paid - amount_issued` when
  both counters are present). A quote is reported back, which takes it off the
  list, only after its ecash is saved and a fresh mint read confirms `ISSUED`
  with all recorded requests settled, when the mint already gives an internally
  consistent `ISSUED` answer with all recorded requests settled, or when the
  mint returns an explicit, consistent unpaid answer an hour after its invoice
  expired. Minting a paid quote is recorded before the request is sent, like any other request that
  creates ecash, so a lost answer is recovered the same way. Such a record has
  no deposit of the wallet's own behind it, and the server stops listing a quote
  once any holder of the key reports it, so the record itself is what brings
  the question back: on load, on refresh and before each sync, the wallet asks
  the mint about every quote it holds only a record for, settles the records
  once the quote is issued, and still attempts NUT-09 restore if the quote
  endpoint fails or purged the quote (tracking quote-endpoint and
  restore-endpoint failures independently and keeping the record if restore is
  inconclusive). Each run handles at most five pages of the list (1,000 quotes)
  and caps unreachable quote checks at two per mint per pass; a longer list is
  continued by the next run, until the page is reloaded. The sync runs when an
  already-ready wallet loads (at sign-in, and when the wallet panel or a zap
  dialog opens); adding a first mint makes the wallet ready and registers on
  the next load. A payment that arrives in between shows up at the next sync.
  Extension and bunker accounts are left out for now: every run signs at least
  two requests, and those signers would ask the user to approve each one.
  Nothing shows the address in the app yet.
- [`src/hooks/useLightningAddressRetraction.ts`](./src/hooks/useLightningAddressRetraction.ts)
  removes the registration of an account Keycast marks as a minor. The name
  server also removes registrations and rejects subsequent writes when it
  receives the mark through its own registry. The web hook covers an account
  whose hosted session learns of the mark before the name server does. The
  hook runs at the app root, needs no wallet, and sends one signed `DELETE`
  when it sees the mark, repeating every two minutes only while that fails.
  It acts only when the current account is the hosted account the mark
  belongs to: with an expired hosted session the app falls back to another
  stored login while the mark is still remembered, and that login's
  registration must not be touched. The signed request must also match the
  marked account, and a mark lifted during signing cancels the removal.
  The hook is the web client's only sender of removal requests. It removes
  again whenever something changes: the mark, the account, its signer, or a
  wallet reporting (through
  [`lightningRegistrationSignal.ts`](./src/lib/cashu/lightningRegistrationSignal.ts))
  that a registration request for that account was answered or lost. The
  last case is a registration already on its way when the mark arrived: the
  removal can reach the server first, and the registration then lands behind
  it. The wallet does not remove it itself, because the wallet may be out of
  date by then: the app drops a wallet, without pausing it, when its account
  signs out or another signs in. A dropped wallet is told so and registers
  nothing more. A wallet is kept while a sign-in is still being looked up,
  which is how a zap dialog or wallet panel starts each time it opens under a
  hosted session, and how a session renewal looks: the account keeps the one
  wallet, so a restriction that arrives with the renewal pauses it. A
  registration signed and sent inside the renewal itself, before the renewed
  session is known, is removed by the hook like any other.
  The wallet also checks it is not paused before preparing and again after
  signing a registration request. A registration request whose answer never
  reaches the browser, or one sent by another client, can still leave a
  registration until the hook next runs or the name server receives the mark.
  If the mark is lifted while a
  removal is on its way, the wallet registers again after a successful or
  unanswered removal if the same hosted account is still current and allowed
  to receive. Recovery waits for the same hosted account's wallet to become
  available without opening a wallet or initiating a standing check of its
  own. Switching between a manual and hosted login replaces the wallet
  instance so it uses the current login's wallet creation policy. A hosted
  session renewal for the same key keeps its wallet. A released instance
  cannot start saving an automatically created wallet. A wallet write already
  submitted may finish. When Lightning is
  configured, changing whether the signer prompts replaces the wallet
  instance so background work cannot invoke the prompting signer. Resuming
  a paused hosted wallet queues a fresh registration sync after any sync already running,
  in case the removal finished while the wallet was paused.
  If the account context changes while a zap is opening the wallet, the zap
  stops before falling back to an outside wallet without checking earlier
  nutzap payments.
  Sentry drops expected 401 and 429 responses and omits breadcrumbs for the
  removal request and its error report. Development builds with the
  Lightning API configured also disable Sentry Replay to prevent the
  recording from linking to the removal report.
  Unexpected removal responses retain the HTTP diagnostic without account
  identifiers or session context.
  The hook is mounted only where the wallet is switched on
  (`VITE_CASHU_WALLET_ENABLED`), so switching the web wallet off also stops
  the removal.
  It applies to the mark alone: a suspended or banned account keeps its
  registration, which the server refuses to resolve while the restriction
  lasts. The web hook takes effect when the account opens the wallet-enabled
  web app. Name-server enforcement is independent of web usage.

Wallet state is the user's own NIP-60 events on the Divine relay (kind 17375,
encrypted to self, and kind 10019 when nutzaps are on), plus a per-account
record in IndexedDB that is written before anything is published. IndexedDB
rather than `localStorage` because each change is one read-modify-write
transaction that every tab sees at once; wallet operations are also taken one
at a time across tabs with a Web Lock, and in a browser without Web Locks the
wallet is unavailable. A tab does not see another tab's change until it next
does something itself. That local record is not encrypted and is not cleared
on sign-out.

A wallet key is created only when the relay has positively answered that the
account has no kind 17375 event and this browser has not already created one;
an unanswered read or an undecryptable event leaves the wallet untouched. A
wallet is created without being asked only for a hosted account, and only
after the account's relay list (kind 10002) has been read and every relay it
names, along with the app's profile relays, has answered that it holds no
wallet: a hosted key can be an imported key with a wallet already. A wallet
found on one of those relays is adopted and copied to the Divine relay as is.
If any of them does not answer, or the account names more relays than are
checked, no wallet is created until the user adds a mint. Adding a mint
checks again for an existing wallet, then stores the signed wallet event and
mint list together before publishing the event.

A token event (kind 7375) is replaced or deleted only when every proof in it
was read and is either in the wallet or confirmed spent. An event written by
another app that holds anything this client could not read is used for what it
can read and otherwise left alone. On import from `localStorage`, token events
previously marked for deletion are checked again under this rule.

A deposit, a swap and a nutzap collection each ask a mint to sign new ecash.
The outputs of such a request are stored before it is sent, and the record is
removed in the same write that stores the result. If the answer never arrives,
the wallet asks the mint which of those outputs it signed (NUT-09 restore) and
rebuilds the ecash, at once or on a later load.

- "The mint could not be asked" is never read as "nothing was issued". The
  record stays, for as long as it takes, and so does an answer that covers
  only part of a request. The mint is asked about a whole request at once.
- A request the mint has signed nothing for may still arrive. For three
  minutes after the mint first says so, that deposit or nutzap is not asked
  for again. After that a swap's record is forgotten. A deposit's is kept
  until the deposit is in, because a quote is issued only once and the old
  request may still be the one the mint carries out. When collecting a
  deposit the quote's state is asked first and the recorded requests second,
  so a request that lands in between is seen.
- While an earlier nutzap to a target is unsettled (its locking request not
  heard back from, or locked and waiting for a signature, or signed and not
  yet taken by a relay) the zap is reported as pending, never as failed, and
  nothing else is paid to that target: `useZaps` asks the wallet about an
  earlier nutzap before it picks any way of paying. A video is the same
  target after an edit; it is told by its address. If the earlier nutzap went
  through it is delivered, and reported for the amount it was. Finding that
  nothing is in the way is one read of the stored record and does not wait
  for the wallet's turn. A mint that cannot be asked holds a target up for an
  hour at most; after that the user may pay another way, the record is kept,
  and the nutzap is still delivered if the mint answers later, so both can
  then go through.
- A refusal by the mint does not prove the request failed: the library
  re-sends a request after a network error (on mints that advertise NUT-19),
  and the copy can be refused when the first went through. The wallet asks
  what was signed even then.
- Ecash is not brought into a mint that does not offer NUT-09, nor locked
  there for a nutzap: such a mint cannot be added, deposited to, sent
  nutzaps from, or collect them, and is taken out of the account's kind
  10019. When updating an event for the same wallet key, the app preserves
  other devices’ relay hints and mint units. Ecash already held at a mint
  without NUT-09 can still pay a Lightning invoice, without this protection.
- A request to a mint is given a minute; a Lightning payment, which a mint
  answers only once it has settled, is given five. On a mint that advertises
  NUT-19 the library repeats a timed-out request, so a payment can keep the
  wallet busy for several times that.
- Connection failures, timeouts, server errors, and rate limits count toward
  the two-failure limit per mint when processing waiting records and nutzaps.
  Other client errors leave the remaining records eligible.

Deposit and Lightning payment quotes are tracked per mint because different
mints can issue the same quote ID. Recovery cannot return the unused fee
reserve if a Lightning payment response is lost or its change cannot be saved.

#### Accounts that may not send or receive

The decision, shared with the mobile app: a protected minor, and an account
that is suspended, banned or closed, can neither send nor receive zaps.

- **Standing.** [`src/hooks/useAccountEnforcement.ts`](./src/hooks/useAccountEnforcement.ts)
  reads `GET /api/users/{pubkey}/status` from Funnelcake
  ([`src/lib/accountStatus.ts`](./src/lib/accountStatus.ts)). The route
  answers only to a request signed by the account (NIP-98). Only `active` is
  clearance. `suspended` and `banned` are a restriction, and so is a
  deactivated account, which the route reports as `suspended`. Anything else
  (a failed request, a status this client does not know, an answer for another
  account) is unknown, and unknown is not clearance. A failed check drops an
  earlier clearance. A restriction confirmed during a page session stays in
  force until the server confirms it is lifted, so a later failed check cannot
  undo it.
- **Who asks, and how often.** The check is a signed request, so it is not
  made by every component that needs the answer. One instance at the app root
  asks for accounts whose signer does not prompt: once when the account is
  known, again when the tab regains focus with an answer over a minute old,
  and once a minute after a failed check until one succeeds. Whatever the
  person has open (the zap dialog while it is open, the wallet panel) asks
  too, and brings a stale answer up to date as it opens. Loading the wallet,
  which collects incoming nutzaps, settles the standing first for the same
  reason: a tab that simply stays open asks nothing. Being offline is a failed check at once, so nothing waits for the
  network and then acts. Everything else only reads the shared answer; the
  zap button on each card never asks. Before each zap, `confirm()` asks again
  if the answer is over a minute old. That per-zap check is what bounds how
  long an account restricted mid-session can go on sending: about a minute,
  plus the time the server's own answer may lag.
- **Sending.** `useZaps` checks the account's standing before it tries any way
  of paying, so a restricted account cannot zap through Nostr Wallet Connect,
  WebLN or a QR invoice either. It asks again just before the built-in wallet
  sends a nutzap or pays an invoice: fetching the routing or the invoice can
  take seconds, and the wallet stops by itself only when it is paused, which a
  new signer or another account signing in does not do. It asks once more
  before an outside wallet pays. Nostr Wallet Connect asks again right before
  it sends, because the first payment after a page load has to fetch its
  wallet tools first. The zap asks again before WebLN when Nostr Wallet Connect
  was tried and failed, and before it shows the invoice to pay by hand when an
  outside wallet was tried and failed. A refusal at any of these, or a check
  that cannot answer, ends the zap, with no other way of paying instead. A
  built-in wallet that answers "paused" ends the zap too. Each check reads the minor verdict as it is
  at that moment, not as it was when the zap began. A check made after the zap
  dialog has unmounted (closing it does not unmount it; the zap button hiding,
  or leaving the page, does), or after the account or its signer changed (a
  hosted session renewal replaces the signer), answers that the account could
  not be checked, so the zap is refused rather than paid on an old verdict. The zap
  is marked as in progress before
  the first check, so a second tap on that button cannot start a second
  payment. The zap then opens the wallet as it is now; it waits only for a
  wallet's first load, for four seconds at most, and never looks again for a
  wallet already found absent. The zap
  button is hidden only for an account known to be restricted. While the
  standing is unknown the button stays and the zap is refused with a message
  that says the account could not be checked.
- **Signers that prompt.** For an extension or bunker signer nothing is asked
  at sign-in. The check is made when the person opens the zap dialog or the
  wallet panel, when they zap, and never on a timer or on return to the tab;
  it is not retried after a refusal. A restricted account of
  this kind that only browses is therefore not known to be restricted, and its
  receive record is not withdrawn here until it opens one of those. The relay
  already hides a suspended or banned author's events from readers, which is
  what keeps that from mattering much; a protected minor is known without a
  signed request.
- **Receiving.** A restricted account's nutzap receive record (kind 10019) is
  withdrawn by [`src/lib/cashu/nutzapRetraction.ts`](./src/lib/cashu/nutzapRetraction.ts):
  a NIP-09 deletion naming each known copy (`e`), the record's address
  (`a`, `10019:<pubkey>:`) and its kind (`k`), the same tags and content the
  mobile app publishes. It needs no wallet key, so
  [`useNutzapRetraction`](./src/hooks/useNutzapRetraction.ts) runs it from the
  app root for accounts that have no wallet open, and repeats it every two
  minutes until it is done. Done means the account's relay accepted a deletion
  made after a completed read of what that relay serves: the Divine relay
  deletes a kind 10019 by event ID only, so a deletion that names just the
  address is sent but does not count. When the relay confirms there is no
  record and this browser holds none, nothing is signed. The signed deletion
  is kept in the wallet record: it is re-sent unchanged while it still covers
  what the relay serves, and while it is there no receive record dated at or
  before it counts as published, so the wallet never puts the old record back.
  Only a confirmed restriction withdraws the record; an unknown standing does
  not. A signer that prompts is asked for the deletion once per page view; if
  the person declines, it is not asked again until the next one. If the
  restriction is lifted while a withdrawal is under way, the withdrawal stops
  before anything more is stored or published; one that had already reached
  the relay makes the wallet resume once more, so the record comes back.
- **An open wallet.** `CashuWalletDeps.paused` is asked at the start of every
  send, collection, deposit, mint addition, Lightning address sync and
  receive-record publish, so a wallet already loaded stops as soon as this tab
  learns of the restriction. What it holds is left where it is.
- **Lifting.** When the server confirms the restriction is gone, the wallet
  publishes a fresh receive record dated after the withdrawal: on load, or
  through `resume()` for a wallet that stayed loaded through the pause. A
  browser that holds an old copy of the record and no note of the withdrawal
  (another device did it) signs a fresh one once its copy has gone unserved
  for ten minutes, which is longer than the relay ever takes to serve an
  event. It does that once: if the fresh one goes unserved too, the relay is
  not serving this account's record at all, and no more are signed.
- **When the check fails.** The wallet panel says the account could not be
  checked and offers to try again; it does not call that a pause. The wallet
  is closed until a check succeeds.

- **Blocked and muted senders.** Nutzaps from accounts on this account's mute
  or legacy block list are not collected unasked. `claimNutzaps` leaves them
  exactly as they were (nothing is asked of the mint and nothing is recorded),
  so they stay claimable, and the wallet panel shows how much is waiting with a
  control to collect it. What is shown as waiting stays until it is actually
  collected or confirmed unredeemable: a mint failure, an unconfirmed answer,
  or an incomplete kind 9321 relay read does not clear it, while an invalid
  DLEQ check during manual collection records the event so it is not counted
  again. Only a signature that fails counts as invalid: `verifyDleq` throws
  when it cannot get the mint's keys for the proof's keyset, so a nutzap is
  never given up on because a key fetch failed. The list is the account's own
  ([`src/lib/zaps/blockedSenders.ts`](./src/lib/zaps/blockedSenders.ts)): the
  people on its mute list (kind 10000, where web stores blocks and mutes) and
  on its older kind 30000 `d=block` list (queried by `#d` on the account's
  relay), read with a read that must complete. For the mute list, the newer of
  the relay's copy and the copy this browser remembers is used whole; the two
  are never joined, so an unblock made here or on another device is not undone
  by an older copy. People who blocked this account are not on the list. If the
  list cannot be read, that pass collects nothing unasked: a list that failed
  to load is not an empty one. Entries encrypted in a list's content are not
  read.

Limits, on web:

- There is no withdraw or export screen, so a restricted account, or one whose
  standing cannot be checked, cannot move its balance out here. The mobile app
  keeps withdraw for these accounts.
- A Lightning address registration is not removed, because no address server
  is configured for web builds.
- The status route is a hard dependency of zapping and of the wallet. While it
  cannot be reached, nobody can zap or open a wallet on web, including people
  it had already cleared, from the first failed check on.
- The route accepts a signed request dated from 60 seconds in the past to 10
  seconds in the future, as every signed API route does. When signing falls
  back to device time, a device clock outside that range fails the check.
- Nothing here knows whether the person being zapped is a minor. That is for
  the servers that publish a creator's Lightning address and receive record.
- A second tab, or a browser just loaded, that has not yet learned of the
  restriction can publish a fresh receive record until it does.
- The guard against a second payment is per zap button. The same video has a
  button in the feed, on its own page and in search.

Use only fake-sats test mints with this build flag until this recovery work
has been through its own review and someone has decided to hold real funds
with it. It has been run against one mint implementation, on a test mint.

The Divine relay acknowledges an event about two and a half minutes before it
serves it back (measured December 2026), so a just-created wallet cannot be
confirmed by reading it. The wallet therefore keeps its own signed kind 17375
and 10019 events in the local record, treats them as existing, and re-sends
them unchanged until the relay serves them. Two devices that both sign in for
the first time inside that window each create a wallet; the newer one wins on
the relay, and the other device keeps its replaced key so nutzaps already
locked to it can still be collected.

The wallet calls hosts outside `*.divine.video`: the HTTPS API of the default
mints and of each mint the user adds, and the creator's LNURL-pay service. The
zap dialog contacts that service when it opens, to check that the creator
accepts NIP-57 zaps, and again to zap over Lightning; zap history contacts it
to verify Lightning receipts. Kinds 17375 and 7375, and the nutzaps addressed to the user (kind
9321 by `#p`), are read from the relay over WebSocket because the REST API does
not serve them. A creator's kind 10019 and a video's zap receipts come from
REST first, as described above. Those zap reads, and the `GET /api/event/{id}`
fallback that confirms older video revisions, neither read nor write the
shared Funnelcake circuit breaker: they try REST even while it is open, so a
slow zap route cannot send the feeds to the relay and a feed outage cannot
skip a REST visibility denial.

### Browser performance monitoring

Sentry uses React Router instrumentation to group page loads and in-app navigation by route template. `PagePerformanceProvider` records primary-content readiness for browsing pages, while `observeVideoStartup` records the first visible player's startup after play intent. Empty, error, timeout and cancelled outcomes remain distinct. The Sentry transport allows route templates and timing data in transaction and standalone span envelopes. Performance uploads run on the production apex hosts and in explicitly enabled local development. Preview builds use the standalone browser audit with telemetry disabled.

The standalone Playwright audit in `scripts/performance/` checks cold desktop/mobile page loads, primary content and advancing video. Its PR/nightly workflow writes anonymous reports with explicit coverage and missing-data outcomes. See [performance monitoring](docs/performance-monitoring.md) for measurement semantics and investigation steps.

### Product Analytics Contract

The cross-platform product-event vocabulary lives in the `divine-context`
repository and is generated from `analytics/event-contract.yaml` there. This
repository vendors the TypeScript output at
[`src/generated/productAnalytics.ts`](./src/generated/productAnalytics.ts) and
pins it in [`analytics-contract.lock`](./analytics-contract.lock), which records
the source-contract commit, generated-artifact commit, schema version, and
SHA-256 values for both the vendored manifest and artifact.

Do not hand-edit the vendored file. To take a new version, regenerate it
upstream, copy both the artifact and `analytics-contract.manifest.json` here,
and update the lock from that manifest.
`npm run analytics:contract:check` verifies the pin, and
`scripts/check-analytics-contract.test.mjs` runs the same check under
`npm run test`.

Product analytics remains off in normal production and preview builds. An
operator can use the existing Funnelcake API setting to select staging on a
`*.pages.dev` preview; that explicit combination turns product analytics on for
the staging test without reserving a `*.divine.video` hostname. Selecting
staging on a Divine user-facing domain does not turn collection on.

The web app currently produces five of the seven version-two events:
`landing_viewed`, `registration_started`, `navigation_context_recorded`,
`content_impression_recorded`, and `playback_session_recorded`. It does not
produce `onboarding_step_recorded` because web registration hands off to the
hosted login service, which owns onboarding, and it does not produce
`experiment_exposure` because the web app has no experiment assignment system
or exposure point yet.

`registration_started` means that the person deliberately reached the
registration surface: an explicit signup link may open it directly, or a
person in the sign-in dialog may choose the Register tab. Merely opening a
sign-in prompt does not count. For `content_impression_recorded`, `visible_ms`
is the uninterrupted visible time that qualified the impression (normally
about 1,000 ms on both web and mobile), not the video's total visible dwell
time. Playback dwell is recorded separately by `playback_session_recorded`.

Anonymous acquisition events use the anonymous endpoint. User activity uses a
NIP-98-signed request whose body and signature identify the account to
Funnelcake, even though the event itself has no public-key field. The browser
install and session identifiers are both replaced, and the pending queue is
cleared, on login, logout, account switch, or analytics-consent withdrawal.
This deliberately prevents Funnelcake from joining pre-login activity or two
accounts through a shared browser identifier. Re-consent starts a new browser
and session identity.

The browser queue is bounded and best effort. IndexedDB is preferred, with an
in-memory copy retained when a write fails. A permanent rejection of a
multi-event request is retried one event at a time so a malformed event cannot
delete valid neighbors. Numeric producer values are clamped to the shared
contract ranges before hashing and enqueueing. The contract lock also pins the
cross-language event-ID fixture, so its canonicalization vectors cannot drift
independently of the generated schema.

### Relay Routing

[`src/lib/relayRouting.ts`](./src/lib/relayRouting.ts) defines the
`reqRouter` and `eventRouter` factories used by
[`src/components/NostrProvider.tsx`](./src/components/NostrProvider.tsx).
Reads split filters into profile (kinds 0/3/10011), list
(30000/30001/30005), badge (8/30008/30009), video, and other groups;
each group is fanned out to its relay set. Owner-scoped list recovery reads
include enabled primary, configured, custom, and profile relays. Author-less
discovery keeps the existing ranked configured-relay scope, so public-relay
lists do not enter Trending or membership badges through this change.
Membership badges share one recent-lists query across video cards.
Publication routes exclude disabled relays, including equivalent URL spellings.
List reads also exclude disabled relays. Non-list reads retain their last-resort
primary fallback.
Video view events (kind 22236) go to at most one enabled relay. A Divine main
relay takes priority, followed by the Divine preset and then a custom main
relay. The publisher checks for an enabled destination before signing and
the router checks again before sending. Views pass through
[`src/lib/viewEventQueue.ts`](./src/lib/viewEventQueue.ts), which sends at most
one every two seconds, keeps the ten newest waiting, pauses when the relay
throttles, and sends up to five of the newest at once when the page is hidden. `AppRouter`
drops waiting and in-flight views as soon as a different sign-in starts.
A same-account token renewal preserves them. Each observation carries a unique
`view_id` tag so equal segments sent in one burst receive separate relay
acknowledgements.
While the relay is disconnected, a view waits for the connection
([`src/lib/relaySocket.ts`](./src/lib/relaySocket.ts)) instead of going into the socket's
buffer, which would send every view already given up on at once.
[`src/lib/cachedNostr.ts`](./src/lib/cachedNostr.ts) checks matching list
addresses and event IDs for owner-authored kind-5 deletion requests before
returning list events. Deletion queries target only returned list addresses
and event IDs, in a separate request; there is no network-wide deletion scan.
The provider shares its routing function with the cached client. Each selected
relay receives one list request, and addressable versions are merged using
NSet. The canonical primary and configured author-less discovery sources keep
the caller's full deadline (normally five seconds), so slow primary responses
are not cut off by the backup budget. Owner-scoped backup recovery and targeted
deletion phases are capped separately at 1.5 seconds. A stalled primary can
therefore hold a display read to the caller's deadline; completeness of its
answer takes priority over the earlier 1.5-second display cap.
The optional local deletion lookup is also capped at 1.5 seconds and reacts
to caller cancellation, so blocked
IndexedDB cannot hold a completed relay read open. Displays can use partial results.
A display read rejects only when every routed request rejects. The relay
pool's `NPool.query` does not reject when a relay fails or times out; it
resolves with whatever arrived, often nothing. So when every relay fails, a
display read through the pool still resolves empty, and its caller cannot
tell that from relays that hold no matching lists.
Membership mutations request complete reads and reject aborted owner or
participant lookups before publishing, rather than falling back to stale owner
membership. People-list metadata/member edits and duplicate-coordinate checks
before creation also require complete reads and reject cancellation, so stale
backup copies cannot replace newer membership or encrypted content. The shared
filtering lives in
[`src/lib/listEventDeletions.ts`](./src/lib/listEventDeletions.ts).
Deletion visibility is best effort: remote requests can be unavailable or
truncated, and locally persisted deletion events expire after the existing
two-hour default TTL. Known owner deletions hide older copies while available;
newer address recreations remain visible. This is not a permanent deletion
guarantee across browser reloads or relay outages.
When IndexedDB is unavailable, the hybrid event cache answers from memory, so
locally published deletion requests remain usable. When it is available,
IndexedDB stays authoritative and its per-kind TTL still turns an expired
event into a cache miss.
List creation, updates, and list-targeted deletions go through
[`src/lib/publishListToPrimary.ts`](./src/lib/publishListToPrimary.ts).
The hook signs once and requires acceptance from the canonical Divine primary
before reporting success. Transient failures get at most three attempts, each
with a fresh five-second deadline and delays of one then two seconds; explicit
permanent rejections are not retried. A disabled canonical primary fails before
signing. Existing fanout runs after primary acknowledgement as best-effort
replication, and its failure does not undo a successful primary save.
The cached client forwards directed relay options and deadlines unchanged;
local list-event cache writes are best effort and do not delay relay
acknowledgement. Non-list cache-write semantics remain unchanged.
Writes fan out to the primary relay plus `PROFILE_RELAYS`
for kind 0/3/10011, list kinds 30000/30001/30005, and NIP-09 deletion
requests whose `k` tag targets one of those list kinds. Other writes use
`PRESET_RELAYS` (capped at 5). **Mute lists (kind 10000) are write-restricted to
`{primary} ∪ PROFILE_RELAYS`** so the write set is aligned with the
read set and a user's populated list on a public relay is not
clobbered by a web-side write that the web read path would never see.

The viewer's own likes and reposts are read differently, because an empty heart
shown after a failed read invites a second like.
[`src/lib/videoUserInteractions.ts`](./src/lib/videoUserInteractions.ts) needs
the main relay (or, with that turned off, the next enabled one) to
finish its answer and otherwise reports an error. With no enabled relay,
interaction reads and like changes stop. Every empty-heart tap checks the
configured relays before publishing, even when the cached answer says the
video has no like. A kind 7 reaction with empty
content counts as a like. The final event reference identifies its target,
and a video coordinate still matches across edits when there are no competing
event references. Reactions targeting other kinds are ignored. The router skips
disabled destinations for reactions and their deletions, which carry a kind 7
target tag. When a relay sends a full page,
it reads on until it has the oldest match. The other relays a person configured can
add likes and deletions to that answer but hold up each of its two reads for at
most a second. Cancelled reads cannot write partial answers into the cache. Enabled built-in
relays can fill unused slots within the five-destination limit. The check before
publishing asks only those extra presets that can receive the reaction. While a
configured relay is on, feeds don't ask those, so they are not told what is on
screen; a tap on an empty heart does, just before the like goes out.
A page-wide read also updates the like in each video's own record. Like writes
preserve the age of that record so stale reposts can be refreshed. Every like button goes through
[`src/hooks/useOptimisticLike.ts`](./src/hooks/useOptimisticLike.ts), which
reads first when the state is unknown, publishes nothing if that read fails, and
allows one change per account and video at a time. Versions of an edited video
count as one video, by coordinate. For older likes that name only an event ID, a
coordinate on the cached query lets the button check the original record for as
long as it remains cached. The button checks those reaction IDs for deletions
on the relays before restoring a heart.
After a relay acknowledges a reaction or its deletion, a local cache write failure
cannot undo it. A rapid relike waits for the next second to avoid recreating
the deleted event ID.
[`src/lib/recentLikeActions.ts`](./src/lib/recentLikeActions.ts) keeps likes and
unlikes made in the tab ahead of relay reads for ten minutes, since the relay
serves a new event minutes after accepting it. Like counts use signed optimistic
deltas on top of embedded totals, with the displayed total floored at zero.

## Moderation Provenance

The kind 10000 mute list is a flat set of p-tags, so web cannot tell an
ordinary mute from a Block the Divine app set. Two local stores in
[`src/lib/moderationProvenance.ts`](./src/lib/moderationProvenance.ts) fill that
gap, both keyed by the signed-in viewer and read only for that viewer's own
list:

- **Block and web-mute provenance** — which p-tags web itself added, and which
  of those were Blocks. `useMuteList` labels each user entry `web` or `unknown`;
  [`src/pages/ModerationSettingsPage.tsx`](./src/pages/ModerationSettingsPage.tsx)
  groups them accordingly and confirms every unmute, because an `unknown` entry
  may be state another client still depends on. Provenance is a UI signal, not
  an authorization boundary — the relay list stays authoritative.
- **Remembered own list snapshot** — the newest kind 10000 web has seen or
  published. A relay that misses the list or answers with an older copy would
  otherwise make the next publish drop entries the user still has muted, so the
  snapshot wins whenever its `created_at` is newer. The newest copy always
  wins, so another client's legitimate removal is never resurrected.

Mutations additionally refuse to publish unless the relay read reached EOSE
(`MuteListUnavailableError`), so an unestablished read is never mistaken for an
empty list.

### Supporter membership

The public `/supporters` page explains membership and points purchases and
restores to the mobile app. `useSupporter` reads private account state from
`/v1/me` on the supporters service with NIP-98 authentication; recognition
changes sign all three preference fields in a PATCH to `/v1/me/recognition`.
The host comes from `API_CONFIG.supportersService`, which defaults to
`https://supporters.divine.video` and is overridable with
`VITE_SUPPORTERS_SERVICE_URL` so a preview or staging build can be pointed away
from live membership data. Every request carries a timeout signal.
Hosted and local-key accounts refresh on window focus. External signers require
an explicit status check so ordinary browsing cannot trigger a signing prompt.
Private queries are keyed by account, held only in memory, and discarded when
unobserved. Failed and unknown reads never become an inactive membership.

Owners see a private Supporter chip and thanks even when recognition is hidden.
Other profile visitors read only `/v1/public/supporters?pubkeys=<full-hex-key>`;
only active, explicitly visible supporters receive a public chip. Membership
never creates an identity proof or changes the linked-account proof workflow.

## Age-Restricted Feed Preference

`useAgeRestrictedPreference` stores a browser-wide hide choice and up to 500
video identities whose media returned 401 or 403 (addressable pubkey/kind/d-tag
when available, with legacy event-ID fallback). `VideoFeed` filters both API-marked
and locally discovered age-restricted videos across feed types. Standalone
`VideoGrid` views apply the same preference for profiles, lists, and pinned
videos while retaining original navigation indices. The age-gate
controls, feed restore button, and moderation settings share this local
preference, including for signed-out viewers. Direct video links still use
`useAdultVerification` and the protected-minor lock; hiding from feeds does
not grant media access. The series strip and drawer subscribe to the same
discoveries and mask thumbnails as soon as an age restriction is discovered,
regardless of the hide preference.

Search results and confirmed-collaboration listings also apply the preference.
`VideoPage` omits hidden neighboring videos from its context feed and skips
them during next/previous navigation, preserving original source indices.
Inline auto-play holds visibility-based playback selection until scroll end (or a
timeout where scroll end is unavailable). Releasing it cannot release a fullscreen
session's separate hold. Auto-play does not retry a failed page automatically
while the active clip and pagination position are unchanged.
The explicitly selected video remains visible even when hidden from browsing,
so direct links still reach the age gate rather than becoming unavailable.
Scroll progress counts the unfiltered rendered window to re-arm scroll pagination.
Explicit next-page actions also cover short partially hidden context/search/profile
windows that cannot produce a scroll event, only when hiding removed rows from a
nonempty window. Empty-feed recovery also remains available for other filtered or
empty pages. Recovery actions follow their list. Search's
All-tab recovery stops once its six displayed video slots are filled. The existing bounded navigation paging
loop skips hidden-only pages while preserving the selected target and raw indices.
All-hidden search results and collaboration listings
show the reversible viewing preference; search also offers the next result page.

`VideoPlayer` keeps its age overlay mounted until the verified-state callback
clears the auth retry gate. Parent and overlay subscribe to the same verification
change, so unmounting solely on the parent's verified flag would skip that callback.
The mute-resume effect cancels its owned animation frames and settle timer on
cleanup, and checks that the captured element is still current before resuming.
Card and grid placeholders show account-check/refusal states without granting access.
Context cards have module-stable component identity, so hosted-account checks and
preference events do not remount the playing card. Account status observes initial
pending state, not background fetch transitions; requests and response parsing have
an eight-second deadline that aborts and returns fail-closed unknown. Transient
refusal feedback belongs to the attempted video/current account and eligibility
callback; permanent protected-minor notices are noninterrupting text.

Editable-list counts and item controls use the same visible subset, and pinned
sections align their grids and unpin controls before hiding a fully hidden section.
Source navigation indices remain separate from visible metrics/analytics positions;
search result-count analytics count raw deduped matches rather than local hiding.
An all-hidden feed page has an explicit next-page action without changing the hide choice.
Standalone grids show the reversible preference rather than claiming the list is empty;
the default profile grid supplies an explicit next-page callback for hidden-only pages.
Paging actions expose in-flight state. The provider skips only while a forward
page is already loading; a scroll during a background refresh still starts the
next page normally, so unchanged refresh counts cannot leave the trigger disarmed.
Player/thumbnail discovery writers do not subscribe to discovery state; readers
ignore discoveries while hiding is off, with a stable false filter predicate.
Author/interaction batch inputs do not change merely because local hiding changes.

The browser's discovered-ID cache deliberately uses the gate's existing 401/403
classification and can therefore also remember a non-age authorization denial.
It is bounded to 500 entries, oldest-first, and does not clear on adult verification:
verification grants eligibility, not consent to undo a viewer's hide preference.
Showing age-restricted videos reverses filtering independently of this cache.
Raw WebSocket events may lack server moderation labels; this preference does not
promise automatic moderation-API enrichment for every relay/list/pinned row. Such
unlabelled videos become known through media discovery, including addressable
republishes once their logical identity has been recorded. The setting is view-only
and browser-wide, including one's own content; it never removes list membership or
publishing/edit permissions, and can be reversed or bypassed by a gated direct link.
## External short links

Video share controls call useShortLinkShare without requiring a login. The public
VITE_SHORT_LINKS_ENABLED build switch defaults on; set it to false to disable
sending. Explicit pointer/key presses on the share control prepare a mapping
through a public JSON POST to https://gateway.divine.video/api/links without
an Authorization header.
Rendering or scrolling a feed never creates mappings. Lists and other
unsupported targets keep their full URLs.

ShortLinkClient bounds HTTP work to two seconds, deduplicates work
per target, validates the complete mapping and keeps at most 100 successful
mappings in memory. A 503 pauses new requests across the page for 30 seconds.
Existing mappings stay available and uncached shares use the full URL.
Timeout, quota, offline and malformed
responses leave the canonical URL available. No server bearer is present in the
browser. Unmounting the sharing hook clears pending work and cached mappings.

The final share click calls navigator.share through useShare synchronously with
a cached mapping or the full URL. It never awaits preparation; a first share may
therefore use the full URL. Clipboard fallback and cancellation behavior remain
owned by useShare. Public redirects remain available when sending is disabled.

The Apple association maps `/l/*` to the Divine app ID. The short-link receiver
first shipped in iOS 1.0.27 (divinevideo/divine-mobile#10506; the live App Store
build is 1.0.36). Because Apple applies the association across all signed builds
with the same app ID and associated domains, iOS installs older than 1.0.27 are
out of support for `/l/*` handoff and must update to open short links in-app
(the same cutoff policy used for `/people-lists/*` in #730). Browser visitors
without the app installed continue to follow the `/l/*` web redirect unchanged.

The Actions PR preview build explicitly disables short-link sending because its
pages.dev origin is not allowed by the production gateway. Those previews share
canonical URLs without requesting a signature. Other preview build integrations
must set the same build override to opt out of production shortening.

## Video stickers

The Divine app burns stickers (links, mentions, hashtags, places, replies,
polls and more) into a video's frames and publishes a `sticker` tag per
tappable one: kind, target, normalized area, angle, time window, style, label
and, for Add yours and replies, who may answer. The spec is "Divine Sticker
Tags" in divine-mobile's `mobile/docs/NOSTR_VIDEO_EVENTS.md`.

`src/lib/videoStickers.ts` parses the tags into `ParsedVideoData.stickers`
on every path that builds one (`videoParser`, `useVideoEvents`,
`funnelcakeTransform`), mirroring the app's `VideoStickerRegion.fromTag`
drop rules number for number. It is the security boundary for link stickers:
only an http(s) address with a host survives. It also reads the video's
NIP-22 root into `replyRootRouteId`, which a reply sticker opens.

`VideoStickerOverlay` lays transparent buttons over the frames; those stickers
are not drawn again. Poll, quiz and slider stickers in the app's light look
are: `PollStickerCard` covers the card burned into the frames with a live copy
at the sticker's exact area and angle, laid out in the app's
`poll_sticker_card.dart` measures and scaled to fit. Its answers or slider
take the vote, and the shares show once the viewer voted, or at once for the
video's author. `src/lib/polls.ts` reads the NIP-88 `kind:1068` poll and
counts `kind:1018` votes the way the app's `poll_repository` does: each
pubkey's latest vote counts, for a quiz its first. `usePollSticker` takes the
count from Funnelcake's `/api/polls/{id}/results`, the viewer's own vote from
the relays, and falls back to counting the relays' votes. It publishes a vote
optimistically and remembers it for ten minutes, because a relay can take that
long to return it. A vote is public and stays on the relays, so before a
viewer's first vote in a browser the card says so and sends it only once they
confirm; `src/lib/pollVoteNote.ts` remembers the confirmation.
`videoStickerLayout` maps an area onto the rect the
browser draws the video in for `object-fit` contain or cover, and the overlay
follows the time window with `requestVideoFrameCallback`, falling back to
`timeupdate`. `videoStickerActions` decides what a click opens and which kinds
get a button: link, mention, hashtag, reply and place (OpenStreetMap search)
for now. A link to a host other than `divine.video` or its subdomains first
opens `VideoLinkStickerDialog`, which shows its whole domain and address, as
the app's link sheet does: the sticker can show a creator's title instead of
its domain. `VideoPlayer` renders the overlay itself, except in the fullscreen
feed, whose tap layer covers the player: `FullscreenVideoItem` passes
`showStickers={false}` and renders the overlay above that layer. With an
`onDoubleTap`, a click waits for a possible second one so a double tap on a
sticker still likes.
### Profile loading

Profile URLs resolve registered Divine names before the legacy Vine fallback. Numeric
Vine IDs retain their legacy lookup. Successful NIP-05 resolution is shared with
validation; the expected pubkey is still checked before showing a verified identity.
Lookup metadata supplies the header while REST refreshes, and identical in-flight
profile reads share transport without coupling caller cancellation. Profile grids
prioritize their first accessible thumbnail while retaining lazy loading below it.
Optional linked-account proof checks wait for the critical name/NIP-05 reads; cached
verified badges remain visible. Both HTML entry surfaces preconnect to the canonical
REST API and media origins. HLS playback runtime code is imported only when a
player needs an HLS source; MP4 playback and profile thumbnails do not load it.

## Series Player

A video names its series with a marked
`["a", "30005:<creator>:<d-tag>", "", "series"]` tag, or Funnelcake's `series`
field, and gets a series chip only once
[`useSeriesLookup`](./src/hooks/useSeriesLookup.ts) confirms that the creator's
kind `30005` list is a series holding it. Same-second list revisions are
resolved by lowest event ID. That read is display-only: it takes
what the relays answer in time, and a cached miss is revalidated once per
episode. Opening a series puts a `FullscreenSeriesContext` (`series`,
`seriesCoordinate`) on the fullscreen feed, which draws the episode strip and
the all-episodes drawer. [`FullscreenFeedContext`](./src/contexts/FullscreenFeedContext.tsx)
treats that context as part of the queue: a page that supplies videos without
one clears the strip. The Notify bell edits the viewer's kind `30000`
`d=notify` list. It reads the primary relay until EOSE and refuses to write
when that read fails. The bell is unavailable if the viewer disables that relay. Its replacement builds on the newest of that read and
the list it last read or published, and is dated after the revision it
replaces. The signing account must match the viewer who initiated the update.
The creator gets no bell on their own series.

A creator's chosen cover is the series list's `thumbnail` tag holding one of
the series' own episode addresses (`34236:<creator>:<d-tag>`); the app
publishes no `image` for it. `getSeriesCoverCoordinate` in
[`series.ts`](./src/lib/series.ts) accepts only such an address as a choice,
and [`SeriesCoverImage`](./src/components/series/SeriesCoverImage.tsx) draws
the cover from that episode on list cards and the series page, ahead of any
`image` tag. A series without a chosen cover draws its first episode the same
way. If it has an `image` tag, that image is drawn in place of the episode's
thumbnail (`getSeriesCoverListImage`), but as in the app only once the episode
is found and not covered, since a creator's image may show it. Two places draw
that `image` without waiting: a series with no episodes of its own, which has no
cover episode, and the preview in the owner's edit dialog.
[`seriesCover.ts`](./src/lib/seriesCover.ts) reads the episode
from Funnelcake, falling back to the relay on lookup misses or outages. A
permanently removed or denied episode has no cover. It shows no thumbnail for an
episode that is age-restricted or carries a content warning, the same rule as
the episode strip. An episode read from the relay must also receive a public
media moderation result for its recognized Divine video blob before its cover
can be drawn, even one with no thumbnail, since it can clear the series' own
image. A missing hash, an invalid result, or restricted or
removed media leaves the fallback in place; a moderation check that fails or
times out fails the lookup, so it is retried and not remembered as a series
without a cover. A cover lookup reads the shared circuit breaker but never
writes to it or claims its recovery probe, like the featured tabs, so a card's
decoration cannot push the core feeds onto the relay. A relay timeout without a
matching episode is retryable. The hook,
[`useSeriesCoverImage`](./src/hooks/useSeriesCoverImage.ts), draws nothing while
a stale episode is being looked up again or after that lookup fails, since the
cached answer may predate a warning or restriction. The edit dialog
hides the image URL field when an episode is chosen
(`getSeriesChosenCoverCoordinate`), keeps the `thumbnail` tag on save and
drops any stale `image` tag, as the app does; a first episode that merely
stands in leaves the field in place. Every other list keeps drawing its
`image` tag.

## Unwatched Classics

Discovery's Classics tab offers an optional “Unwatched videos only” switch in
the page header alongside Human Made. Filter hints sit below the controls, so
enabling Human Made keeps both switches in place. The unwatched filter applies
to the existing feed ranked by original Vine loops. `watchHistory` stores the 10,000
most recently watched logical video identities per account (or signed-out
browser) in localStorage, and alongside them the time each was watched
(`divine-watched-timestamps:<scope>`, same cap), which the series player reads
to mark episodes published since the viewer's last visit as New. Watch detection is approximate: playback qualifies
once whole seconds actually played reach 75% of the video's duration, so a play
that stops just past 75%, or a clip shorter than one second, can go unrecorded.
It is independent of analytics consent or successful view-event publication. Storage
failures never interrupt playback. `useWatchHistoryScope` picks the account: it
holds the account through a hosted token renewal, and nothing is recorded while
a sign-in is still resolving. This history is local to the browser origin
(creator subdomains keep their own) and does not import earlier views or sync
with mobile.

The feed snapshots history when opened or when the switch/account changes, so
a playing video stays mounted. Batches emptied by watch history (nothing visible,
and history hid a video every other filter allowed) continue through API
pagination even after earlier visible results. Batches emptied only by other
filters, and partially filtered batches, keep the explicit next-page control.
With the switch on, a failed next page keeps the cards already shown and offers
the next-page control as a retry.
Fullscreen and compilation playback use the filtered list.
