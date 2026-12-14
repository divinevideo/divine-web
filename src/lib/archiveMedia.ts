export const MODERATION_HOST = 'moderation-api.divine.video';

type VideoDetail = {
  event: { tags: string[][] };
  stats?: { sha256?: string };
};

function normalizeHash(value: unknown) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value) ? value.toLowerCase() : undefined;
}

export function archiveMediaHash(detail: VideoDetail) {
  const hashes = new Set<string>();
  const add = (value: unknown) => {
    const hash = normalizeHash(value);
    if (hash) hashes.add(hash);
  };
  add(detail.stats?.sha256);
  for (const [name, ...fields] of detail.event.tags ?? []) {
    if (name === 'x') add(fields[0]);
    if (name !== 'imeta') continue;
    for (const field of fields) {
      if (field.startsWith('x ')) add(field.slice(2));
      add(/^url https:\/\/(?:media|cdn)\.divine\.video\/([a-f0-9]{64})(?:[./?#]|$)/i.exec(field)?.[1]);
    }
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
