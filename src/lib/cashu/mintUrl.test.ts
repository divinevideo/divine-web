import { describe, expect, it } from 'vitest';
import { normalizeMintUrl as libNormalize } from '@cashu/cashu-ts';

import { MintUrlError, isSameMint, normalizeMintUrl, tryNormalizeMintUrl } from './mintUrl';
import { V8_MINT_URLS } from './testVectors';

describe('normalizeMintUrl (Vector 8)', () => {
  it.each(V8_MINT_URLS)('%j -> %j', (input, expected) => {
    if (expected === null) {
      expect(() => normalizeMintUrl(input)).toThrow(MintUrlError);
      expect(tryNormalizeMintUrl(input)).toBeNull();
    } else {
      expect(normalizeMintUrl(input)).toBe(expected);
    }
  });

  it('agrees with the Cashu library on every https URL it accepts', () => {
    for (const [input, expected] of V8_MINT_URLS) {
      if (expected !== null) expect(libNormalize(input)).toBe(expected);
    }
  });

  it('accepts local http mints only when asked to', () => {
    expect(() => normalizeMintUrl('http://localhost:3338/')).toThrow(MintUrlError);
    expect(normalizeMintUrl('http://localhost:3338/', { allowInsecureLocal: true })).toBe('http://localhost:3338');
    expect(normalizeMintUrl('http://127.0.0.1:3338', { allowInsecureLocal: true })).toBe('http://127.0.0.1:3338');
    expect(() => normalizeMintUrl('http://mint-1.example.com', { allowInsecureLocal: true })).toThrow(MintUrlError);
  });

  it('keeps path case, so two paths that differ by case are different mints', () => {
    expect(isSameMint('https://mint-1.example.com/Bitcoin', 'https://MINT-1.example.com/Bitcoin/')).toBe(true);
    expect(isSameMint('https://mint-1.example.com/Bitcoin', 'https://mint-1.example.com/bitcoin')).toBe(false);
    expect(isSameMint('not a url', 'not a url')).toBe(false);
  });
});
