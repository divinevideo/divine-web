export const PREBURNED_ICONIC_CLASSICS_PATH = '/iconic-classics.json';
const DEFAULT_EDGE_CLASSICS_LIMIT = 12;

function isValidPreburnedVideo(item) {
  return Boolean(
    item &&
    typeof item === 'object' &&
    typeof item.id === 'string' &&
    item.id.length > 0 &&
    typeof item.pubkey === 'string' &&
    item.pubkey.length > 0 &&
    typeof item.video_url === 'string' &&
    item.video_url.length > 0
  );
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
    const parsed = JSON.parse(body);
    if (!Array.isArray(parsed)) {
      return null;
    }

    const valid = parsed.filter(isValidPreburnedVideo);
    if (valid.length === 0) {
      return null;
    }

    return valid.slice(0, limit);
  } catch {
    return null;
  }
}
