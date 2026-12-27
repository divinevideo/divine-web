// ABOUTME: Tests for NIP-39 external identity parsing and verification
// ABOUTME: Tests parseIdentityTag, verifyIdentityClaim, and useExternalIdentities hook

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';

// Mock nostrify
const mockNostrQuery = vi.fn();
vi.mock('@nostrify/react', () => ({
  useNostr: () => ({
    nostr: {
      query: mockNostrQuery,
    },
  }),
}));

// Mock verification cache
const mockGetCached = vi.fn().mockReturnValue(null);
const mockSetCached = vi.fn();
vi.mock('@/lib/verificationCache', () => ({
  getCachedVerification: (...args: unknown[]) => mockGetCached(...args),
  setCachedVerification: (...args: unknown[]) => mockSetCached(...args),
}));

// Mock API config; the service is off unless a test turns it on
const service = vi.hoisted(() => ({ baseUrl: '' }));
vi.mock('@/config/api', () => ({
  API_CONFIG: {
    verificationService: {
      get baseUrl() { return service.baseUrl; },
      timeout: 10000,
      endpoints: { verify: '/api/verify' },
    },
  },
  getFeatureFlag: () => service.baseUrl !== '',
}));

import {
  parseIdentityTag,
  verifyIdentityClaim,
  useExternalIdentities,
  SUPPORTED_PLATFORMS,
  type ExternalIdentity,
} from './useExternalIdentities';

const TEST_PUBKEY = 'a'.repeat(64);

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client: queryClient }, children);
  };
}

// -- parseIdentityTag --

describe('parseIdentityTag', () => {
  it('parses a GitHub identity tag', () => {
    const tag = ['i', 'github:semisol', '9721ce4ee4fceb3c7b532b0c'];
    const result = parseIdentityTag(tag);

    expect(result).toEqual({
      platform: 'github',
      identity: 'semisol',
      proof: '9721ce4ee4fceb3c7b532b0c',
      profileUrl: 'https://github.com/semisol',
      proofUrl: 'https://gist.github.com/semisol/9721ce4ee4fceb3c7b532b0c',
    });
  });

  it('reads a space-padded platform as its canonical name', () => {
    expect(parseIdentityTag(['i', ' github :semisol', 'abc'])).toMatchObject({
      platform: 'github',
      identity: 'semisol',
      profileUrl: 'https://github.com/semisol',
    });
    expect(parseIdentityTag(['i', ' X :alice', '1'])?.platform).toBe('twitter');
  });

  it('parses a Twitter identity tag', () => {
    const tag = ['i', 'twitter:semisol_public', '1619277047516401664'];
    const result = parseIdentityTag(tag);

    expect(result).toEqual({
      platform: 'twitter',
      identity: 'semisol_public',
      proof: '1619277047516401664',
      profileUrl: 'https://twitter.com/semisol_public',
      proofUrl: 'https://twitter.com/semisol_public/status/1619277047516401664',
    });
  });

  it('parses a Mastodon identity tag per NIP-39 format', () => {
    const tag = ['i', 'mastodon:bitcoinhackers.org/@semisol', '109775066355589413'];
    const result = parseIdentityTag(tag);

    expect(result).toEqual({
      platform: 'mastodon',
      identity: 'bitcoinhackers.org/@semisol',
      proof: '109775066355589413',
      profileUrl: 'https://bitcoinhackers.org/@semisol',
      proofUrl: 'https://bitcoinhackers.org/@semisol/109775066355589413',
    });
  });

  it('parses a Telegram identity tag', () => {
    const tag = ['i', 'telegram:1087295469', 'somechannel/123'];
    const result = parseIdentityTag(tag);

    expect(result).toEqual({
      platform: 'telegram',
      identity: '1087295469',
      proof: 'somechannel/123',
      profileUrl: 'https://t.me/1087295469',
      proofUrl: 'https://t.me/somechannel/123',
    });
  });

  it('returns null for non-i tags', () => {
    expect(parseIdentityTag(['p', 'somepubkey'])).toBeNull();
    expect(parseIdentityTag(['e', 'someeventid'])).toBeNull();
  });

  it('returns null for i tags without colon separator', () => {
    expect(parseIdentityTag(['i', 'nocolon'])).toBeNull();
  });

  it('returns null for empty/missing tag values', () => {
    expect(parseIdentityTag(['i'])).toBeNull();
    expect(parseIdentityTag(['i', ''])).toBeNull();
  });

  it('parses a Bluesky identity tag', () => {
    const tag = ['i', 'bluesky:alice.bsky.social', '3jxh5kdbmop2o'];
    const result = parseIdentityTag(tag);

    expect(result).toEqual({
      platform: 'bluesky',
      identity: 'alice.bsky.social',
      proof: '3jxh5kdbmop2o',
      profileUrl: 'https://bsky.app/profile/alice.bsky.social',
      proofUrl: 'https://bsky.app/profile/alice.bsky.social/post/3jxh5kdbmop2o',
    });
  });

  it('parses a Discord identity tag', () => {
    // The proof is the message link itself; invites stopped being accepted.
    const tag = ['i', 'discord:alice', 'https://discord.com/channels/1234567890123456789/9876543210987654321/1111222233334444555'];
    const result = parseIdentityTag(tag);

    expect(result).toEqual({
      platform: 'discord',
      identity: 'alice',
      proof: 'https://discord.com/channels/1234567890123456789/9876543210987654321/1111222233334444555',
      profileUrl: 'https://discord.com/users/alice',
      proofUrl: 'https://discord.com/channels/1234567890123456789/9876543210987654321/1111222233334444555',
    });
  });

  it('does not link legacy Discord invite proofs', () => {
    const result = parseIdentityTag(['i', 'discord:alice', 'AbCdEf']);

    expect(result?.proof).toBe('AbCdEf');
    expect(result?.proofUrl).toBe('');
  });

  it('does not link arbitrary Discord proof schemes', () => {
    const result = parseIdentityTag(['i', 'discord:alice', 'javascript:alert(1)']);

    expect(result?.proofUrl).toBe('');
  });

  it('handles unknown platforms with empty URLs', () => {
    const tag = ['i', 'linkedin:someone', 'someproof'];
    const result = parseIdentityTag(tag);

    expect(result).toEqual({
      platform: 'linkedin',
      identity: 'someone',
      proof: 'someproof',
      profileUrl: '',
      proofUrl: '',
    });
  });

  it('handles identity tag without proof', () => {
    const tag = ['i', 'github:semisol'];
    const result = parseIdentityTag(tag);

    expect(result).toEqual({
      platform: 'github',
      identity: 'semisol',
      proof: '',
      profileUrl: 'https://github.com/semisol',
      proofUrl: '',
    });
  });

  it('maps x platform to twitter config', () => {
    const tag = ['i', 'x:alice', '12345'];
    const result = parseIdentityTag(tag);

    expect(result).toEqual({
      platform: 'twitter',
      identity: 'alice',
      proof: '12345',
      profileUrl: 'https://twitter.com/alice',
      proofUrl: 'https://twitter.com/alice/status/12345',
    });
  });

  it('parses a YouTube identity tag', () => {
    const tag = ['i', 'youtube:alice', 'dQw4w9WgXcQ'];
    const result = parseIdentityTag(tag);

    expect(result).toEqual({
      platform: 'youtube',
      identity: 'alice',
      proof: 'dQw4w9WgXcQ',
      profileUrl: 'https://www.youtube.com/@alice',
      proofUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    });
  });

  it('parses a TikTok identity tag', () => {
    const tag = ['i', 'tiktok:alice', '7399477729245037867'];
    const result = parseIdentityTag(tag);

    expect(result).toEqual({
      platform: 'tiktok',
      identity: 'alice',
      proof: '7399477729245037867',
      profileUrl: 'https://www.tiktok.com/@alice',
      proofUrl: 'https://www.tiktok.com/@alice/video/7399477729245037867',
    });
  });
});

// -- SUPPORTED_PLATFORMS config --

describe('SUPPORTED_PLATFORMS', () => {
  it('has correct canVerifyInBrowser flags', () => {
    expect(SUPPORTED_PLATFORMS.github.canVerifyInBrowser).toBe(true);
    expect(SUPPORTED_PLATFORMS.twitter.canVerifyInBrowser).toBe(false);
    expect(SUPPORTED_PLATFORMS.mastodon.canVerifyInBrowser).toBe(false);
    expect(SUPPORTED_PLATFORMS.telegram.canVerifyInBrowser).toBe(false);
    expect(SUPPORTED_PLATFORMS.bluesky.canVerifyInBrowser).toBe(false);
    expect(SUPPORTED_PLATFORMS.discord.canVerifyInBrowser).toBe(false);
    expect(SUPPORTED_PLATFORMS.youtube.canVerifyInBrowser).toBe(false);
    expect(SUPPORTED_PLATFORMS.tiktok.canVerifyInBrowser).toBe(false);
  });

  it('generates correct Mastodon URLs for NIP-39 format', () => {
    const config = SUPPORTED_PLATFORMS.mastodon;
    expect(config.profileUrl('bitcoinhackers.org/@semisol'))
      .toBe('https://bitcoinhackers.org/@semisol');
    expect(config.proofUrl('bitcoinhackers.org/@semisol', '109775066355589413'))
      .toBe('https://bitcoinhackers.org/@semisol/109775066355589413');
  });

  it('generates correct Telegram proof URLs', () => {
    const config = SUPPORTED_PLATFORMS.telegram;
    expect(config.proofUrl('1087295469', 'somechannel/123'))
      .toBe('https://t.me/somechannel/123');
  });

  it('generates correct GitHub create proof URL', () => {
    const config = SUPPORTED_PLATFORMS.github;
    expect(config.createProofUrl?.('npub1test'))
      .toBe('https://gist.github.com/');
  });

  it('generates correct Twitter intent URL with npub', () => {
    const config = SUPPORTED_PLATFORMS.twitter;
    const npub = 'npub1testkey';
    const url = config.createProofUrl?.(npub) ?? '';
    expect(url).toContain('https://twitter.com/intent/tweet');
    expect(url).toContain(encodeURIComponent(npub));
  });

  it('has no createProofUrl for mastodon (instance-specific)', () => {
    expect(SUPPORTED_PLATFORMS.mastodon.createProofUrl).toBeUndefined();
  });

  it('has no createProofUrl for telegram', () => {
    expect(SUPPORTED_PLATFORMS.telegram.createProofUrl).toBeUndefined();
  });

  it('generates correct Bluesky URLs', () => {
    const config = SUPPORTED_PLATFORMS.bluesky;
    expect(config.profileUrl('alice.bsky.social'))
      .toBe('https://bsky.app/profile/alice.bsky.social');
    expect(config.proofUrl('alice.bsky.social', '3jxh5kdbmop2o'))
      .toBe('https://bsky.app/profile/alice.bsky.social/post/3jxh5kdbmop2o');
  });

  it('Bluesky verification text includes npub', () => {
    const texts = SUPPORTED_PLATFORMS.bluesky.verificationText('npub1abc');
    expect(texts.some((t) => t.includes('npub1abc'))).toBe(true);
  });

  it('GitHub verification text includes npub', () => {
    const texts = SUPPORTED_PLATFORMS.github.verificationText('npub1abc');
    expect(texts.some((t) => t.includes('npub1abc'))).toBe(true);
    expect(texts).toContain('My Divine public key is npub1abc');
    expect(texts).toContain('verify connecting this account with my divine account: npub1abc');
    // Backward compat: still accepts the standard NIP-39 text
    expect(texts).toContainEqual('Verifying that I control the following Nostr public key: npub1abc');
  });

  it('Twitter verification text includes npub or @divinevideoapp', () => {
    const texts = SUPPORTED_PLATFORMS.twitter.verificationText('npub1abc');
    expect(texts.some((t) => t.includes('npub1abc') || t.includes('@divinevideoapp'))).toBe(true);
  });

  it('Mastodon verification text includes npub', () => {
    const texts = SUPPORTED_PLATFORMS.mastodon.verificationText('npub1abc');
    expect(texts.some((t) => t.includes('npub1abc'))).toBe(true);
  });

  it('Telegram verification text includes npub', () => {
    const texts = SUPPORTED_PLATFORMS.telegram.verificationText('npub1abc');
    expect(texts.some((t) => t.includes('npub1abc'))).toBe(true);
  });

  it('generates correct Discord URLs', () => {
    const config = SUPPORTED_PLATFORMS.discord;
    expect(config.profileUrl('alice'))
      .toBe('https://discord.com/users/alice');
    // The proof is already the message link, so it is returned unchanged
    // rather than rebuilt as the discord.gg invite the verifier refuses.
    expect(config.proofUrl('alice', 'https://discord.com/channels/1234567890123456789/9876543210987654321/1111222233334444555'))
      .toBe('https://discord.com/channels/1234567890123456789/9876543210987654321/1111222233334444555');
  });

  it('Discord verification text includes npub', () => {
    const texts = SUPPORTED_PLATFORMS.discord.verificationText('npub1abc');
    expect(texts.some((t) => t.includes('npub1abc'))).toBe(true);
  });

  it('has no createProofUrl for discord', () => {
    expect(SUPPORTED_PLATFORMS.discord.createProofUrl).toBeUndefined();
  });

  it('generates correct YouTube URLs', () => {
    const config = SUPPORTED_PLATFORMS.youtube;
    expect(config.profileUrl('alice')).toBe('https://www.youtube.com/@alice');
    expect(config.profileUrl('@alice')).toBe('https://www.youtube.com/@alice');
    // A channel id has no @ form: youtube.com/@UC... is a handle that may not
    // exist, or may belong to someone else.
    expect(config.profileUrl('UC_x5XG1OV2P6uZZ5FSM9Ttw'))
      .toBe('https://www.youtube.com/channel/UC_x5XG1OV2P6uZZ5FSM9Ttw');
    // Tags published before the verifier settled on these forms still link.
    expect(config.profileUrl('channel/UC_x5XG1OV2P6uZZ5FSM9Ttw'))
      .toBe('https://www.youtube.com/channel/UC_x5XG1OV2P6uZZ5FSM9Ttw');
    expect(config.proofUrl('alice', 'dQw4w9WgXcQ'))
      .toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  });

  it('generates correct TikTok URLs', () => {
    const config = SUPPORTED_PLATFORMS.tiktok;
    expect(config.profileUrl('alice')).toBe('https://www.tiktok.com/@alice');
    expect(config.proofUrl('alice', '7399477729245037867'))
      .toBe('https://www.tiktok.com/@alice/video/7399477729245037867');
  });

  it('generates correct Discord URLs', () => {
    const config = SUPPORTED_PLATFORMS.discord;
    expect(config.profileUrl('alice'))
      .toBe('https://discord.com/users/alice');
    // The proof is already the message link, so it is returned unchanged
    // rather than rebuilt as the discord.gg invite the verifier refuses.
    expect(config.proofUrl('alice', 'https://discord.com/channels/1234567890123456789/9876543210987654321/1111222233334444555'))
      .toBe('https://discord.com/channels/1234567890123456789/9876543210987654321/1111222233334444555');
  });

  it('Discord verification text has quotes per NIP-39', () => {
    const text = SUPPORTED_PLATFORMS.discord.verificationText('npub1abc')[0];
    expect(text).toContain('"npub1abc"');
  });

  it('has no createProofUrl for discord', () => {
    expect(SUPPORTED_PLATFORMS.discord.createProofUrl).toBeUndefined();
  });
});

// -- verifyIdentityClaim --

describe('verifyIdentityClaim', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    global.fetch = vi.fn();
  });

  it('returns error for identity without proof URL', async () => {
    const identity: ExternalIdentity = {
      platform: 'github',
      identity: 'test',
      proof: '',
      profileUrl: 'https://github.com/test',
      proofUrl: '',
    };

    const result = await verifyIdentityClaim(identity, TEST_PUBKEY);
    expect(result.verified).toBe(false);
    expect(result.error).toBe('No proof URL');
  });

  it('returns manual for non-CORS platforms without fetching', async () => {
    const platforms = ['twitter', 'mastodon', 'telegram', 'bluesky', 'discord', 'youtube', 'tiktok'] as const;

    for (const platform of platforms) {
      const identity: ExternalIdentity = {
        platform,
        identity: platform === 'bluesky' ? 'test.bsky.social' : 'test',
        proof: '123',
        profileUrl: `https://example.com/${platform}`,
        proofUrl: 'https://example.com/proof',
      };

      const result = await verifyIdentityClaim(identity, TEST_PUBKEY);
      expect(result.verified).toBe(false);
      expect(result.error).toBe('manual');
    }

    // fetch should never have been called (no service, no browser verification)
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('fetches GitHub gist via API for verification', async () => {
    const identity: ExternalIdentity = {
      platform: 'github',
      identity: 'semisol',
      proof: 'abc123',
      profileUrl: 'https://github.com/semisol',
      proofUrl: 'https://gist.github.com/semisol/abc123',
    };

    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: true,
      text: () => Promise.resolve('some json with npub embedded'),
    });

    await verifyIdentityClaim(identity, TEST_PUBKEY);

    // Should use the GitHub API URL, not the gist URL
    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.github.com/gists/abc123',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('returns error on HTTP failure', async () => {
    const identity: ExternalIdentity = {
      platform: 'github',
      identity: 'test',
      proof: 'abc',
      profileUrl: 'https://github.com/test',
      proofUrl: 'https://gist.github.com/test/abc',
    };

    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      status: 404,
    });

    const result = await verifyIdentityClaim(identity, TEST_PUBKEY);
    expect(result.verified).toBe(false);
    expect(result.error).toBe('HTTP 404');
  });

  it('returns error on network failure', async () => {
    const identity: ExternalIdentity = {
      platform: 'github',
      identity: 'test',
      proof: 'abc',
      profileUrl: 'https://github.com/test',
      proofUrl: 'https://gist.github.com/test/abc',
    };

    (global.fetch as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('Network error'),
    );

    const result = await verifyIdentityClaim(identity, TEST_PUBKEY);
    expect(result.verified).toBe(false);
    expect(result.error).toBe('Network error');
  });

  it('returns error for unknown platform', async () => {
    const identity: ExternalIdentity = {
      platform: 'unknown',
      identity: 'test',
      proof: 'abc',
      profileUrl: '',
      proofUrl: 'https://example.com/proof',
    };

    const result = await verifyIdentityClaim(identity, TEST_PUBKEY);
    expect(result.verified).toBe(false);
    expect(result.error).toBe('Unknown platform');
  });

  it('returns cached result without fetching', async () => {
    mockGetCached.mockReturnValueOnce({ verified: true });

    const identity: ExternalIdentity = {
      platform: 'github',
      identity: 'alice',
      proof: 'abc123',
      profileUrl: 'https://github.com/alice',
      proofUrl: 'https://gist.github.com/alice/abc123',
    };

    const result = await verifyIdentityClaim(identity, TEST_PUBKEY);
    expect(result.verified).toBe(true);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('caches result after successful verification', async () => {
    const identity: ExternalIdentity = {
      platform: 'github',
      identity: 'alice',
      proof: 'abc123',
      profileUrl: 'https://github.com/alice',
      proofUrl: 'https://gist.github.com/alice/abc123',
    };

    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: true,
      text: () => Promise.resolve(`Verifying that I control the following Nostr public key: npub1${TEST_PUBKEY}`),
    });

    await verifyIdentityClaim(identity, TEST_PUBKEY);

    expect(mockSetCached).toHaveBeenCalledWith(
      'github', 'alice', 'abc123',
      TEST_PUBKEY,
      expect.objectContaining({ verified: expect.any(Boolean) }),
    );
  });
});

describe('verifyIdentityClaim with the verification service', () => {
  const github: ExternalIdentity = {
    platform: 'github',
    identity: 'alice',
    proof: 'abc123',
    profileUrl: 'https://github.com/alice',
    proofUrl: 'https://gist.github.com/alice/abc123',
  };

  beforeEach(() => {
    vi.resetAllMocks();
    service.baseUrl = 'https://verifier.example';
    global.fetch = vi.fn();
  });

  afterEach(() => {
    service.baseUrl = '';
  });

  it('treats malformed claims as unverified without a request (#825)', async () => {
    const malformed = [
      { ...github, identity: '' },
      { ...github, proof: '<script>' },
      { ...github, platform: 'bluesky', identity: 'Verifying that I control this key' },
    ];

    for (const claim of malformed) {
      const result = await verifyIdentityClaim(claim, TEST_PUBKEY);
      expect(result.verified).toBe(false);
      expect(result.error).not.toBe('manual');
    }

    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('caches a 400 as a definitive rejection instead of falling back or asking again (#825)', async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: false, status: 400 });

    const result = await verifyIdentityClaim(github, TEST_PUBKEY);

    expect(result.verified).toBe(false);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(mockSetCached).toHaveBeenCalledWith('github', 'alice', 'abc123', TEST_PUBKEY, result);

    // The next view uses the saved answer
    mockGetCached.mockReturnValueOnce(result);
    await expect(verifyIdentityClaim(github, TEST_PUBKEY)).resolves.toEqual(result);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('still checks a Bluesky handle published with its @', async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce(Response.json({ verified: true }));

    const result = await verifyIdentityClaim({
      ...github, platform: 'bluesky', identity: '@alice.bsky.social', proof: 'oauth',
    }, TEST_PUBKEY);

    expect(result.verified).toBe(true);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('does not cache an outage as a rejection', async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: false, status: 503 });

    const result = await verifyIdentityClaim({ ...github, platform: 'twitter' }, TEST_PUBKEY);

    expect(result.error).toBe('manual');
    expect(mockSetCached).not.toHaveBeenCalled();
  });
});

// -- useExternalIdentities hook --

describe('useExternalIdentities', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns empty array when no events found', async () => {
    mockNostrQuery.mockResolvedValueOnce([]);

    const { result } = renderHook(
      () => useExternalIdentities(TEST_PUBKEY),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual([]);
  });

  it('parses identity tags from kind 10011 event', async () => {
    mockNostrQuery.mockResolvedValueOnce([{
      kind: 10011,
      pubkey: TEST_PUBKEY,
      created_at: 1700000000,
      tags: [
        ['i', 'github:semisol', '9721ce4ee4fceb3c7b532b0c'],
        ['i', 'twitter:semisol_public', '1619277047516401664'],
      ],
      content: '',
      id: 'abc',
      sig: 'def',
    }]);

    const { result } = renderHook(
      () => useExternalIdentities(TEST_PUBKEY),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toHaveLength(2);
    expect(result.current.data![0].platform).toBe('github');
    expect(result.current.data![0].identity).toBe('semisol');
    expect(result.current.data![1].platform).toBe('twitter');
  });

  it('takes the most recent event when multiple returned', async () => {
    mockNostrQuery.mockResolvedValueOnce([
      {
        kind: 10011,
        pubkey: TEST_PUBKEY,
        created_at: 1700000000,
        tags: [['i', 'github:old', 'proof1']],
        content: '',
        id: 'old',
        sig: 'sig1',
      },
      {
        kind: 10011,
        pubkey: TEST_PUBKEY,
        created_at: 1700001000,
        tags: [['i', 'github:new', 'proof2']],
        content: '',
        id: 'new',
        sig: 'sig2',
      },
    ]);

    const { result } = renderHook(
      () => useExternalIdentities(TEST_PUBKEY),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toHaveLength(1);
    expect(result.current.data![0].identity).toBe('new');
  });

  it('breaks same-second replaceable event ties by lowest event id (NIP-01)', async () => {
    mockNostrQuery.mockResolvedValueOnce([
      {
        kind: 10011,
        pubkey: TEST_PUBKEY,
        created_at: 1700001000,
        tags: [['i', 'github:higher-id', 'proof1']],
        content: '',
        id: 'f'.repeat(64),
        sig: 'sig1',
      },
      {
        kind: 10011,
        pubkey: TEST_PUBKEY,
        created_at: 1700001000,
        tags: [['i', 'github:lower-id', 'proof2']],
        content: '',
        id: '1'.repeat(64),
        sig: 'sig2',
      },
    ]);

    const { result } = renderHook(
      () => useExternalIdentities(TEST_PUBKEY),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toHaveLength(1);
    expect(result.current.data![0].identity).toBe('lower-id');
  });

  it('skips non-i tags', async () => {
    mockNostrQuery.mockResolvedValueOnce([{
      kind: 10011,
      pubkey: TEST_PUBKEY,
      created_at: 1700000000,
      tags: [
        ['p', 'somepubkey'],
        ['i', 'github:real', 'proof'],
        ['e', 'someeventid'],
      ],
      content: '',
      id: 'abc',
      sig: 'def',
    }]);

    const { result } = renderHook(
      () => useExternalIdentities(TEST_PUBKEY),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toHaveLength(1);
    expect(result.current.data![0].platform).toBe('github');
  });

  it('is disabled when pubkey is undefined', () => {
    const { result } = renderHook(
      () => useExternalIdentities(undefined),
      { wrapper: createWrapper() },
    );

    expect(result.current.fetchStatus).toBe('idle');
  });

  it('is bounded: resolves with the events NPool returns on abort when a relay hangs forever (issue #415)', async () => {
    vi.useFakeTimers();

    // Simulate NPool.query against a fan-out where one relay never opens or
    // closes: the promise only settles (with partial results) once the
    // caller-provided signal aborts. Without a timeout signal, it hangs forever.
    mockNostrQuery.mockImplementation(
      (_filters: unknown, opts: { signal: AbortSignal }) =>
        new Promise((resolve) => {
          opts.signal.addEventListener('abort', () => {
            resolve([{
              kind: 10011,
              pubkey: TEST_PUBKEY,
              created_at: 1700000000,
              tags: [['i', 'github:semisol', '9721ce4ee4fceb3c7b532b0c']],
              content: '',
              id: 'abc',
              sig: 'def',
            }]);
          });
        }),
    );

    const { result } = renderHook(
      () => useExternalIdentities(TEST_PUBKEY),
      { wrapper: createWrapper() },
    );

    // Advance well past any reasonable timeout; the query must settle.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    vi.useRealTimers();

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toHaveLength(1);
    expect(result.current.data![0].identity).toBe('semisol');
  });

  it('settles with an empty result (not an error) if the aborted query throws', async () => {
    vi.useFakeTimers();

    mockNostrQuery.mockImplementation(
      (_filters: unknown, opts: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          opts.signal.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        }),
    );

    const { result } = renderHook(
      () => useExternalIdentities(TEST_PUBKEY),
      { wrapper: createWrapper() },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    vi.useRealTimers();

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual([]);
    expect(result.current.isError).toBe(false);
  });

  it('surfaces non-abort relay query failures', async () => {
    mockNostrQuery.mockRejectedValueOnce(new Error('relay exploded'));

    const { result } = renderHook(
      () => useExternalIdentities(TEST_PUBKEY),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.isError).toBe(true));
  });

  it('shows an account linked in another tab when the person comes back', async () => {
    const list = (created_at: number, tags: string[][]) => ({
      id: `list-${created_at}`, kind: 10011, pubkey: TEST_PUBKEY, created_at, content: '', sig: 'sig', tags,
    });
    mockNostrQuery.mockResolvedValue([list(1700000000, [['i', 'github:semisol', 'abc']])]);
    const { result } = renderHook(() => useExternalIdentities(TEST_PUBKEY), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.data).toHaveLength(1));

    mockNostrQuery.mockResolvedValue([
      list(1700000100, [['i', 'github:semisol', 'abc'], ['i', 'bluesky:alice.bsky.social', 'oauth']]),
    ]);
    act(() => { window.dispatchEvent(new Event('visibilitychange')); });

    await waitFor(() => expect(result.current.data).toHaveLength(2));
  });

  it('keeps the newest list against an older copy even after the page has been open a long time', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const list = (created_at: number, tags: string[][]) => ({
      id: `list-${created_at}`, kind: 10011, pubkey: TEST_PUBKEY, created_at, content: '', sig: 'sig', tags,
    });
    mockNostrQuery.mockResolvedValue([list(1700000100, [['i', 'github:semisol', 'abc']])]);
    const { result } = renderHook(() => useExternalIdentities(TEST_PUBKEY), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.data).toHaveLength(1));

    // Past the client's default gcTime, which collects data nothing is watching
    await act(async () => { await vi.advanceTimersByTimeAsync(20 * 60 * 1000); });
    mockNostrQuery.mockClear();
    mockNostrQuery.mockResolvedValue([list(1700000000, [])]);
    let reread: unknown;
    await act(async () => { reread = (await result.current.refetch()).data; });

    expect(mockNostrQuery).toHaveBeenCalledTimes(1);
    expect(reread).toEqual([expect.objectContaining({ platform: 'github', identity: 'semisol' })]);
  });

  it('queries kind 10011 with correct filters', async () => {
    mockNostrQuery.mockResolvedValueOnce([]);

    renderHook(
      () => useExternalIdentities(TEST_PUBKEY),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(mockNostrQuery).toHaveBeenCalled());
    expect(mockNostrQuery).toHaveBeenCalledWith(
      [{ kinds: [10011], authors: [TEST_PUBKEY], limit: 1 }],
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });
});

it('uses the profile for a signed Instagram claim without making a fake post link', () => {
  expect(parseIdentityTag(['i', 'instagram:example', 'oauth'])).toMatchObject({
    profileUrl: 'https://www.instagram.com/example/', proofUrl: '',
  });
  expect(parseIdentityTag(['i', 'tiktok:example', 'oauth'])?.proofUrl).toBe('');
});

it.each(['.', '..'])('links no profile for the Instagram name %j, which a browser reads as a path step', (name) => {
  expect(parseIdentityTag(['i', `instagram:${name}`, 'oauth'])?.profileUrl).toBe('');
});
