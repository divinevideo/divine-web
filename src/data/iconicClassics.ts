import type { FunnelcakeVideoRaw } from '@/types/funnelcake';

const generatedModules = import.meta.glob<unknown>('./iconicClassics.generated.json', {
  eager: true,
  import: 'default',
});

function isValidIconicClassicRow(value: unknown): value is FunnelcakeVideoRaw {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    candidate.id.length > 0 &&
    typeof candidate.pubkey === 'string' &&
    candidate.pubkey.length > 0 &&
    typeof candidate.video_url === 'string' &&
    candidate.video_url.length > 0
  );
}

export function parseIconicClassicsPayload(payload: unknown): FunnelcakeVideoRaw[] {
  if (!Array.isArray(payload)) {
    return [];
  }

  return payload.filter(isValidIconicClassicRow);
}

const PREBURNED_ICONIC_CLASSICS: FunnelcakeVideoRaw[] = parseIconicClassicsPayload(
  generatedModules['./iconicClassics.generated.json']
);

export function getPreburnedIconicClassics(): FunnelcakeVideoRaw[] {
  return PREBURNED_ICONIC_CLASSICS;
}
