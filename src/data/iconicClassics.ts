import type { FunnelcakeVideoRaw } from '@/types/funnelcake';
import { parseIconicClassicsSnapshot } from '../../compute-js/src/iconicClassics.js';

const generatedModules = import.meta.glob<string>('./iconicClassics.generated.json', {
  eager: true,
  import: 'default',
  query: '?raw',
});

const PREBURNED_ICONIC_CLASSICS: FunnelcakeVideoRaw[] = parseIconicClassicsSnapshot(
  generatedModules['./iconicClassics.generated.json']
);

export function getPreburnedIconicClassics(): FunnelcakeVideoRaw[] {
  return PREBURNED_ICONIC_CLASSICS;
}
