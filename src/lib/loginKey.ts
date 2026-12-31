import { hexToBytes } from '@noble/hashes/utils';
import { bech32 } from '@scure/base';
import { getPublicKey, nip19 } from 'nostr-tools';
import { decrypt } from 'nostr-tools/nip49';

function decodeKey(value: string, password?: string): Uint8Array {
  if (/^[a-f0-9]{64}$/i.test(value)) return hexToBytes(value);
  if (value.startsWith('ncryptsec1')) {
    const { words } = bech32.decode(value as `ncryptsec1${string}`, 200);
    const payload = bech32.fromWords(words);
    if (!password || payload.length !== 91 || payload[1] > 18) throw new Error('Invalid encrypted key');
    return decrypt(value, password);
  }
  const decoded = nip19.decode(value);
  if (decoded.type !== 'nsec') throw new Error('Expected a secret key');
  return decoded.data;
}

export function normalizeLoginKey(value: string, password?: string): string {
  const key = decodeKey(value, password);
  try {
    getPublicKey(key);
    return nip19.nsecEncode(key);
  } finally {
    key.fill(0);
  }
}
