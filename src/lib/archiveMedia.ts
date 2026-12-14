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

export function archiveMediaHash(detail: VideoDetail, mediaUrl?: string | null) {
  if (!mediaUrl) return undefined;
  const hashes = new Set<string>();
  const add = (value: unknown) => {
    const hash = normalizeHash(value);
    if (hash) hashes.add(hash);
  };
  const tags = detail.event.tags ?? [];
  const renditions = tags.filter(tag => tag[0] === 'imeta');
  add(/^https:\/\/(?:media|cdn)\.divine\.video\/([a-f0-9]{64})(?:[./?#]|$)/i.exec(mediaUrl)?.[1]);
  for (const tag of renditions) {
    const urls = tag.filter(field => field.startsWith('url ')).map(field => field.slice(4).trim());
    if (!urls.includes(mediaUrl)) continue;
    if (urls.length !== 1) return undefined;
    for (const field of tag) {
      if (field.startsWith('x ')) add(field.slice(2));
    }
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
