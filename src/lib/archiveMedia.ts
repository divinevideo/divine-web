export const MODERATION_HOST = 'moderation-api.divine.video';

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

export function divineMediaHash(url?: string) {
  return url ? /^https:\/\/(?:media|cdn)\.divine\.video\/([a-f0-9]{64})(?:[./?#]|$)/i.exec(url)?.[1]?.toLowerCase() : undefined;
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
  if (!mediaUrl) return undefined;
  const hashes = new Set<string>();
  const add = (value: unknown) => {
    const hash = normalizeHash(value);
    if (hash) hashes.add(hash);
  };
  const tags = detail.event.tags ?? [];
  const renditions = tags.filter(tag => tag[0] === 'imeta');
  add(divineMediaHash(mediaUrl));
  for (const tag of renditions) {
    const urls = imetaValues(tag, 'url');
    if (!urls.includes(mediaUrl)) continue;
    if (urls.length !== 1) return undefined;
    imetaValues(tag, 'x').forEach(add);
  }
  if (renditions.length <= 1) {
    add(detail.stats?.sha256);
    add(tags.find(tag => tag[0] === 'x')?.[1]);
  }
  return hashes.size === 1 ? [...hashes][0] : undefined;
}

export async function checkArchiveMedia(
  hash: string | undefined,
  request: (url: string) => Promise<Response>,
): Promise<'public' | 'age' | 'blocked'> {
  if (!hash) throw new Error('Archive media hash unavailable');
  const response = await request(`https://${MODERATION_HOST}/check-result/${hash}`);
  if (!response.ok) throw new Error('Archive media lookup unavailable');
  const result = await response.json();
  if (normalizeHash(result?.sha256) !== hash || typeof result.blocked !== 'boolean'
    || typeof result.age_restricted !== 'boolean' || result.moderated !== true) {
    throw new Error('Invalid archive media result');
  }
  if (result.blocked || result.quarantined || result.action === 'QUARANTINE' || result.action === 'PERMANENT_BAN') return 'blocked';
  return result.age_restricted || result.action === 'AGE_RESTRICTED' ? 'age' : 'public';
}
