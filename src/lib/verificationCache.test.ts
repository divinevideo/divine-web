// ABOUTME: Tests for NIP-39 verification localStorage cache
// ABOUTME: Tests TTL behavior for verified (24hr) and failed (15min) results

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  getCachedVerification,
  setCachedVerification,
  clearAccountVerificationCache,
  clearVerificationCache,
} from './verificationCache';

const PUBKEY = 'a'.repeat(64);

// Mock localStorage for Node.js environment
const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: (key: string) => store[key] || null,
    setItem: (key: string, value: string) => { store[key] = value; },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { store = {}; },
    get length() { return Object.keys(store).length; },
    key: (index: number) => Object.keys(store)[index] || null,
  };
})();

Object.defineProperty(global, 'localStorage', {
  value: localStorageMock,
  writable: true,
});

beforeEach(() => {
  localStorageMock.clear();
  vi.restoreAllMocks();
});

afterEach(() => {
  localStorageMock.clear();
});

describe('getCachedVerification', () => {
  it('returns null on cache miss', () => {
    expect(getCachedVerification('github', 'alice', 'abc123', PUBKEY)).toBeNull();
  });

  it('returns cached verified result within 24hr TTL', () => {
    setCachedVerification('github', 'alice', 'abc123', PUBKEY, { verified: true });
    const result = getCachedVerification('github', 'alice', 'abc123', PUBKEY);
    expect(result).toEqual({ verified: true });
  });

  it('returns cached failed result within 15min TTL', () => {
    setCachedVerification('github', 'bob', 'def456', PUBKEY, { verified: false, error: 'HTTP 404' });
    const result = getCachedVerification('github', 'bob', 'def456', PUBKEY);
    expect(result).toEqual({ verified: false, error: 'HTTP 404' });
  });

  it('keeps the verification service\'s code with a saved rejection', () => {
    setCachedVerification('discord', 'alice', 'https://discord.com/channels/1/2/3', PUBKEY, {
      verified: false,
      error: 'npub not found in message',
      code: 'discord_npub_not_in_message',
    });

    expect(
      getCachedVerification('discord', 'alice', 'https://discord.com/channels/1/2/3', PUBKEY),
    ).toEqual({
      verified: false,
      error: 'npub not found in message',
      code: 'discord_npub_not_in_message',
    });
  });

  it('expires verified results after 24 hours', () => {
    setCachedVerification('github', 'alice', 'abc123', PUBKEY, { verified: true });

    // Advance time past 24 hours
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 24 * 60 * 60 * 1000 + 1);

    expect(getCachedVerification('github', 'alice', 'abc123', PUBKEY)).toBeNull();
  });

  it('expires failed results after 15 minutes', () => {
    setCachedVerification('github', 'bob', 'def456', PUBKEY, { verified: false, error: 'HTTP 404' });

    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 15 * 60 * 1000 + 1);

    expect(getCachedVerification('github', 'bob', 'def456', PUBKEY)).toBeNull();
  });

  it('uses the full proof in the cache key', () => {
    setCachedVerification('github', 'alice', 'abcdefghij', PUBKEY, { verified: true });
    expect(getCachedVerification('github', 'alice', 'abcdefghij', PUBKEY)).toEqual({ verified: true });
    expect(getCachedVerification('github', 'alice', 'abcdefghXX', PUBKEY)).toBeNull();
    expect(getCachedVerification('github', 'alice', 'XXXXXXXX', PUBKEY)).toBeNull();
  });

  it('scopes cached results to the Nostr pubkey', () => {
    setCachedVerification('discord', 'alice', 'https://discord.com/channels/1/2/3', PUBKEY, {
      verified: true,
    });

    expect(
      getCachedVerification('discord', 'alice', 'https://discord.com/channels/1/2/3', 'b'.repeat(64)),
    ).toBeNull();
  });

  it('returns null on corrupted JSON', () => {
    setCachedVerification('github', 'alice', 'abc12345xx', PUBKEY, { verified: true });
    localStorageMock.setItem(localStorageMock.key(0)!, 'not-json');
    expect(getCachedVerification('github', 'alice', 'abc12345xx', PUBKEY)).toBeNull();
  });
});

describe('clearVerificationCache', () => {
  it('removes only verification keys', () => {
    setCachedVerification('github', 'alice', 'abc123', PUBKEY, { verified: true });
    setCachedVerification('twitter', 'bob', 'def456', PUBKEY, { verified: false, error: 'manual' });
    localStorageMock.setItem('other_key', 'should-stay');

    clearVerificationCache();

    expect(getCachedVerification('github', 'alice', 'abc123', PUBKEY)).toBeNull();
    expect(getCachedVerification('twitter', 'bob', 'def456', PUBKEY)).toBeNull();
    expect(localStorageMock.getItem('other_key')).toBe('should-stay');
  });

  it('handles empty localStorage', () => {
    expect(() => clearVerificationCache()).not.toThrow();
  });
});

describe('clearAccountVerificationCache matching', () => {
  const OTHER = 'b'.repeat(64);

  function rawEntry(platform: string, identity: string, proof: string) {
    const key = `divine_verify_${JSON.stringify([platform, identity, proof, PUBKEY])}`;
    localStorageMock.setItem(key, JSON.stringify({ verified: true, timestamp: Date.now() }));
    return key;
  }

  it('keeps entries for a different identity on the same platform', () => {
    setCachedVerification('bluesky', 'alice.bsky.social', 'oauth', PUBKEY, { verified: true });
    setCachedVerification('bluesky', 'bob.bsky.social', 'oauth', PUBKEY, { verified: true });

    clearAccountVerificationCache('bluesky', 'alice.bsky.social', PUBKEY);

    expect(getCachedVerification('bluesky', 'alice.bsky.social', 'oauth', PUBKEY)).toBeNull();
    expect(getCachedVerification('bluesky', 'bob.bsky.social', 'oauth', PUBKEY)).toEqual({ verified: true });
  });

  it('clears an entry stored under a non-canonical platform name', () => {
    const padded = rawEntry(' X ', 'alice', 'oauth');
    const upper = rawEntry('Twitter', 'alice', 'post1');
    const other = rawEntry('github', 'alice', 'gist1');

    clearAccountVerificationCache('twitter', 'alice', PUBKEY);

    expect(localStorageMock.getItem(padded)).toBeNull();
    expect(localStorageMock.getItem(upper)).toBeNull();
    expect(localStorageMock.getItem(other)).not.toBeNull();
  });

  it('reads a padded, upper-case platform argument as its canonical name', () => {
    setCachedVerification('twitter', 'alice', 'oauth', PUBKEY, { verified: true });
    setCachedVerification('twitter', 'alice', 'oauth', OTHER, { verified: true });

    clearAccountVerificationCache(' X ', 'alice', PUBKEY);

    expect(getCachedVerification('twitter', 'alice', 'oauth', PUBKEY)).toBeNull();
    expect(getCachedVerification('twitter', 'alice', 'oauth', OTHER)).toEqual({ verified: true });
  });
});

describe('clearAccountVerificationCache', () => {
  it('clears matching platform/identity entries case-insensitively (including x as twitter) for that pubkey only', () => {
    const otherPubkey = 'b'.repeat(64);
    setCachedVerification('bluesky', 'Alice.bsky.social', 'oauth', PUBKEY, { verified: true });
    setCachedVerification('bluesky', 'alice.bsky.social', 'post123', PUBKEY, { verified: true });
    setCachedVerification('twitter', 'alice', 'oauth', PUBKEY, { verified: true });
    setCachedVerification('github', 'alice', 'gist1', PUBKEY, { verified: true });
    setCachedVerification('bluesky', 'alice.bsky.social', 'oauth', otherPubkey, { verified: true });

    clearAccountVerificationCache('bluesky', 'alice.bsky.social', PUBKEY);
    expect(getCachedVerification('bluesky', 'Alice.bsky.social', 'oauth', PUBKEY)).toBeNull();
    expect(getCachedVerification('bluesky', 'alice.bsky.social', 'post123', PUBKEY)).toBeNull();
    expect(getCachedVerification('twitter', 'alice', 'oauth', PUBKEY)).toEqual({ verified: true });
    expect(getCachedVerification('github', 'alice', 'gist1', PUBKEY)).toEqual({ verified: true });
    expect(getCachedVerification('bluesky', 'alice.bsky.social', 'oauth', otherPubkey)).toEqual({ verified: true });

    clearAccountVerificationCache('x', '@ALICE', PUBKEY);
    expect(getCachedVerification('twitter', 'alice', 'oauth', PUBKEY)).toBeNull();

    setCachedVerification('instagram', 'example', 'oauth', PUBKEY, { verified: true });
    clearAccountVerificationCache('instagram', '@Example', PUBKEY);
    expect(getCachedVerification('instagram', 'example', 'oauth', PUBKEY)).toBeNull();
  });
});
