export const PREBURNED_ICONIC_CLASSICS_PATH = '/iconic-classics.json';
const DEFAULT_EDGE_CLASSICS_LIMIT = 12;
const HEX_ID = /^[0-9a-f]{64}$/i;
const SNAPSHOT_TEXT_FIELDS = [
  'author_avatar', 'author_name', 'blurhash', 'content', 'dim', 'dimensions',
  'thumbnail', 'title',
];

export function normalizeIconicClassicsApiUrl(value) {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    return url.href.replace(/\/+$/, '');
  } catch {
    return undefined;
  }
}

export function getIconicClassicsDTag(video) {
  const dTag = video.d_tag || video.tags?.find(([name]) => name === 'd')?.[1];
  return dTag?.trim() ? dTag : undefined;
}

export function isIconicClassicsVideo(item) {
  if (!item || typeof item !== 'object') return false;
  const { id, pubkey, kind, created_at, d_tag, tags, video_url } = item;
  if (typeof id !== 'string' || !HEX_ID.test(id) || typeof pubkey !== 'string' || !HEX_ID.test(pubkey)) {
    return false;
  }
  if ((kind !== 34235 && kind !== 34236) || !Number.isFinite(created_at)) return false;
  if (d_tag != null && typeof d_tag !== 'string') return false;
  if (SNAPSHOT_TEXT_FIELDS.some((field) => item[field] != null && typeof item[field] !== 'string')) {
    return false;
  }
  if (tags != null && (!Array.isArray(tags) || !tags.every(
    (tag) => Array.isArray(tag) && tag.every((value) => typeof value === 'string'),
  ))) return false;
  return Boolean(getIconicClassicsDTag(item) && normalizeIconicClassicsApiUrl(video_url));
}

export function parseIconicClassicsSnapshot(json) {
  if (typeof json !== 'string') return null;
  try {
    const parsed = JSON.parse(json);
    const apiBaseUrl = normalizeIconicClassicsApiUrl(parsed?.apiBaseUrl);
    if (!apiBaseUrl || !Array.isArray(parsed.videos)) return null;
    return { apiBaseUrl, videos: parsed.videos.filter(isIconicClassicsVideo) };
  } catch {
    return null;
  }
}

export async function loadPreburnedIconicClassics({
  readStaticFile,
  apiBaseUrl,
  limit = DEFAULT_EDGE_CLASSICS_LIMIT,
} = {}) {
  if (typeof readStaticFile !== 'function') {
    return null;
  }

  try {
    const { body } = await readStaticFile(PREBURNED_ICONIC_CLASSICS_PATH);
    const snapshot = parseIconicClassicsSnapshot(body);
    if (!snapshot?.videos.length || snapshot.apiBaseUrl !== apiBaseUrl) return null;
    return snapshot.videos.slice(0, limit);
  } catch {
    return null;
  }
}
