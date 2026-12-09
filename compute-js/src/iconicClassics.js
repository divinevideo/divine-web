export const PREBURNED_ICONIC_CLASSICS_PATH = '/iconic-classics.json';
const DEFAULT_EDGE_CLASSICS_LIMIT = 12;
const HEX_ID = /^[0-9a-f]{64}$/i;

export function getIconicClassicsDTag(video) {
  const dTag = video.d_tag || video.tags?.find(([name]) => name === 'd')?.[1];
  return dTag?.trim() ? dTag : undefined;
}

export function isIconicClassicsVideo(item) {
  if (!item || typeof item !== 'object') return false;
  const { id, pubkey, kind, created_at, d_tag, tags, title, content, video_url } = item;
  if (typeof id !== 'string' || !HEX_ID.test(id) || typeof pubkey !== 'string' || !HEX_ID.test(pubkey)) {
    return false;
  }
  if ((kind !== 34235 && kind !== 34236) || !Number.isFinite(created_at)) return false;
  if (d_tag != null && typeof d_tag !== 'string') return false;
  if (title != null && typeof title !== 'string') return false;
  if (content != null && typeof content !== 'string') return false;
  if (tags != null && (!Array.isArray(tags) || !tags.every(
    (tag) => Array.isArray(tag) && tag.every((value) => typeof value === 'string'),
  ))) return false;
  return Boolean(
    getIconicClassicsDTag(item)
    && typeof video_url === 'string'
    && /^https?:\/\/[^\s/]/i.test(video_url)
  );
}

export function parseIconicClassicsSnapshot(json) {
  if (typeof json !== 'string') return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter(isIconicClassicsVideo) : [];
  } catch {
    return [];
  }
}

export async function loadPreburnedIconicClassics({
  readStaticFile,
  limit = DEFAULT_EDGE_CLASSICS_LIMIT,
} = {}) {
  if (typeof readStaticFile !== 'function') {
    return null;
  }

  try {
    const { body } = await readStaticFile(PREBURNED_ICONIC_CLASSICS_PATH);
    const videos = parseIconicClassicsSnapshot(body);
    return videos.length ? videos.slice(0, limit) : null;
  } catch {
    return null;
  }
}
