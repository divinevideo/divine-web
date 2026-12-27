// ABOUTME: Unit tests for shared NIP-39 external identity claim validation
// ABOUTME: Covers verifier contract rules, Bluesky blank-proof exemption, and malformed claims

import { describe, it, expect } from 'vitest';
import {
  VERIFIER_PLATFORMS,
  isValidVerifierPlatform,
  isValidHexPubkey,
  isValidBlueskyIdentity,
  isValidIdentity,
  isValidProof,
  namesSameAccount,
  shouldKeepPublishedClaim,
  tidyIdentity,
  validateExternalIdentityClaim,
} from './externalIdentityValidation';

const VALID_PUBKEY = 'a'.repeat(64);

describe('isValidVerifierPlatform', () => {
  it('accepts all supported verifier platforms', () => {
    for (const platform of VERIFIER_PLATFORMS) {
      expect(isValidVerifierPlatform(platform)).toBe(true);
    }
  });

  it('rejects unsupported or non-canonical platform names', () => {
    expect(isValidVerifierPlatform('')).toBe(false);
    expect(isValidVerifierPlatform('reddit')).toBe(false);
    expect(isValidVerifierPlatform('linkedin')).toBe(false);
    expect(isValidVerifierPlatform('GITHUB')).toBe(false);
  });
});

describe('isValidHexPubkey', () => {
  it('accepts 64-character hex pubkeys', () => {
    expect(isValidHexPubkey(VALID_PUBKEY)).toBe(true);
    expect(isValidHexPubkey('0123456789abcdefABCDEF'.repeat(2) + '0'.repeat(20))).toBe(true);
  });

  it('rejects malformed pubkeys', () => {
    expect(isValidHexPubkey('')).toBe(false);
    expect(isValidHexPubkey('a'.repeat(63))).toBe(false);
    expect(isValidHexPubkey('a'.repeat(65))).toBe(false);
    expect(isValidHexPubkey('g'.repeat(64))).toBe(false);
    expect(isValidHexPubkey('npub1' + 'a'.repeat(59))).toBe(false);
  });
});

describe('isValidBlueskyIdentity', () => {
  it('accepts domain handles and ATProto DIDs', () => {
    expect(isValidBlueskyIdentity('alice.bsky.social')).toBe(true);
    expect(isValidBlueskyIdentity('Alice.bsky.social')).toBe(true);
    expect(isValidBlueskyIdentity('sub.example-domain.org')).toBe(true);
    expect(isValidBlueskyIdentity('did:plc:z72i7hdynmk6r22z27h6tvur')).toBe(true);
    expect(isValidBlueskyIdentity('did:web:alice.example.com')).toBe(true);
  });

  it('rejects bare words, URLs, IP addresses, and proof sentence text', () => {
    expect(isValidBlueskyIdentity('')).toBe(false);
    expect(isValidBlueskyIdentity('alice')).toBe(false);
    expect(isValidBlueskyIdentity('@alice.bsky.social')).toBe(false);
    expect(isValidBlueskyIdentity('127.0.0.1')).toBe(false);
    expect(isValidBlueskyIdentity('https://bsky.app/profile/alice.bsky.social/post/3kabc')).toBe(false);
    expect(isValidBlueskyIdentity("I'm on divine.video, find me at: https://divine.video/profile/npub1test")).toBe(false);
    expect(isValidBlueskyIdentity('Verifying that I control the following Nostr public key: npub1test')).toBe(false);
    expect(isValidBlueskyIdentity('did:plc:')).toBe(false);
  });
});

describe('isValidIdentity and isValidProof', () => {
  it('accepts valid identities and proofs', () => {
    expect(isValidIdentity('semisol', 'github')).toBe(true);
    expect(isValidIdentity('bitcoinhackers.org/@semisol', 'mastodon')).toBe(true);
    expect(isValidIdentity('@alice', 'youtube')).toBe(true);
    expect(isValidProof('9721ce4ee4fceb3c7b532b0c')).toBe(true);
    expect(isValidProof('channelname/123')).toBe(true);
    expect(isValidProof('https://discord.com/channels/123/456/789')).toBe(true);
    expect(isValidProof('oauth')).toBe(true);
  });

  it('rejects empty, overlong, forbidden, and control characters', () => {
    expect(isValidIdentity('')).toBe(false);
    expect(isValidIdentity('a'.repeat(501))).toBe(false);
    expect(isValidIdentity('<script>')).toBe(false);
    expect(isValidIdentity("alice's")).toBe(false);
    expect(isValidIdentity('alice\nbob')).toBe(false);

    expect(isValidProof('')).toBe(false);
    expect(isValidProof('a'.repeat(501))).toBe(false);
    expect(isValidProof('<script>')).toBe(false);
    expect(isValidProof('proof\x00id')).toBe(false);
  });
});

describe('tidyIdentity', () => {
  it('drops surrounding space, and the leading @ of a Bluesky handle only', () => {
    expect(tidyIdentity('bluesky', ' @alice.bsky.social ')).toBe('alice.bsky.social');
    expect(tidyIdentity('bluesky', 'did:plc:abc')).toBe('did:plc:abc');
    expect(tidyIdentity('youtube', '@alice')).toBe('@alice');
    expect(tidyIdentity('bluesky', '@')).toBe('@');
  });
});

describe('namesSameAccount', () => {
  it('ignores what the verifier ignores when it matches a listed account', () => {
    expect(namesSameAccount('twitter', 'alice', 'Alice')).toBe(true);
    expect(namesSameAccount('x', '@alice', 'alice')).toBe(true);
    expect(namesSameAccount('tiktok', '@alice', 'alice')).toBe(true);
    expect(namesSameAccount('instagram', '@alice', 'alice')).toBe(true);
    expect(namesSameAccount('bluesky', '@Alice.bsky.social', 'alice.bsky.social')).toBe(true);
    expect(namesSameAccount('youtube', 'alice', '@Alice')).toBe(true);
    expect(namesSameAccount('github', ' alice ', 'ALICE')).toBe(true);
  });

  it('tells different accounts apart', () => {
    expect(namesSameAccount('twitter', 'alice', 'bob')).toBe(false);
    expect(namesSameAccount('twitter', '@', 'alice')).toBe(false);
    // The verifier keeps a Mastodon @ in place: it is part of server/@user
    expect(namesSameAccount('mastodon', 'mastodon.social/@alice', 'mastodon.social/alice')).toBe(false);
  });
});

describe('limits the verifier puts on what it can store', () => {
  const claim = { platform: 'github', identity: 'alice', proof: 'abc123' };

  it('rejects text that cannot be encoded', () => {
    expect(validateExternalIdentityClaim({ ...claim, identity: 'alice\ud800' }).valid).toBe(false);
    expect(validateExternalIdentityClaim({ ...claim, proof: 'abc\udc00' }).valid).toBe(false);
    expect(validateExternalIdentityClaim({ ...claim, identity: 'alice😀' }).valid).toBe(true);
  });

  it('accepts a claim whose storage key is exactly 512 bytes and no longer', () => {
    // "v|github|" + 10 + "|" + 427 + "|" + 64-character pubkey = 512 bytes
    const atLimit = { platform: 'github', identity: 'a'.repeat(10), proof: 'b'.repeat(427) };
    expect(validateExternalIdentityClaim(atLimit).valid).toBe(true);
    expect(validateExternalIdentityClaim({ ...atLimit, proof: 'b'.repeat(428) }).valid).toBe(false);
  });
});

describe('shouldKeepPublishedClaim', () => {
  it('keeps valid claims and claims for platforms the verifier does not handle', () => {
    expect(shouldKeepPublishedClaim({ platform: 'github', identity: 'alice', proof: 'abc123' })).toBe(true);
    expect(shouldKeepPublishedClaim({ platform: 'bluesky', identity: 'alice.bsky.social', proof: '' })).toBe(true);
    expect(shouldKeepPublishedClaim({ platform: 'reddit', identity: 'alice', proof: '' })).toBe(true);
    expect(shouldKeepPublishedClaim({ platform: 'bluesky', identity: '@alice.bsky.social', proof: '' })).toBe(true);
    // A stored link is judged as the id it is checked with
    expect(shouldKeepPublishedClaim({
      platform: 'twitter', identity: 'alice', proof: 'https://x.com/alice/status/123?ref={share}',
    })).toBe(true);
  });

  it('keeps an Instagram claim another client wrote without a proof', () => {
    // This page only ever lists Instagram accounts linked by signing in, so it
    // must not delete a claim it can't have written.
    expect(shouldKeepPublishedClaim({ platform: 'instagram', identity: 'example', proof: '' })).toBe(true);
  });

  it('drops malformed claims for platforms the verifier handles', () => {
    expect(shouldKeepPublishedClaim({ platform: 'github', identity: '', proof: 'abc123' })).toBe(false);
    expect(shouldKeepPublishedClaim({ platform: 'twitter', identity: 'alice', proof: '' })).toBe(false);
    expect(shouldKeepPublishedClaim({
      platform: 'bluesky',
      identity: 'Verifying that I control the following Nostr public key',
      proof: '',
    })).toBe(false);
  });
});

describe('validateExternalIdentityClaim', () => {
  it('accepts valid claims across platforms and canonicalizes x to twitter', () => {
    expect(validateExternalIdentityClaim({
      platform: 'github',
      identity: 'semisol',
      proof: 'abc123',
      pubkey: VALID_PUBKEY,
    })).toEqual({ valid: true });

    expect(validateExternalIdentityClaim({
      platform: 'X',
      identity: 'alice',
      proof: '1234567890',
      pubkey: VALID_PUBKEY,
    })).toEqual({ valid: true });
  });

  it('preserves Bluesky blank-proof exemption for valid handles and DIDs', () => {
    expect(validateExternalIdentityClaim({
      platform: 'bluesky',
      identity: 'alice.bsky.social',
      proof: '',
      pubkey: VALID_PUBKEY,
    })).toEqual({ valid: true });

    expect(validateExternalIdentityClaim({
      platform: 'bluesky',
      identity: 'did:plc:z72i7hdynmk6r22z27h6tvur',
      proof: '   ',
      pubkey: VALID_PUBKEY,
    })).toEqual({ valid: true });
  });

  it('rejects Bluesky claims with invalid handles even when proof is blank', () => {
    const result = validateExternalIdentityClaim({
      platform: 'bluesky',
      identity: "I'm on divine.video, find me at: https://divine.video/profile/npub1test",
      proof: '',
      pubkey: VALID_PUBKEY,
    });
    expect(result.valid).toBe(false);
    expect(result.error).toContain('Bluesky');

    expect(validateExternalIdentityClaim({
      platform: 'bluesky',
      identity: 'not-a-handle',
      proof: '',
      pubkey: VALID_PUBKEY,
    }).valid).toBe(false);
  });

  it('rejects Bluesky claims with malformed non-blank proofs', () => {
    const result = validateExternalIdentityClaim({
      platform: 'bluesky',
      identity: 'alice.bsky.social',
      proof: '<script>alert(1)</script>',
      pubkey: VALID_PUBKEY,
    });
    expect(result.valid).toBe(false);
    expect(result.error).toContain('proof');
  });

  it('requires proof for non-Bluesky platforms', () => {
    const result = validateExternalIdentityClaim({
      platform: 'twitter',
      identity: 'alice',
      proof: '',
      pubkey: VALID_PUBKEY,
    });
    expect(result.valid).toBe(false);
    expect(result.error).toContain('proof');
  });

  it('rejects invalid pubkey and unsupported platforms', () => {
    expect(validateExternalIdentityClaim({
      platform: 'github',
      identity: 'alice',
      proof: 'abc123',
      pubkey: 'bad-pubkey',
    })).toEqual({ valid: false, error: 'Invalid pubkey: must be 64-character hex' });

    const unsupported = validateExternalIdentityClaim({
      platform: 'reddit',
      identity: 'alice',
      proof: 'abc123',
      pubkey: VALID_PUBKEY,
    });
    expect(unsupported.valid).toBe(false);
    expect(unsupported.error).toContain('platform');
  });

  it('refuses a Bluesky claim too long to store even without a proof', () => {
    const identity = `did:web:${'a'.repeat(430)}`;
    expect(validateExternalIdentityClaim({ platform: 'bluesky', identity, proof: '' }).valid).toBe(false);
  });
});
