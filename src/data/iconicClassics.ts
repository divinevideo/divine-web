import type { FunnelcakeVideoRaw } from '@/types/funnelcake';
import { normalizeIconicClassicsApiUrl, parseIconicClassicsSnapshot } from '../../compute-js/src/iconicClassics.js';

const generatedModules = import.meta.glob<string>('./iconicClassics.generated.json', {
  eager: true,
  import: 'default',
  query: '?raw',
});

const snapshot = parseIconicClassicsSnapshot(
  generatedModules['./iconicClassics.generated.json']
);

export function getPreburnedIconicClassics(apiBaseUrl: string): FunnelcakeVideoRaw[] {
  return snapshot?.apiBaseUrl === normalizeIconicClassicsApiUrl(apiBaseUrl)
    ? snapshot?.videos ?? []
    : [];
}
