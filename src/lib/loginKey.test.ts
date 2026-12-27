import { bytesToHex } from '@noble/hashes/utils';
import { generateSecretKey, nip19 } from 'nostr-tools';
import { encrypt } from 'nostr-tools/nip49';
import { describe, expect, it } from 'vitest';

import { normalizeLoginKey } from './loginKey';

describe('normalizeLoginKey', () => {
  const key = generateSecretKey();
  const encoded = nip19.nsecEncode(key);

  it('accepts a hex secret or nsec and rejects public keys and invalid scalars', () => {
    expect(normalizeLoginKey(bytesToHex(key).toUpperCase())).toEqual(encoded);
    expect(normalizeLoginKey(encoded)).toEqual(encoded);
    expect(() => normalizeLoginKey(nip19.npubEncode(bytesToHex(key)))).toThrow();
    expect(() => normalizeLoginKey('0'.repeat(64))).toThrow();
  });

  it('unlocks NIP-49 keys without trimming the password', () => {
    const encrypted = encrypt(key, ' pass ', 10);
    expect(normalizeLoginKey(encrypted, ' pass ')).toEqual(encoded);
    expect(() => normalizeLoginKey(encrypted, 'pass')).toThrow();
  });
});
