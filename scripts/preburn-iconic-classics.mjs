import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { compactVideoForHydration } from '../compute-js/src/feedHydration.js';
import { getIconicClassicsDTag, isIconicClassicsVideo } from '../compute-js/src/iconicClassics.js';

const DEFAULT_API_BASE_URL = 'https://api.divine.video';
const DEFAULT_LIST_PUBKEY = 'c4a39f1291291d452405cd8ddd798c4a29a3858c52cd0d843f1f6852cf17682e';
const DEFAULT_LIST_DTAG = 'list_1786035330778';
const DEFAULT_LIST_KIND = 30005;
const HEX_PUBKEY_PATTERN = /^[0-9a-f]{64}$/i;
const DETAILS_PAGE_LIMIT = 25;
const BULK_USERS_CHUNK_SIZE = 50;
// /api/videos/stats/bulk accepts at most 100 event_ids per request.
const BULK_STATS_CHUNK_SIZE = 100;
const REQUEST_TIMEOUT_MS = 15_000;

const SPA_OUTPUT_RELATIVE_PATH = 'src/data/iconicClassics.generated.json';
const PUBLIC_OUTPUT_RELATIVE_PATH = 'public/iconic-classics.json';

const VALID_INT_STRING = /^(?:\d+|\d{1,3}(?:,\d{3})+)$/;
const CONTENT_LOOPS_PATTERN = /(?<![\w.,+-])([0-9,]+)\s*loops\b/i;

function parsePositiveInt(value) {
  if (typeof value === 'number') {
    const floored = Number.isFinite(value) ? Math.floor(value) : 0;
    return floored > 0 ? floored : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!VALID_INT_STRING.test(trimmed)) return null;
    const parsed = Number(trimmed.replace(/,/g, ''));
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function parseLoopsFromText(text) {
  if (typeof text !== 'string') return null;
  const match = text.match(CONTENT_LOOPS_PATTERN);
  return match ? parsePositiveInt(match[1]) : null;
}

export function getArchivedLoopCount(video) {
  if (!video || typeof video !== 'object') return 0;
  for (const candidate of [video.embedded_loops, video.original_loops]) {
    const parsed = parsePositiveInt(candidate);
    if (parsed !== null) return parsed;
  }
  const tags = Array.isArray(video.tags) ? video.tags : [];
  const tagLoops = parsePositiveInt(
    tags.find((tag) => Array.isArray(tag) && tag[0] === 'loops')?.[1]
  );
  if (tagLoops !== null) return tagLoops;
  const textLoops = parseLoopsFromText(video.content) ?? parseLoopsFromText(video.title);
  if (textLoops !== null) return textLoops;
  return parsePositiveInt(video.loops) ?? 0;
}

export function sortIconicClassicsByLoops(videos) {
  if (!Array.isArray(videos)) return [];
  return [...videos].sort((a, b) => getArchivedLoopCount(b) - getArchivedLoopCount(a));
}

function stripUndefinedFields(obj) {
  return Object.fromEntries(
    Object.entries(obj).filter(([, value]) => value !== undefined)
  );
}

const ARCHIVED_COUNT_TAGS = [
  ['likes', 'embedded_likes'],
  ['comments', 'embedded_comments'],
  ['reposts', 'embedded_reposts'],
];

// List rows carry a Vine's archived engagement only as `likes`/`comments`/
// `reposts` tags, while transformFunnelcakeVideo reads the `embedded_*` fields
// the archive feed returns. Feed cards skip the stats fetch, so copy them over.
// Also normalize the resolved archived loop count onto both `loops` (Fastly)
// and the `loops` tag (SPA) so ranking and display agree after compaction.
function fillArchivedCountsFromTags(video) {
  const tags = Array.isArray(video.tags) ? video.tags : [];
  const filled = { ...video };
  for (const [tagName, field] of ARCHIVED_COUNT_TAGS) {
    if (typeof filled[field] === 'number') continue;
    const value = Number(tags.find((tag) => Array.isArray(tag) && tag[0] === tagName)?.[1]);
    if (Number.isSafeInteger(value) && value >= 0) {
      filled[field] = value;
    }
  }
  const archivedLoops = getArchivedLoopCount(video);
  if (archivedLoops > 0) {
    filled.loops = archivedLoops;
    const nextTags = tags.filter((tag) => !(Array.isArray(tag) && tag[0] === 'loops'));
    nextTags.push(['loops', String(archivedLoops)]);
    filled.tags = nextTags;
  }
  return filled;
}

function resolveFetchOptions(extra = {}) {
  const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    : undefined;
  return signal ? { ...extra, signal } : extra;
}

export async function fetchIconicClassicsFromApi({
  apiBaseUrl = DEFAULT_API_BASE_URL,
  pubkey = DEFAULT_LIST_PUBKEY,
  dTag = DEFAULT_LIST_DTAG,
  kind = DEFAULT_LIST_KIND,
  fetchImpl = fetch,
  maxPages = 20,
} = {}) {
  const normalizedBaseUrl = apiBaseUrl.replace(/\/+$/, '');
  const videos = [];
  const seenKeys = new Set();
  const seenCursors = new Set();
  let cursor;

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
    const params = new URLSearchParams({
      include: 'details',
      kind: String(kind),
      limit: String(DETAILS_PAGE_LIMIT),
    });
    if (cursor) {
      params.set('cursor', cursor);
    }

    const url = `${normalizedBaseUrl}/api/v2/lists/${encodeURIComponent(pubkey)}/${encodeURIComponent(dTag)}/items?${params.toString()}`;
    const response = await fetchImpl(url, resolveFetchOptions({
      headers: { Accept: 'application/json' },
    }));
    if (!response.ok) {
      throw new Error(`Funnelcake list request failed with HTTP ${response.status}`);
    }

    const payload = await response.json();
    const rows = Array.isArray(payload?.data) ? payload.data : [];

    for (const row of rows) {
      if (!isIconicClassicsVideo(row)) continue;
      const key = `${row.pubkey}:${row.kind}:${getIconicClassicsDTag(row)}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      videos.push(row);
    }

    const nextCursor = payload?.pagination?.next_cursor;
    const hasMore = Boolean(payload?.pagination?.has_more && nextCursor);
    if (!hasMore || seenCursors.has(nextCursor)) {
      break;
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return videos;
}

export async function enrichIconicClassicsAvatars({
  apiBaseUrl = DEFAULT_API_BASE_URL,
  videos,
  fetchImpl = fetch,
} = {}) {
  if (!Array.isArray(videos) || videos.length === 0) {
    return [];
  }

  const missingPubkeys = Array.from(new Set(
    videos
      .filter((video) => !video.author_avatar && typeof video.pubkey === 'string' && HEX_PUBKEY_PATTERN.test(video.pubkey))
      .map((video) => video.pubkey)
  ));

  if (missingPubkeys.length === 0) {
    return videos;
  }

  const normalizedBaseUrl = apiBaseUrl.replace(/\/+$/, '');
  const avatarByPubkey = new Map();

  for (let start = 0; start < missingPubkeys.length; start += BULK_USERS_CHUNK_SIZE) {
    const chunk = missingPubkeys.slice(start, start + BULK_USERS_CHUNK_SIZE);
    try {
      const response = await fetchImpl(`${normalizedBaseUrl}/api/users/bulk`, resolveFetchOptions({
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ pubkeys: chunk }),
      }));
      if (!response.ok) continue;

      const payload = await response.json();
      const users = Array.isArray(payload?.users) ? payload.users : [];
      for (const user of users) {
        const picture = user?.profile?.picture;
        if (typeof user?.pubkey === 'string' && typeof picture === 'string' && picture.length > 0) {
          avatarByPubkey.set(user.pubkey, picture);
        }
      }
    } catch {
      // Avatar enrichment is best-effort; VideoCard hydrates avatars on demand.
    }
  }

  return videos.map((video) => {
    if (video.author_avatar) return video;
    const avatar = avatarByPubkey.get(video.pubkey);
    return avatar ? { ...video, author_avatar: avatar } : video;
  });
}

const CURRENT_STATS_FIELDS = ['reactions', 'comments', 'reposts', 'views'];

// Archive cards add current Divine engagement (reactions/comments/reposts) on
// top of the archived embedded_* counts, and list rows carry none of it.
// Best-effort like the avatars: a failed chunk leaves those rows without it.
async function enrichIconicClassicsStats({
  apiBaseUrl = DEFAULT_API_BASE_URL,
  videos,
  fetchImpl = fetch,
} = {}) {
  if (!Array.isArray(videos) || videos.length === 0) {
    return [];
  }

  const normalizedBaseUrl = apiBaseUrl.replace(/\/+$/, '');
  const statsById = new Map();
  const ids = videos.map((video) => video.id);

  for (let start = 0; start < ids.length; start += BULK_STATS_CHUNK_SIZE) {
    try {
      const response = await fetchImpl(`${normalizedBaseUrl}/api/videos/stats/bulk`, resolveFetchOptions({
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ event_ids: ids.slice(start, start + BULK_STATS_CHUNK_SIZE) }),
      }));
      if (!response.ok) continue;

      const payload = await response.json();
      for (const [id, stats] of Object.entries(payload?.stats ?? {})) {
        if (stats && typeof stats === 'object') statsById.set(id, stats);
      }
    } catch {
      // Stats are best-effort; the archived embedded_* counts still render.
    }
  }

  return videos.map((video) => {
    const stats = statsById.get(video.id);
    if (!stats) return video;
    const filled = { ...video };
    for (const field of CURRENT_STATS_FIELDS) {
      const value = stats[field];
      if (typeof filled[field] !== 'number' && Number.isSafeInteger(value) && value >= 0) {
        filled[field] = value;
      }
    }
    return filled;
  });
}

function removeIfExists(filePath) {
  rmSync(filePath, { force: true });
}

function writeJsonFile(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(data)}\n`, 'utf8');
}

// A CI build that falls back still passes, so the build log alone hides it.
// A workflow-command warning shows on the run's summary page as well.
function annotateFallbackInCi(env, logger, reason) {
  if (env.GITHUB_ACTIONS !== 'true') return;
  const data = reason.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  logger.log(`::warning title=Iconic classics not pre-burned::${data}; this build leads the classics feed with the archive instead`);
}

function resolveListCoordinate(env) {
  const rawPubkey = env.VITE_ICONIC_CLASSICS_PUBKEY?.trim();
  const rawDTag = env.VITE_ICONIC_CLASSICS_DTAG?.trim();
  return {
    apiBaseUrl: env.VITE_FUNNELCAKE_API_URL?.trim() || DEFAULT_API_BASE_URL,
    pubkey: rawPubkey && HEX_PUBKEY_PATTERN.test(rawPubkey)
      ? rawPubkey.toLowerCase()
      : DEFAULT_LIST_PUBKEY,
    dTag: rawDTag || DEFAULT_LIST_DTAG,
    kind: DEFAULT_LIST_KIND,
  };
}

export async function preburnIconicClassics({
  rootDir = process.cwd(),
  env = process.env,
  fetchImpl = fetch,
  logger = console,
} = {}) {
  const spaOutputPath = resolve(rootDir, SPA_OUTPUT_RELATIVE_PATH);
  const publicOutputPath = resolve(rootDir, PUBLIC_OUTPUT_RELATIVE_PATH);

  if (env.SKIP_ICONIC_CLASSICS_PREBURN === '1' || env.SKIP_ICONIC_CLASSICS_PREBURN === 'true') {
    removeIfExists(spaOutputPath);
    removeIfExists(publicOutputPath);
    logger.log('[preburn-iconic-classics] Skipped via SKIP_ICONIC_CLASSICS_PREBURN');
    return { count: 0, skipped: true };
  }

  const { apiBaseUrl, pubkey, dTag, kind } = resolveListCoordinate(env);

  try {
    const rawVideos = await fetchIconicClassicsFromApi({
      apiBaseUrl,
      pubkey,
      dTag,
      kind,
      fetchImpl,
    });
    const enriched = await enrichIconicClassicsAvatars({
      apiBaseUrl,
      videos: rawVideos,
      fetchImpl,
    });
    const withStats = await enrichIconicClassicsStats({
      apiBaseUrl,
      videos: enriched,
      fetchImpl,
    });
    const ordered = sortIconicClassicsByLoops(withStats);
    const compacted = ordered.map((video) =>
      stripUndefinedFields(compactVideoForHydration(fillArchivedCountsFromTags(video)))
    );

    if (compacted.length === 0) {
      removeIfExists(spaOutputPath);
      removeIfExists(publicOutputPath);
      logger.warn('[preburn-iconic-classics] Curated classics list returned 0 videos; falling back to runtime archive feed');
      annotateFallbackInCi(env, logger, 'Curated classics list returned 0 videos');
      return { count: 0, skipped: false };
    }

    const snapshot = { apiBaseUrl, videos: compacted };
    writeJsonFile(spaOutputPath, snapshot);
    writeJsonFile(publicOutputPath, snapshot);
    logger.log(`[preburn-iconic-classics] Pre-burned ${compacted.length} iconic classic videos`);
    return { count: compacted.length, skipped: false };
  } catch (error) {
    removeIfExists(spaOutputPath);
    removeIfExists(publicOutputPath);
    if (env.REQUIRE_ICONIC_CLASSICS_PREBURN === '1' || env.REQUIRE_ICONIC_CLASSICS_PREBURN === 'true') {
      throw error;
    }
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`[preburn-iconic-classics] Failed to fetch iconic classics (${message}); build will fall back to runtime archive feed`);
    annotateFallbackInCi(env, logger, message);
    return { count: 0, skipped: false, failed: true };
  }
}

const isMainModule = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMainModule) {
  const { loadEnv } = await import('vite');
  await preburnIconicClassics({ env: { ...loadEnv('production', process.cwd(), 'VITE_'), ...process.env } });
}
