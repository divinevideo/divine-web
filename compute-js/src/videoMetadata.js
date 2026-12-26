// ABOUTME: Funnelcake video event → OG-friendly metadata transformer
// ABOUTME: Pure transform + a thin Fastly-aware fetch wrapper

import { NORMAL_VIDEO_KIND, SHORT_VIDEO_KIND } from '../../src/types/video.ts';
import { decodeNostrReference } from './bech32.js';
import { cleanText, truncateText } from './ogTags.js';

const DIVINE_ORIGINAL_BLOB_URL = /^https:\/\/media\.divine\.video\/([0-9a-f]{64})(?:\.[a-z0-9]+)?$/i;
const WARN_ONLY_CONTENT_WARNING_LABELS = new Set(['flashing-lights', 'spoiler', 'misleading']);
const OMITTED_HYDRATION_TAGS = new Set(['proofmode', 'device_attestation']);

function compactEventTagsForHydration(tags) {
  if (!Array.isArray(tags)) return [];
  return tags.filter((tag) => Array.isArray(tag) && !OMITTED_HYDRATION_TAGS.has(tag[0]));
}

export function hasAnyContentWarning(tags) {
  if (!Array.isArray(tags)) return false;
  for (const tag of tags) {
    if (!Array.isArray(tag)) continue;
    const [name, value, namespace] = tag;
    if (name === 'l' && namespace === 'content-warning' && typeof value === 'string' && value.trim()) {
      return true;
    }
    if (name === 'content-warning') {
      return true;
    }
  }
  return false;
}

/**
 * Whether any NIP-32 / NIP-36 content-warning tag requires 18+ gating.
 * Mirrors `contentWarningsRequireAge(parseContentWarningLabels(tags))` in
 * `src/lib/contentWarnings.ts` (warn-only labels stay public; everything else
 * including empty/unknown labels fails closed as age-restricted).
 */
export function hasAgeRestrictedContentWarning(tags) {
  if (!Array.isArray(tags)) return false;
  for (const tag of tags) {
    if (!Array.isArray(tag)) continue;
    const [name, value, namespace] = tag;
    if (name === 'l' && namespace === 'content-warning' && typeof value === 'string') {
      const normalized = value.trim().toLowerCase().replace(/_/g, '-').replace(/\s+/g, '-');
      if (normalized && !WARN_ONLY_CONTENT_WARNING_LABELS.has(normalized)) {
        return true;
      }
    } else if (name === 'content-warning') {
      const normalized = typeof value === 'string'
        ? value.trim().toLowerCase().replace(/_/g, '-').replace(/\s+/g, '-')
        : '';
      if (!normalized || !WARN_ONLY_CONTENT_WARNING_LABELS.has(normalized)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * The progressive 720p MP4 that the media server makes from an original Divine
 * blob URL (`https://media.divine.video/{sha256}`), or null for any other URL.
 * Mirrors `getProgressive720pUrl` in `src/lib/divineMediaUrls.ts`.
 */
export function progressive720pUrl(url) {
  const hash = typeof url === 'string' ? DIVINE_ORIGINAL_BLOB_URL.exec(url)?.[1] : undefined;
  return hash ? `https://media.divine.video/${hash.toLowerCase()}/720p.mp4` : null;
}

// The d tag after the second colon may be empty or start with any character,
// line breaks included; the SPA holds all of these to the author.
const ADDRESSABLE_ROUTE_ID = /^\d+:[0-9a-f]{64}:/i;
const HEX_PUBKEY = /^[0-9a-f]{64}$/i;

/** Whether `value` is a 64-character hex Nostr pubkey. */
export function isValidAuthorPubkey(value) {
  return typeof value === 'string' && HEX_PUBKEY.test(value);
}

/** Percent-decode a raw path segment, keeping it as written if it is malformed. */
export function decodeRouteId(rawId) {
  try {
    return decodeURIComponent(rawId);
  } catch {
    return rawId;
  }
}

/** Bare event IDs need a client lookup before the browser loads media. */
export function needsVideoPageCheck(videoId, isLegacyAlias, author) {
  return !isLegacyAlias && !author && /^[0-9a-f]{64}$/i.test(decodeRouteId(videoId));
}

/**
 * Whether a raw `/video/:id` segment names its video by author or exact event:
 * a `kind:pubkey:d` coordinate, or an `naddr1`, `nevent1` or `note1` reference.
 * Funnelcake's `/api/videos/{id}` reads the whole segment as one d tag, so these
 * routes go through `addressableVideoLookup` instead.
 */
export function isAddressableVideoRouteId(rawId) {
  const id = decodeRouteId(rawId);
  return ADDRESSABLE_ROUTE_ID.test(id) || /^(?:naddr|nevent|note)1/i.test(id);
}

const ADDRESSABLE_ROUTE_PARTS = /^(\d+):([0-9a-f]{64}):([\s\S]*)$/i;

function addressLookup(kind, pubkey, dTag, strictKind = true) {
  if (!dTag || ![NORMAL_VIDEO_KIND, SHORT_VIDEO_KIND].includes(kind)) return { lookupId: null };
  return { lookupId: dTag, kind: strictKind ? kind : null, pubkey: pubkey.toLowerCase(), dTag };
}

/**
 * The Funnelcake lookup for an addressable route (see
 * `isAddressableVideoRouteId`), with the identity the returned event must carry.
 *
 * An address is looked up by its d tag, which another author's video can share,
 * so the event must also match its author, and its kind except for a raw kind
 * 34236 coordinate. Funnelcake returns one event per d tag, so when another
 * account shares the d tag the route keeps the generic metadata. An event reference is
 * looked up by its ID, which can also match a d tag, so the event must carry
 * that ID. Returns null for any other route, and `{ lookupId: null }` for an
 * addressable route that cannot be read.
 */
export function addressableVideoLookup(rawId) {
  if (!isAddressableVideoRouteId(rawId)) return null;
  const id = decodeRouteId(rawId);

  const coordinate = ADDRESSABLE_ROUTE_PARTS.exec(id);
  if (coordinate) {
    // As in the app's `parseVideoRouteId`, a raw kind 34236 coordinate keeps
    // its historical behaviour of matching the author's video of either kind.
    const kind = Number(coordinate[1]);
    return addressLookup(kind, coordinate[2], coordinate[3], kind !== SHORT_VIDEO_KIND);
  }

  const reference = decodeNostrReference(id);
  if (reference?.type === 'naddr') {
    return addressLookup(reference.kind, reference.pubkey, reference.identifier);
  }
  if (reference?.type === 'nevent' || reference?.type === 'note') {
    return {
      lookupId: reference.id,
      eventId: reference.id,
      kind: reference.kind ?? null,
      pubkey: reference.author ?? null,
    };
  }
  return { lookupId: null };
}

/**
 * The lookup for a plain `/video/{id}?author={hex}` link (#778). The ID is an
 * event ID or a d tag, which another author's video can share, so the event
 * must also be by `author`, as in the app's `matchesVideoTarget`. Returns null
 * when `author` is not a hex pubkey, or when the route names its own author.
 */
export function authorVideoLookup(rawId, author) {
  if (!isValidAuthorPubkey(author) || isAddressableVideoRouteId(rawId)) return null;
  const id = decodeRouteId(rawId);
  return { lookupId: id, eventIdOrDTag: id, pubkey: author.toLowerCase() };
}

/**
 * Whether the event Funnelcake returned for `addressableVideoLookup(...)` or
 * `authorVideoLookup(...)` is the one the route names. `event` carries `id`, `pubkey`, `kind` and `dTag`.
 */
export function matchesVideoLookup(lookup, event) {
  if (!lookup?.lookupId || !event) return false;
  if (lookup.eventId && event.id?.toLowerCase() !== lookup.eventId) return false;
  if (lookup.dTag !== undefined && event.dTag !== lookup.dTag) return false;
  if (lookup.eventIdOrDTag !== undefined
    && event.id !== lookup.eventIdOrDTag && event.dTag !== lookup.eventIdOrDTag) return false;
  if (lookup.kind != null && event.kind !== lookup.kind) return false;
  if (lookup.pubkey && event.pubkey?.toLowerCase() !== lookup.pubkey) return false;
  return true;
}

export function videoPageCanonicalUrl(videoId, isLegacyAlias) {
  return `https://divine.video/${isLegacyAlias ? 'v' : 'video'}/${videoId}`;
}

export function parseImetaTag(tag) {
  if (!Array.isArray(tag) || tag[0] !== 'imeta') return {};
  const out = {};
  const firstEntry = tag[1];
  // Mirror src/lib/videoParser.ts: Format 1 uses space-separated "key value"
  // elements; Format 2 uses separate key, value elements. Treat a bare
  // malformed "url" entry followed by a "key value" pair (e.g. ['imeta', 'url', 'm video/mp4'])
  // as Format 1 so empty entries are skipped cleanly.
  const isMalformedBareUrlFormat1 =
    firstEntry === 'url' && typeof tag[2] === 'string' && tag[2].includes(' ');
  const isFormat1 =
    (typeof firstEntry === 'string' && firstEntry.includes(' '))
    || isMalformedBareUrlFormat1;

  if (isFormat1) {
    for (let i = 1; i < tag.length; i++) {
      const entry = tag[i];
      if (typeof entry !== 'string') continue;
      const space = entry.indexOf(' ');
      if (space === -1) continue;
      const key = entry.slice(0, space);
      const value = entry.slice(space + 1);
      if (!key || !value) continue;
      out[key] = value;
    }
    return out;
  }

  // Format 2: separate key, value elements — skip empty optional fields
  // without rejecting the whole tag (mirrors src/lib/videoParser.ts).
  for (let i = 1; i < tag.length; i += 2) {
    const key = tag[i];
    const value = tag[i + 1];
    if (typeof key !== 'string' || typeof value !== 'string' || !key || !value) continue;
    out[key] = value;
  }
  return out;
}

function isValidVideoUrl(url) {
  if (typeof url !== 'string' || !url) return false;
  try {
    const parsed = new URL(url);
    if (parsed.hostname === 'vine.co' || parsed.hostname.endsWith('.vine.co')) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function isHlsImeta(imeta) {
  if (!imeta?.url) return false;
  return /^[^?#]*\.m3u8(?:[?#]|$)/i.test(imeta.url)
    || /^application\/(?:vnd\.apple\.|x-)?mpegurl$/i.test(imeta.m || '');
}

/**
 * Select the primary imeta entry using the same ranking as client-side
 * `extractVideoMetadata()` in `src/lib/videoParser.ts`, then backfill missing
 * non-URL metadata from remaining imeta tags so edge SSR hydration and client
 * background revalidation agree on `video_url` and `thumbnail`.
 */
function selectVideoImeta(tags) {
  if (!Array.isArray(tags)) return {};
  const parsedImetas = [];
  for (const tag of tags) {
    if (Array.isArray(tag) && tag[0] === 'imeta') {
      parsedImetas.push(parseImetaTag(tag));
    }
  }
  if (parsedImetas.length === 0) return {};

  let best = null;
  let bestScore = -1;
  for (const imeta of parsedImetas) {
    if (!isValidVideoUrl(imeta.url)) continue;
    if (typeof imeta.m === 'string' && imeta.m.toLowerCase().startsWith('audio/')) continue;

    const hlsUrl = isHlsImeta(imeta) ? imeta.url : imeta.hls;
    let score = 0;
    if (imeta.url.includes('.mp4')) {
      score = 100;
    } else if (imeta.url.includes('.webm') || imeta.url.includes('.mov')) {
      score = 90;
    } else if (hlsUrl === imeta.url) {
      score = 50;
    } else {
      score = 70;
    }

    if (hlsUrl) score += 10;
    if (imeta.image) score += 5;
    if (imeta.m) score += 2;

    if (score > bestScore) {
      bestScore = score;
      best = imeta;
    }
  }

  const merged = best ? { ...best } : {};
  for (const imeta of parsedImetas) {
    if (typeof imeta.m === 'string' && imeta.m.toLowerCase().startsWith('audio/')) continue;
    // Mirror src/lib/videoParser.ts: rejected/invalid video URLs (e.g. retired vine.co)
    // are ignored completely and never backfill poster, dim, blurhash, or hash.
    if (imeta.url !== undefined && !isValidVideoUrl(imeta.url)) continue;
    if (best && !isValidVideoUrl(imeta.url)) continue;
    // Keep MIME type and blob SHA-256 hash strictly tied to the selected URL so
    // an alternate rendition (e.g. HLS or WebM) never mislabels or mis-hashes
    // the chosen progressive MP4 in embed or hydration output.
    const sameUrl = !best || imeta.url === best.url;
    if (sameUrl && !merged.m && imeta.m) merged.m = imeta.m;
    if (sameUrl && !merged.x && imeta.x) merged.x = imeta.x;
    if (!merged.dim && imeta.dim) merged.dim = imeta.dim;
    if (!merged['image-dim'] && imeta['image-dim']) merged['image-dim'] = imeta['image-dim'];
    if (!merged.blurhash && imeta.blurhash) merged.blurhash = imeta.blurhash;
    if (!merged.image && imeta.image) merged.image = imeta.image;
  }
  return merged;
}

function parseDim(dim) {
  if (typeof dim !== 'string') return [null, null];
  const m = dim.match(/^(\d+)x(\d+)$/i);
  if (!m) return [null, null];
  return [Number(m[1]), Number(m[2])];
}

function getVineExternalId(event) {
  const originTag = event.tags?.find((t) => t[0] === 'origin');
  if (originTag?.[1]?.toLowerCase() === 'vine' && originTag[2]) {
    return originTag[2];
  }

  const platformTag = event.tags?.find((t) => t[0] === 'platform');
  if (platformTag?.[1]?.toLowerCase() !== 'vine') {
    return null;
  }

  return event.tags?.find((t) => t[0] === 'd')?.[1] || null;
}

function parsePositiveCount(value) {
  const count = Number.parseInt(String(value || '').replace(/,/g, ''), 10);
  return Number.isFinite(count) && count > 0 ? count : 0;
}

export function transformVideoApiResponse(result, { defaultOgImage = null } = {}) {
  if (!result?.event) return null;
  const event = result.event;
  const stats = result.stats || {};
  const getTag = (name) => event.tags?.find((t) => t[0] === name)?.[1];

  const imeta = selectVideoImeta(event.tags);

  const [videoWidth, videoHeight] = parseDim(imeta.dim);
  const [imageW, imageH] = imeta['image-dim']
    ? parseDim(imeta['image-dim'])
    : parseDim(imeta.dim);

  const summary = cleanText(getTag('summary'));
  const alt = cleanText(getTag('alt'));
  const content = cleanText(event.content);
  const title = cleanText(getTag('title')) || alt || summary || truncateText(content, 80) || null;

  const statsList = [];
  if (stats.reactions > 0) statsList.push(`${stats.reactions} ❤️`);
  if (stats.comments > 0) statsList.push(`${stats.comments} 💬`);
  if (stats.reposts > 0) statsList.push(`${stats.reposts} 🔁`);

  let description;
  if (content) description = content;
  else if (summary) description = summary;
  else if (alt) description = alt;
  else if (statsList.length > 0) description = `${statsList.join(' • ')} on Divine`;
  else description = 'Watch this short video on Divine';

  const createdAt = typeof event.created_at === 'number' && Number.isFinite(event.created_at) && event.created_at > 0
    ? event.created_at
    : null;
  const ageRestricted =
    result.age_restricted === true
    || result.moderation_status === 'age_restricted'
    || stats.age_restricted === true
    || stats.moderation_status === 'age_restricted'
    || hasAgeRestrictedContentWarning(event.tags);

  const authorName = cleanText(getTag('author')) || cleanText(stats.author_name) || '';
  const authorAvatar = cleanText(stats.author_avatar) || '';
  const originExternalId = getVineExternalId(event);
  const platformTag = getTag('platform');
  const dTag = getTag('d') || null;
  const embeddedLikes = parsePositiveCount(stats.embedded_likes);
  const embeddedComments = parsePositiveCount(stats.embedded_comments);
  const embeddedReposts = parsePositiveCount(stats.embedded_reposts);
  const views = parsePositiveCount(stats.views);

  return {
    id: typeof event.id === 'string' ? event.id : null,
    pubkey: typeof event.pubkey === 'string' ? event.pubkey : null,
    kind: typeof event.kind === 'number' ? event.kind : SHORT_VIDEO_KIND,
    d_tag: dTag,
    title: title || 'Video on Divine',
    rawTitle: title || null,
    content: typeof event.content === 'string' ? event.content : '',
    description,
    thumbnail: imeta.image || defaultOgImage,
    rawThumbnail: imeta.image || null,
    authorName,
    authorAvatar,
    author_name: authorName,
    author_avatar: authorAvatar,
    reactions: stats.reactions || 0,
    comments: stats.comments || 0,
    reposts: parsePositiveCount(stats.reposts),
    embedded_likes: embeddedLikes,
    embedded_comments: embeddedComments,
    embedded_reposts: embeddedReposts,
    views,
    loops: parsePositiveCount(stats.embedded_loops) || parsePositiveCount(stats.loops) || parsePositiveCount(getTag('loops')) || parsePositiveCount(getTag('loop_count')),
    videoUrl: imeta.url || null,
    video_url: imeta.url || null,
    videoMime: imeta.m || null,
    videoWidth: videoWidth || null,
    videoHeight: videoHeight || null,
    imageWidth: imageW || null,
    imageHeight: imageH || null,
    dim: imeta.dim || null,
    blurhash: imeta.blurhash || null,
    sha256: imeta.x || null,
    platform: platformTag || (originExternalId ? 'vine' : undefined),
    classic: originExternalId ? true : undefined,
    proof: result.proof ?? stats.proof,
    originExternalId,
    created_at: createdAt,
    age_restricted: ageRestricted,
    has_content_warning: hasAnyContentWarning(event.tags),
    tags: compactEventTagsForHydration(event.tags),
  };
}
