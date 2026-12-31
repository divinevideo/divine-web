const MODERATION_HOST = 'moderation-api.divine.video';

type VideoDetail = {
  event: { tags: string[][] };
  stats?: { sha256?: string };
};

export function isArchiveClip(detail: VideoDetail): boolean {
  return detail.event.tags?.some(([name, value]) =>
    ((name === 'origin' || name === 'platform') && value?.toLowerCase() === 'vine')
    || (name === 'l' && value === 'vine-archive')) ?? false;
}

function normalizeHash(value: unknown) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value) ? value.toLowerCase() : undefined;
}

// Use the same normalized pathname as playback. A Divine URL must identify
// its own blob, while external media can carry a hash in the event.
export function readMediaUrl(url: string) {
  try {
    const parsed = new URL(url);
    const { protocol, hostname, port, pathname } = parsed;
    parsed.hash = '';
    if (protocol !== 'https:' && protocol !== 'http:') return null;
    if (hostname !== 'media.divine.video' && hostname !== 'cdn.divine.video') return { parsed };
    if (protocol !== 'https:' || port) return null;
    const [, name, ...parts] = pathname.split('/');
    const hash = normalizeHash(/^([a-f0-9]{64})(?:\.[a-z0-9]+)?$/i.exec(name)?.[1]);
    if (!hash) return null;
    const rendition = parts.join('/');
    const supported = /^(?:\d+p\.mp4|hls\/(?:master|stream_(?:480|720)p)\.m3u8|manifest\/video\.m3u8|downloads\/default\.mp4)$/;
    if (rendition && !supported.test(rendition)) return null;
    return { parsed, hash };
  } catch {
    return null;
  }
}

export function divineMediaHash(url?: string) {
  return url ? readMediaUrl(url)?.hash : undefined;
}

// Match both imeta encodings accepted by videoParser, retaining duplicate fields
// so two different hashes or URLs cannot silently overwrite each other.
function imetaValues(tag: string[], key: string) {
  if (tag[1]?.includes(' ')) {
    return tag.filter(field => field.startsWith(key + ' ')).map(field => field.slice(key.length + 1).trim());
  }
  const values: string[] = [];
  for (let i = 1; i + 1 < tag.length; i += 2) {
    if (tag[i] === key) values.push(tag[i + 1]);
  }
  return values;
}

export function archiveMediaHash(detail: VideoDetail, mediaUrl?: string | null) {
  return resolveMediaHash(detail, mediaUrl) ?? undefined;
}

// A missing hash may be inferred from a filename. Conflicting declarations
// must remain distinguishable when deciding whether to reuse proof.
export function resolveMediaHash(detail: VideoDetail, mediaUrl?: string | null): string | null | undefined {
  if (!mediaUrl) return undefined;
  const hashes = new Set<string>();
  const add = (value: unknown) => {
    const hash = normalizeHash(typeof value === 'string' ? value.trim() : value);
    if (hash) hashes.add(hash);
  };
  const tags = detail.event.tags ?? [];
  const renditions = tags.filter(tag => tag[0] === 'imeta');
  const source = readMediaUrl(mediaUrl);
  // A noncanonical CDN path can still play as an exact event. Its
  // filename alone cannot establish that a past verdict applies to it.
  if (!source) return null;
  add(source.hash);
  let matched = false;
  for (const tag of renditions) {
    const urls = imetaValues(tag, 'url');
    if (!urls.some(url => readMediaUrl(url)?.parsed.href === source.parsed.href)) continue;
    if (urls.length !== 1) return null;
    matched = true;
    imetaValues(tag, 'x').forEach(add);
  }
  if (!renditions.length || (renditions.length === 1 && matched)) {
    add(detail.stats?.sha256);
    for (const tag of tags) if (tag[0] === 'x') add(tag[1]);
  }
  return hashes.size > 1 ? null : [...hashes][0];
}

// A well-formed answer that no retry can turn into a playable one.
export class ArchiveLookupRejectedError extends Error {}
export class MissingArchiveHashError extends ArchiveLookupRejectedError {}

export async function checkArchiveMedia(
  hash: string | undefined,
  request: (url: string) => Promise<Response>,
  policy: 'direct' | 'reviewed-only' = 'direct',
): Promise<'public' | 'age' | 'blocked'> {
  if (!hash) throw new MissingArchiveHashError('Archive media hash unavailable');
  const response = await request(`https://${MODERATION_HOST}/check-result/${hash}`);
  if (!response.ok) throw new Error('Archive media lookup unavailable');
  let result;
  try {
    result = await response.json();
  } catch (err) {
    if (err instanceof SyntaxError) {
      throw new ArchiveLookupRejectedError('Invalid archive media result');
    }
    throw err;
  }
  if (normalizeHash(result?.sha256) !== hash || typeof result.blocked !== 'boolean'
    || typeof result.age_restricted !== 'boolean' || typeof result.moderated !== 'boolean'
    || (result.quarantined !== undefined && typeof result.quarantined !== 'boolean')
    || (result.needs_review !== undefined && typeof result.needs_review !== 'boolean')) {
    throw new ArchiveLookupRejectedError('Invalid archive media result');
  }
  const action = typeof result.action === 'string' ? result.action.toUpperCase() : undefined;
  // DELETE reports blocked: false, but the media was removed. Funnelcake's
  // blocked-media sync counts it as blocking too.
  if (result.blocked || result.quarantined || action === 'QUARANTINE' || action === 'PERMANENT_BAN'
    || action === 'DELETE') return 'blocked';

  if (policy === 'reviewed-only' && (!result.moderated || action !== 'SAFE')) return 'blocked';

  // The public API distinguishes an unscanned blob from a failed lookup.
  // A matching unscanned response has no restriction on direct playback.
  if (!result.moderated) {
    if (!result.age_restricted && result.status === 'unknown' && result.action == null
      && (result.quarantined === undefined || result.quarantined === false)
      && (result.needs_review === undefined || result.needs_review === false)) return 'public';
    throw new ArchiveLookupRejectedError('Incomplete archive media result');
  }
  // REVIEW is an internal queue decision. Like SAFE it allows direct links.
  if ((action !== 'SAFE' && action !== 'REVIEW' && action !== 'AGE_RESTRICTED')
    || result.status !== action.toLowerCase() || result.age_restricted !== (action === 'AGE_RESTRICTED')
    || result.quarantined !== false || result.needs_review !== (action === 'REVIEW')) {
    throw new ArchiveLookupRejectedError('Invalid scanned archive media result');
  }
  return result.age_restricted ? 'age' : 'public';
}

/**
 * Whether any of the given blobs is confirmed blocked. Edge previews of
 * age-restricted clips already omit media, so they consult this instead of
 * `checkArchiveMedia`: a confirmed block still removes the page, and an
 * unavailable or unusable answer keeps the media-free preview.
 */
export async function isArchiveMediaBlocked(
  hashes: Array<string | undefined>,
  request: (url: string) => Promise<Response>,
): Promise<boolean> {
  for (const hash of new Set(hashes)) {
    if (!hash) continue;
    try {
      if (await checkArchiveMedia(hash, request) === 'blocked') return true;
    } catch {
      // Not a confirmed block; the caller keeps its media-free preview.
    }
  }
  return false;
}
