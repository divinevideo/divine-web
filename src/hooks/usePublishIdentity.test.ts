// ABOUTME: Tests for usePublishIdentity, useAddIdentity, and useRemoveIdentity hooks
// ABOUTME: Tests NIP-39 kind 10011 event publishing for identity management

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';

const mockSignEvent = vi.fn();
const mockNostrEvent = vi.fn();
const mockNostrQuery = vi.fn();
const mockRevoke = vi.hoisted(() => vi.fn());

const TEST_PUBKEY = 'a'.repeat(64);

// Mock nostrify
vi.mock('@nostrify/react', () => ({
  useNostr: () => ({
    nostr: {
      event: mockNostrEvent,
      query: mockNostrQuery,
    },
  }),
}));

// Mock useCurrentUser
vi.mock('./useCurrentUser', () => ({
  useCurrentUser: () => ({
    user: {
      pubkey: TEST_PUBKEY,
    },
    signer: {
      signEvent: mockSignEvent,
    },
  }),
}));

// Keep the real platform mapping; replace only the network call
vi.mock('@/lib/signInRevoke', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/signInRevoke')>()),
  revokeSignInLink: mockRevoke,
}));

import { useAddIdentity, useRemoveIdentity } from './usePublishIdentity';
import { useExternalIdentities } from './useExternalIdentities';
import { getCachedVerification, setCachedVerification } from '@/lib/verificationCache';

function newClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

function createWrapper(queryClient: QueryClient = newClient()) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client: queryClient }, children);
  };
}

// No existing identities; the signer signs as the user and the relay accepts.
function resetAddMocks() {
  vi.resetAllMocks();
  window.localStorage.clear();
  mockNostrQuery.mockResolvedValue([]);
  mockSignEvent.mockImplementation(async (event: Record<string, unknown>) => ({
    ...event,
    id: 'signed-event-id',
    pubkey: TEST_PUBKEY,
    sig: 'test-sig',
  }));
  mockNostrEvent.mockResolvedValue(undefined);
}

describe('useAddIdentity', () => {
  beforeEach(resetAddMocks);

  it('publishes kind 10011 event with identity tag', async () => {
    const { result } = renderHook(
      () => useAddIdentity(),
      { wrapper: createWrapper() },
    );

    await act(async () => {
      await result.current.mutateAsync({
        platform: 'github',
        identity: 'semisol',
        proof: 'abc123',
      });
    });

    expect(mockSignEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 10011,
        content: '',
        tags: [['i', 'github:semisol', 'abc123']],
      }),
    );
    expect(mockNostrEvent).toHaveBeenCalled();
  });

  it('signs event with correct kind and timestamp', async () => {
    const { result } = renderHook(
      () => useAddIdentity(),
      { wrapper: createWrapper() },
    );

    await act(async () => {
      await result.current.mutateAsync({
        platform: 'twitter',
        identity: 'alice',
        proof: '123456',
      });
    });

    const signedArgs = mockSignEvent.mock.calls[0][0];
    expect(signedArgs.kind).toBe(10011);
    expect(signedArgs.created_at).toBeGreaterThan(0);
    expect(signedArgs.content).toBe('');
  });

  it('refuses to publish when the signer signs as another account', async () => {
    mockSignEvent.mockImplementationOnce(async (event: Record<string, unknown>) => ({
      ...event,
      id: 'signed-event-id',
      pubkey: 'b'.repeat(64),
      sig: 'test-sig',
    }));

    const { result } = renderHook(
      () => useAddIdentity(),
      { wrapper: createWrapper() },
    );

    await act(async () => {
      await expect(
        result.current.mutateAsync({ platform: 'github', identity: 'test', proof: 'abc' }),
      ).rejects.toThrow('Signer pubkey does not match the logged-in account');
    });
    expect(mockNostrEvent).not.toHaveBeenCalled();
  });

  it('refuses to publish proof text in the identity slot', async () => {
    const { result } = renderHook(() => useAddIdentity(), { wrapper: createWrapper() });

    await act(async () => {
      await expect(result.current.mutateAsync({
        platform: 'bluesky',
        identity: `Verifying that I control the following Nostr public key: ${TEST_PUBKEY}`,
        proof: '',
      })).rejects.toThrow('Invalid Bluesky handle');
    });

    expect(mockSignEvent).not.toHaveBeenCalled();
    expect(mockNostrEvent).not.toHaveBeenCalled();
  });

  it('drops malformed claims on republish but keeps valid and unsupported-platform ones', async () => {
    mockNostrQuery.mockResolvedValue([{
      id: 'existing', kind: 10011, pubkey: TEST_PUBKEY, created_at: 1700000000, content: '', sig: 'sig',
      tags: [
        ['i', 'github:semisol', 'abc123'],
        ['i', 'bluesky:alice.bsky.social', ''],
        ['i', 'bluesky:Verifying that I control this key', ''],
        ['i', 'twitter:alice', ''],
        ['i', 'reddit:alice', 'post1'],
      ],
    }]);
    const queryClient = newClient();
    const { result } = renderHook(() => useAddIdentity(), { wrapper: createWrapper(queryClient) });

    await act(async () => {
      await result.current.mutateAsync({ platform: 'telegram', identity: '12345', proof: 'channel/1' });
    });

    expect(mockSignEvent.mock.calls[0][0].tags).toEqual([
      ['i', 'github:semisol', 'abc123'],
      ['i', 'bluesky:alice.bsky.social', ''],
      ['i', 'reddit:alice', 'post1'],
      ['i', 'telegram:12345', 'channel/1'],
    ]);
  });

  it('publishes a Bluesky handle without its @ and replaces the row that had one', async () => {
    mockNostrQuery.mockResolvedValue([{
      id: 'existing', kind: 10011, pubkey: TEST_PUBKEY, created_at: 1700000000, content: '', sig: 'sig',
      tags: [['i', 'bluesky:@alice.bsky.social', 'old'], ['i', 'github:semisol', 'abc123']],
    }]);
    const queryClient = newClient();
    const { result } = renderHook(() => useAddIdentity(), { wrapper: createWrapper(queryClient) });

    await act(async () => {
      await result.current.mutateAsync({
        platform: 'bluesky',
        identity: '@alice.bsky.social',
        proof: 'new',
        replaces: { platform: 'bluesky', identity: '@alice.bsky.social' },
      });
    });

    expect(mockSignEvent.mock.calls[0][0].tags).toEqual([
      ['i', 'github:semisol', 'abc123'],
      ['i', 'bluesky:alice.bsky.social', 'new'],
    ]);
    // Same account, so its sign-in record stays
    expect(mockRevoke).not.toHaveBeenCalled();
  });

  it('throws when sign event fails', async () => {
    mockSignEvent.mockRejectedValueOnce(new Error('Signing failed'));

    const { result } = renderHook(
      () => useAddIdentity(),
      { wrapper: createWrapper() },
    );

    await expect(
      act(async () => {
        await result.current.mutateAsync({
          platform: 'github',
          identity: 'test',
          proof: 'abc',
        });
      }),
    ).rejects.toThrow('Signing failed');
  });

  it('replaces an existing x: row cleanly without duplicating it', async () => {
    mockNostrQuery.mockResolvedValue([{
      kind: 10011,
      pubkey: TEST_PUBKEY,
      created_at: 1700000000,
      tags: [['i', 'x:alice', 'old-proof']],
      content: '',
      id: 'event1',
      sig: 'sig1',
    }]);

    const { result } = renderHook(
      () => useAddIdentity(),
      { wrapper: createWrapper() },
    );


    await act(async () => {
      await result.current.mutateAsync({
        platform: 'x',
        identity: 'alice',
        proof: 'new-proof',
      });
    });

    expect(mockSignEvent.mock.calls[0][0].tags).toEqual([['i', 'twitter:alice', 'new-proof']]);
  });

  async function setupExisting(tags: string[][]) {
    mockNostrQuery.mockResolvedValue([{
      kind: 10011,
      pubkey: TEST_PUBKEY,
      created_at: 1700000000,
      tags,
      content: '',
      id: 'event1',
      sig: 'sig1',
    }]);
    const hook = renderHook(() => useAddIdentity(), { wrapper: createWrapper() });
    return hook;
  }

  it('drops the edited row when an edit changes its identity, keeping other rows', async () => {
    const { result } = await setupExisting([
      ['i', 'github:alice', 'proof1'],
      ['i', 'youtube:dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
      ['i', 'youtube:@carol', 'xyz987'],
    ]);

    await act(async () => {
      await result.current.mutateAsync({
        platform: 'youtube',
        identity: '@alice',
        proof: 'dQw4w9WgXcQ',
        replaces: { platform: 'youtube', identity: 'dQw4w9WgXcQ' },
      });
    });

    expect(mockSignEvent).toHaveBeenCalledTimes(1);
    expect(mockSignEvent.mock.calls[0][0].tags).toEqual([
      ['i', 'github:alice', 'proof1'],
      ['i', 'youtube:@carol', 'xyz987'],
      ['i', 'youtube:@alice', 'dQw4w9WgXcQ'],
    ]);
  });

  it('keeps every other row when adding without replacing one', async () => {
    const { result } = await setupExisting([
      ['i', 'github:alice', 'proof1'],
      ['i', 'youtube:dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ]);

    await act(async () => {
      await result.current.mutateAsync({
        platform: 'youtube',
        identity: '@alice',
        proof: 'dQw4w9WgXcQ',
      });
    });

    expect(mockSignEvent.mock.calls[0][0].tags).toEqual([
      ['i', 'github:alice', 'proof1'],
      ['i', 'youtube:dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
      ['i', 'youtube:@alice', 'dQw4w9WgXcQ'],
    ]);
  });

  it('clears the replaced sign-in account with the list it just published', async () => {
    mockRevoke.mockResolvedValue({ revoked: true });
    setCachedVerification('bluesky', 'alice.bsky.social', 'oauth', TEST_PUBKEY, { verified: true });
    const { result } = await setupExisting([
      ['i', 'bluesky:alice.bsky.social', 'oauth'],
      ['i', 'github:alice', 'proof1'],
    ]);

    let added!: Awaited<ReturnType<typeof result.current.mutateAsync>>;
    await act(async () => {
      added = await result.current.mutateAsync({
        platform: 'bluesky',
        identity: 'bob.bsky.social',
        proof: 'https://bsky.app/profile/bob.bsky.social/post/3kabc',
        replaces: { platform: 'bluesky', identity: 'alice.bsky.social' },
      });
    });

    expect(added.event.tags).toEqual([
      ['i', 'github:alice', 'proof1'],
      ['i', 'bluesky:bob.bsky.social', 'https://bsky.app/profile/bob.bsky.social/post/3kabc'],
    ]);
    expect(mockRevoke).toHaveBeenCalledTimes(1);
    expect(mockRevoke).toHaveBeenCalledWith({
      platform: 'bluesky',
      identity: 'alice.bsky.social',
      pubkey: TEST_PUBKEY,
      list: added.event,
    });
    expect(mockNostrEvent.mock.invocationCallOrder[0]).toBeLessThan(mockRevoke.mock.invocationCallOrder[0]);
    expect(added.signIn).toEqual({ revoked: true });
    expect(getCachedVerification('bluesky', 'alice.bsky.social', 'oauth', TEST_PUBKEY)).toBeNull();
  });

  it('keeps the update and reports it when the verifier refuses to clear the replaced account', async () => {
    mockRevoke.mockResolvedValue({ revoked: false, code: 'unlink_claim_listed' });
    const { result } = await setupExisting([['i', 'twitter:alice', 'oauth']]);

    let added!: Awaited<ReturnType<typeof result.current.mutateAsync>>;
    await act(async () => {
      added = await result.current.mutateAsync({
        platform: 'x',
        identity: 'bob',
        proof: '123',
        replaces: { platform: 'x', identity: 'alice' },
      });
    });

    expect(mockRevoke).toHaveBeenCalledWith(expect.objectContaining({ platform: 'twitter', identity: 'alice' }));
    expect(added.signIn).toEqual({ revoked: false, code: 'unlink_claim_listed' });
  });

  it.each([
    ['the identity is unchanged', { platform: 'bluesky', identity: 'alice.bsky.social' }, 'bluesky:alice.bsky.social'],
    ['the replaced platform has no sign-in', { platform: 'github', identity: 'alice' }, 'github:alice'],
  ])('asks the verifier nothing when %s', async (_label, replaces, existingTag) => {
    const { result } = await setupExisting([['i', existingTag, 'oauth']]);

    let added!: Awaited<ReturnType<typeof result.current.mutateAsync>>;
    await act(async () => {
      added = await result.current.mutateAsync({
        platform: 'bluesky',
        identity: 'alice.bsky.social',
        proof: 'oauth',
        replaces,
      });
    });

    expect(mockRevoke).not.toHaveBeenCalled();
    expect(added.signIn).toBeNull();
  });

  it('asks the verifier nothing when the replaced account is one it refuses', async () => {
    // Proof text saved as the account (#825); the verifier answers 400 to its apostrophe
    const malformed = "I'm on divine.video, find me at: https://divine.video/profile/npub1alice";
    const { result } = await setupExisting([['i', `bluesky:${malformed}`, '']]);

    let added!: Awaited<ReturnType<typeof result.current.mutateAsync>>;
    await act(async () => {
      added = await result.current.mutateAsync({
        platform: 'bluesky',
        identity: 'alice.bsky.social',
        proof: '3kabc',
        replaces: { platform: 'bluesky', identity: malformed },
      });
    });

    expect(added.event.tags).toEqual([['i', 'bluesky:alice.bsky.social', '3kabc']]);
    expect(mockRevoke).not.toHaveBeenCalled();
    expect(added.signIn).toBeNull();
  });

  // The verifier matches accounts tidied and lowercased, so it would refuse
  // with unlink_claim_listed and the page would warn that nothing was cleared.
  it.each([
    ['in another letter case', 'twitter', 'alice', 'Alice'],
    ['with the @ another client kept', 'tiktok', '@alice', 'alice'],
    ['in an older YouTube spelling', 'youtube', 'alice', '@alice'],
  ])('asks the verifier nothing when an edit respells the account %s', async (_label, platform, saved, identity) => {
    const { result } = await setupExisting([['i', `${platform}:${saved}`, 'old']]);

    let added!: Awaited<ReturnType<typeof result.current.mutateAsync>>;
    await act(async () => {
      added = await result.current.mutateAsync({
        platform, identity, proof: 'new', replaces: { platform, identity: saved },
      });
    });

    expect(added.event.tags).toEqual([['i', `${platform}:${identity}`, 'new']]);
    expect(mockRevoke).not.toHaveBeenCalled();
    expect(added.signIn).toBeNull();
  });

  it('replaces a row that spells the same account differently instead of listing it twice', async () => {
    const { result } = await setupExisting([['i', 'twitter:Alice', 'old'], ['i', 'github:alice', 'proof1']]);

    let added!: Awaited<ReturnType<typeof result.current.mutateAsync>>;
    await act(async () => {
      added = await result.current.mutateAsync({ platform: 'twitter', identity: 'alice', proof: 'new' });
    });

    expect(added.event.tags).toEqual([['i', 'github:alice', 'proof1'], ['i', 'twitter:alice', 'new']]);
  });

  it('asks the verifier nothing when publishing the update fails', async () => {
    const { result } = await setupExisting([['i', 'bluesky:alice.bsky.social', 'oauth']]);
    mockNostrEvent.mockRejectedValueOnce(new Error('relay down'));

    await act(async () => {
      await expect(result.current.mutateAsync({
        platform: 'bluesky',
        identity: 'bob.bsky.social',
        proof: 'oauth',
        replaces: { platform: 'bluesky', identity: 'alice.bsky.social' },
      })).rejects.toThrow('relay down');
    });

    expect(mockRevoke).not.toHaveBeenCalled();
  });

  it('clears stale cached verification for an added or updated account', async () => {
    setCachedVerification('twitter', 'alice', 'new-proof', TEST_PUBKEY, {
      verified: false,
      error: 'HTTP 404',
    });

    const { result } = renderHook(
      () => useAddIdentity(),
      { wrapper: createWrapper() },
    );

    await act(async () => {
      await result.current.mutateAsync({
        platform: 'x',
        identity: 'alice',
        proof: 'new-proof',
      });
    });

    expect(getCachedVerification('twitter', 'alice', 'new-proof', TEST_PUBKEY)).toBeNull();
  });
});

describe('useAddIdentity list timestamp', () => {
  const CREATED_AT_KEY = ['external-identities-created-at', TEST_PUBKEY];
  let client: QueryClient;

  beforeEach(() => {
    resetAddMocks();
    client = newClient();
  });

  async function addAt(nowMs: number, previous?: number) {
    if (previous !== undefined) client.setQueryData(CREATED_AT_KEY, previous);
    const dateNow = vi.spyOn(Date, 'now').mockReturnValue(nowMs);
    try {
      const { result } = renderHook(() => useAddIdentity(), { wrapper: createWrapper(client) });
      let added!: Awaited<ReturnType<typeof result.current.mutateAsync>>;
      await act(async () => {
        added = await result.current.mutateAsync({ platform: 'github', identity: 'alice', proof: 'p' });
      });
      return added.event;
    } finally {
      dateNow.mockRestore();
    }
  }

  it('records the published list timestamp for the next publish to build on', async () => {
    const nowMs = 1_800_000_000_000;
    const event = await addAt(nowMs);

    expect(event.created_at).toBe(nowMs / 1000);
    expect(client.getQueryData(CREATED_AT_KEY)).toBe(event.created_at);
  });

  it('leaves the recorded timestamp alone when the publish fails', async () => {
    const nowMs = 1_800_000_000_000;
    const previous = nowMs / 1000 - 60;
    mockNostrEvent.mockRejectedValue(new Error('relay'));

    await expect(addAt(nowMs, previous)).rejects.toThrow('relay');

    expect(client.getQueryData(CREATED_AT_KEY)).toBe(previous);
  });

  it('dates a predecessor 599 seconds ahead one second later', async () => {
    const nowMs = 1_800_000_000_000;
    const now = nowMs / 1000;
    const event = await addAt(nowMs, now + 599);

    expect(event.created_at).toBe(now + 600);
  });

  it('does not build on a predecessor exactly 600 seconds ahead (the verifier window edge)', async () => {
    const nowMs = 1_800_000_000_000;
    const now = nowMs / 1000;
    const event = await addAt(nowMs, now + 600);

    expect(event.created_at).toBe(now);
  });
});

// The verifier page publishes its own kind 10011 list from another tab, so the
// list this tab loaded can be older than the one it is about to replace.
describe('publishing over a list that changed in another tab', () => {
  const list = (created_at: number, tags: string[][]) => ({
    id: `list-${created_at}`, kind: 10011, pubkey: TEST_PUBKEY, created_at, content: '', sig: 'sig', tags,
  });
  const MASTODON = ['i', 'mastodon:example.social/@alice', '123'];
  const BLUESKY = ['i', 'bluesky:alice.bsky.social', 'oauth'];
  const loaded = list(1_700_000_000, [MASTODON]);
  const linkedElsewhere = list(1_700_000_100, [MASTODON, BLUESKY]);
  let client: QueryClient;

  beforeEach(async () => {
    resetAddMocks();
    client = newClient();
    mockNostrQuery.mockResolvedValue([loaded]);
    const { result } = renderHook(() => useExternalIdentities(TEST_PUBKEY), { wrapper: createWrapper(client) });
    await waitFor(() => expect(result.current.data).toHaveLength(1));
  });

  it('keeps an account linked in another tab when adding one', async () => {
    mockNostrQuery.mockResolvedValue([linkedElsewhere]);
    const { result } = renderHook(() => useAddIdentity(), { wrapper: createWrapper(client) });

    await act(async () => {
      await result.current.mutateAsync({ platform: 'github', identity: 'alice', proof: 'abc123' });
    });

    expect(mockSignEvent.mock.calls[0][0].tags).toEqual([MASTODON, BLUESKY, ['i', 'github:alice', 'abc123']]);
  });

  it('keeps an account linked in another tab when removing one', async () => {
    mockNostrQuery.mockResolvedValue([linkedElsewhere]);
    const { result } = renderHook(() => useRemoveIdentity(), { wrapper: createWrapper(client) });

    await act(async () => {
      await result.current.mutateAsync({ platform: 'mastodon', identity: 'example.social/@alice' });
    });

    expect(mockSignEvent.mock.calls[0][0].tags).toEqual([BLUESKY]);
  });

  it.each([
    ['no relay answers the re-read', []],
    ['a relay answers with an older list', [list(1_600_000_000, [])]],
  ])('keeps the loaded accounts when %s', async (_label, answer) => {
    mockNostrQuery.mockResolvedValue(answer);
    const { result } = renderHook(() => useAddIdentity(), { wrapper: createWrapper(client) });

    await act(async () => {
      await result.current.mutateAsync({ platform: 'github', identity: 'alice', proof: 'abc123' });
    });

    expect(mockSignEvent.mock.calls[0][0].tags).toEqual([MASTODON, ['i', 'github:alice', 'abc123']]);
  });
});

describe('changes made close together', () => {
  const GITHUB = ['i', 'github:alice', 'abc123'];
  const TELEGRAM = ['i', 'telegram:12345', 'channel/1'];
  const BLUESKY = ['i', 'bluesky:alice.bsky.social', 'oauth'];
  const relayHolds = (...tags: string[][]) => mockNostrQuery.mockResolvedValue([{
    id: 'existing', kind: 10011, pubkey: TEST_PUBKEY, created_at: 1_700_000_000, content: '', sig: 'sig', tags,
  }]);
  const publishedTags = () => mockSignEvent.mock.calls.map(([event]) => event.tags);

  beforeEach(() => {
    resetAddMocks();
    mockRevoke.mockResolvedValue({ revoked: true });
  });

  it('keeps the first account when the relay has not indexed it before the second is added', async () => {
    relayHolds();
    const { result } = renderHook(() => useAddIdentity(), { wrapper: createWrapper() });

    await act(async () => {
      await result.current.mutateAsync({ platform: 'github', identity: 'alice', proof: 'abc123' });
      await result.current.mutateAsync({ platform: 'telegram', identity: '12345', proof: 'channel/1' });
    });

    expect(publishedTags()).toEqual([[GITHUB], [GITHUB, TELEGRAM]]);
  });

  it('remembers an account it read before a failed publish, even if the next read gets no answer', async () => {
    const client = newClient();
    relayHolds(TELEGRAM);
    const page = renderHook(
      () => ({ list: useExternalIdentities(TEST_PUBKEY), add: useAddIdentity() }),
      { wrapper: createWrapper(client) },
    );
    await waitFor(() => expect(page.result.current.list.data).toHaveLength(1));
    const addGitHub = () => page.result.current.add.mutateAsync({ platform: 'github', identity: 'alice', proof: 'abc123' });

    relayHolds(TELEGRAM, BLUESKY);
    mockNostrEvent.mockRejectedValueOnce(new Error('relay down'));
    await act(async () => { await expect(addGitHub()).rejects.toThrow('relay down'); });
    mockNostrQuery.mockResolvedValue([]);
    await act(async () => { await addGitHub(); });

    expect(publishedTags()[1]).toEqual([TELEGRAM, BLUESKY, GITHUB]);
  });

  it('builds the next change on the newer list when an older one is signed late', async () => {
    const client = newClient();
    relayHolds(TELEGRAM, BLUESKY);
    const openPage = () => renderHook(
      () => ({ list: useExternalIdentities(TEST_PUBKEY), add: useAddIdentity(), remove: useRemoveIdentity() }),
      { wrapper: createWrapper(client) },
    );
    const first = openPage();
    await waitFor(() => expect(first.result.current.list.data).toHaveLength(2));
    let sign!: () => void;
    mockSignEvent.mockImplementationOnce((event: { created_at: number }) => new Promise((resolve) => {
      sign = () => resolve({ ...event, id: 'late', pubkey: TEST_PUBKEY, sig: 'sig', created_at: event.created_at - 10 });
    }));
    let late!: Promise<unknown>;
    await act(async () => {
      late = first.result.current.remove.mutateAsync({ platform: 'bluesky', identity: 'alice.bsky.social' });
      await new Promise((r) => setTimeout(r, 0));
    });
    first.unmount();

    const second = openPage();
    await act(async () => { await second.result.current.remove.mutateAsync({ platform: 'telegram', identity: '12345' }); });
    await act(async () => { sign(); await late; });
    mockNostrQuery.mockResolvedValue([]);
    await act(async () => {
      await second.result.current.add.mutateAsync({ platform: 'github', identity: 'alice', proof: 'abc123' });
    });

    expect(publishedTags()).toEqual([[TELEGRAM], [BLUESKY], [BLUESKY, GITHUB]]);
  });

  it('still reads the current list when the page is closed right after the change', async () => {
    const client = newClient();
    relayHolds(TELEGRAM);
    const page = renderHook(
      () => ({ list: useExternalIdentities(TEST_PUBKEY), add: useAddIdentity() }),
      { wrapper: createWrapper(client) },
    );
    await waitFor(() => expect(page.result.current.list.data).toHaveLength(1));
    let answer!: (events: unknown[]) => void;
    mockNostrQuery.mockReturnValue(new Promise((resolve) => { answer = resolve; }));

    await act(async () => {
      const adding = page.result.current.add.mutateAsync({ platform: 'github', identity: 'alice', proof: 'abc123' });
      await new Promise((r) => setTimeout(r, 0));
      page.unmount();
      answer([{
        id: 'newer', kind: 10011, pubkey: TEST_PUBKEY, created_at: 1_700_000_100, content: '', sig: 'sig',
        tags: [TELEGRAM, BLUESKY],
      }]);
      await adding;
    });

    expect(publishedTags()).toEqual([[TELEGRAM, BLUESKY, GITHUB]]);
  });
});

it('waits for the list instead of replacing it when an account is added while it loads', async () => {
  resetAddMocks();
  let answer!: (events: unknown[]) => void;
  mockNostrQuery.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  const { result } = renderHook(() => useAddIdentity(), { wrapper: createWrapper() });

  await act(async () => {
    const adding = result.current.mutateAsync({ platform: 'github', identity: 'alice', proof: 'abc123' });
    await new Promise((r) => setTimeout(r, 0));
    answer([{
      id: 'existing', kind: 10011, pubkey: TEST_PUBKEY, created_at: 1_700_000_000, content: '', sig: 'sig',
      tags: [['i', 'telegram:12345', 'channel/1']],
    }]);
    await adding;
  });

  expect(mockSignEvent.mock.calls[0][0].tags).toEqual([
    ['i', 'telegram:12345', 'channel/1'],
    ['i', 'github:alice', 'abc123'],
  ]);
});

describe('useRemoveIdentity', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    window.localStorage.clear();
    mockRevoke.mockResolvedValue({ revoked: true });
    mockSignEvent.mockImplementation(async (event: Record<string, unknown>) => ({
      ...event,
      id: 'signed-event-id',
      pubkey: TEST_PUBKEY,
      sig: 'test-sig',
    }));
    mockNostrEvent.mockResolvedValue(undefined);
  });

  it('publishes event without the removed identity', async () => {
    // Simulate existing identities
    mockNostrQuery.mockResolvedValue([{
      kind: 10011,
      pubkey: TEST_PUBKEY,
      created_at: 1700000000,
      tags: [
        ['i', 'github:alice', 'proof1'],
        ['i', 'twitter:alice', 'proof2'],
      ],
      content: '',
      id: 'event1',
      sig: 'sig1',
    }]);

    const { result } = renderHook(
      () => useRemoveIdentity(),
      { wrapper: createWrapper() },
    );


    await act(async () => {
      await result.current.mutateAsync({
        platform: 'github',
        identity: 'alice',
      });
    });

    // Should publish with only the twitter identity remaining
    const signedArgs = mockSignEvent.mock.calls[0][0];
    expect(signedArgs.tags).toEqual([['i', 'twitter:alice', 'proof2']]);
  });

  it('drops malformed claims when removing another account, and keeps handles with an @', async () => {
    mockNostrQuery.mockResolvedValue([{
      id: 'existing', kind: 10011, pubkey: TEST_PUBKEY, created_at: 1700000000, content: '', sig: 'sig',
      tags: [
        ['i', 'github:semisol', 'abc123'],
        ['i', 'bluesky:@alice.bsky.social', ''],
        ['i', 'bluesky:Verifying that I control this key', ''],
      ],
    }]);
    const queryClient = newClient();
    const { result } = renderHook(() => useRemoveIdentity(), { wrapper: createWrapper(queryClient) });

    await act(async () => {
      await result.current.mutateAsync({ platform: 'github', identity: 'semisol' });
    });

    expect(mockSignEvent.mock.calls[0][0].tags).toEqual([['i', 'bluesky:@alice.bsky.social', '']]);
  });

  it('removes a row whose platform is space-padded in the published list', async () => {
    mockNostrQuery.mockResolvedValue([{
      kind: 10011,
      pubkey: TEST_PUBKEY,
      created_at: 1700000000,
      tags: [
        ['i', ' github :alice', 'proof1'],
        ['i', 'twitter:alice', 'proof2'],
      ],
      content: '',
      id: 'event1',
      sig: 'sig1',
    }]);
    const { result } = renderHook(() => useRemoveIdentity(), { wrapper: createWrapper() });

    await act(async () => {
      await result.current.mutateAsync({ platform: 'github', identity: 'alice' });
    });

    expect(mockSignEvent.mock.calls[0][0].tags).toEqual([['i', 'twitter:alice', 'proof2']]);
  });

  it('publishes empty tags when removing the only identity', async () => {
    mockNostrQuery.mockResolvedValue([{
      kind: 10011,
      pubkey: TEST_PUBKEY,
      created_at: 1700000000,
      tags: [['i', 'github:alice', 'proof1']],
      content: '',
      id: 'event1',
      sig: 'sig1',
    }]);

    const { result } = renderHook(
      () => useRemoveIdentity(),
      { wrapper: createWrapper() },
    );


    await act(async () => {
      await result.current.mutateAsync({
        platform: 'github',
        identity: 'alice',
      });
    });

    const signedArgs = mockSignEvent.mock.calls[0][0];
    expect(signedArgs.tags).toEqual([]);
    expect(signedArgs.kind).toBe(10011);
  });

  async function setup(tags: string[][]) {
    mockNostrQuery.mockResolvedValue([{
      kind: 10011,
      pubkey: TEST_PUBKEY,
      created_at: 1700000000,
      tags,
      content: '',
      id: 'event1',
      sig: 'sig1',
    }]);
    const hook = renderHook(() => useRemoveIdentity(), { wrapper: createWrapper() });
    return hook;
  }

  it('refuses to publish or revoke when the signer signs as another account', async () => {
    mockSignEvent.mockImplementation(async (event: Record<string, unknown>) => ({
      ...event,
      id: 'signed-event-id',
      pubkey: 'b'.repeat(64),
      sig: 'test-sig',
    }));
    const { result } = await setup([['i', 'bluesky:alice.bsky.social', 'oauth']]);

    await act(async () => {
      await expect(
        result.current.mutateAsync({ platform: 'bluesky', identity: 'alice.bsky.social' }),
      ).rejects.toThrow('Signer pubkey does not match the logged-in account');
    });

    expect(mockNostrEvent).not.toHaveBeenCalled();
    expect(mockRevoke).not.toHaveBeenCalled();
  });

  it('clears the sign-in record with the list it just published', async () => {
    const { result } = await setup([
      ['i', 'bluesky:alice.bsky.social', 'oauth'],
      ['i', 'github:alice', 'proof1'],
    ]);

    let removed!: Awaited<ReturnType<typeof result.current.mutateAsync>>;
    await act(async () => {
      removed = await result.current.mutateAsync({ platform: 'bluesky', identity: 'alice.bsky.social' });
    });

    expect(mockRevoke).toHaveBeenCalledTimes(1);
    expect(mockRevoke).toHaveBeenCalledWith({
      platform: 'bluesky',
      identity: 'alice.bsky.social',
      pubkey: TEST_PUBKEY,
      list: removed.event,
    });
    expect(removed.event.tags).toEqual([['i', 'github:alice', 'proof1']]);
    expect(mockNostrEvent.mock.invocationCallOrder[0]).toBeLessThan(mockRevoke.mock.invocationCallOrder[0]);
    expect(removed.signIn).toEqual({ revoked: true });
  });

  it('sends twitter for an x: row and removes the row from the published list', async () => {
    const { result } = await setup([
      ['i', 'x:alice', 'oauth'],
      ['i', 'github:alice', 'proof1'],
    ]);

    let removed!: Awaited<ReturnType<typeof result.current.mutateAsync>>;
    await act(async () => {
      removed = await result.current.mutateAsync({ platform: 'x', identity: 'alice' });
    });

    expect(removed.event.tags).toEqual([['i', 'github:alice', 'proof1']]);
    expect(mockRevoke).toHaveBeenCalledWith({
      platform: 'twitter',
      identity: 'alice',
      pubkey: TEST_PUBKEY,
      list: removed.event,
    });
  });

  it('clears cached verification for the unlinked account while keeping other accounts cached', async () => {
    setCachedVerification('bluesky', 'alice.bsky.social', 'oauth', TEST_PUBKEY, { verified: true });
    setCachedVerification('github', 'alice', 'proof1', TEST_PUBKEY, { verified: true });
    const { result } = await setup([
      ['i', 'bluesky:alice.bsky.social', 'oauth'],
      ['i', 'github:alice', 'proof1'],
    ]);

    await act(async () => {
      await result.current.mutateAsync({ platform: 'bluesky', identity: 'alice.bsky.social' });
    });

    expect(getCachedVerification('bluesky', 'alice.bsky.social', 'oauth', TEST_PUBKEY)).toBeNull();
    expect(getCachedVerification('github', 'alice', 'proof1', TEST_PUBKEY)).toEqual({ verified: true });
  });

  it('dates the replacement list one second past an ahead-of-clock predecessor within the verifier skew window', async () => {
    const now = Math.floor(Date.now() / 1000);
    mockNostrQuery.mockResolvedValue([{
      kind: 10011,
      pubkey: TEST_PUBKEY,
      created_at: now + 10,
      tags: [['i', 'bluesky:alice.bsky.social', 'oauth']],
      content: '',
      id: 'event1',
      sig: 'sig1',
    }]);
    const { result } = renderHook(() => useRemoveIdentity(), { wrapper: createWrapper() });

    let removed!: Awaited<ReturnType<typeof result.current.mutateAsync>>;
    await act(async () => {
      removed = await result.current.mutateAsync({ platform: 'bluesky', identity: 'alice.bsky.social' });
    });

    expect(removed.event.created_at).toBe(now + 11);
  });

  it('dates the replacement list one second past a predecessor from the same second', async () => {
    const nowMs = Date.now();
    const now = Math.floor(nowMs / 1000);
    // Pin the clock so the list and the replacement are signed in the same second
    const dateNow = vi.spyOn(Date, 'now').mockReturnValue(nowMs);
    try {
      mockNostrQuery.mockResolvedValue([{
        kind: 10011,
        pubkey: TEST_PUBKEY,
        created_at: now,
        tags: [['i', 'bluesky:alice.bsky.social', 'oauth']],
        content: '',
        id: 'event1',
        sig: 'sig1',
      }]);
      const { result } = renderHook(() => useRemoveIdentity(), { wrapper: createWrapper() });

      let removed!: Awaited<ReturnType<typeof result.current.mutateAsync>>;
      await act(async () => {
        removed = await result.current.mutateAsync({ platform: 'bluesky', identity: 'alice.bsky.social' });
      });

      expect(removed.event.created_at).toBe(now + 1);
    } finally {
      dateNow.mockRestore();
    }
  });

  it('does not propagate a bogus far-future predecessor timestamp past the 600s verifier window', async () => {
    const now = Math.floor(Date.now() / 1000);
    mockNostrQuery.mockResolvedValue([{
      kind: 10011,
      pubkey: TEST_PUBKEY,
      created_at: now + 1000,
      tags: [['i', 'bluesky:alice.bsky.social', 'oauth']],
      content: '',
      id: 'event1',
      sig: 'sig1',
    }]);
    const { result } = renderHook(() => useRemoveIdentity(), { wrapper: createWrapper() });

    let removed!: Awaited<ReturnType<typeof result.current.mutateAsync>>;
    await act(async () => {
      removed = await result.current.mutateAsync({ platform: 'bluesky', identity: 'alice.bsky.social' });
    });

    expect(removed.event.created_at).toBeGreaterThanOrEqual(now);
    expect(removed.event.created_at).toBeLessThan(now + 5);
  });

  it('does not ask the verifier about a platform without sign-in', async () => {
    const { result } = await setup([['i', 'github:alice', 'proof1']]);

    let removed!: Awaited<ReturnType<typeof result.current.mutateAsync>>;
    await act(async () => {
      removed = await result.current.mutateAsync({ platform: 'github', identity: 'alice' });
    });

    expect(mockRevoke).not.toHaveBeenCalled();
    expect(removed.signIn).toBeNull();
  });

  it('does not ask the verifier about an account it refuses, such as proof text', async () => {
    // Proof text saved as the account (#825); the verifier answers 400 to its apostrophe
    const malformed = "I'm on divine.video, find me at: https://divine.video/profile/npub1alice";
    const { result } = await setup([
      ['i', `bluesky:${malformed}`, ''],
      ['i', 'github:alice', 'proof1'],
    ]);

    let removed!: Awaited<ReturnType<typeof result.current.mutateAsync>>;
    await act(async () => {
      removed = await result.current.mutateAsync({ platform: 'bluesky', identity: malformed });
    });

    expect(removed.event.tags).toEqual([['i', 'github:alice', 'proof1']]);
    expect(mockRevoke).not.toHaveBeenCalled();
    expect(removed.signIn).toBeNull();
  });

  it('keeps the removal when the verifier refuses', async () => {
    const refusal = { revoked: false, code: 'unlink_claim_listed', error: 'This list still holds the linked account.' };
    mockRevoke.mockResolvedValueOnce(refusal);
    const { result } = await setup([
      ['i', 'bluesky:alice.bsky.social', 'oauth'],
      ['i', 'bluesky:Alice.bsky.social', 'oauth'],
    ]);

    let removed!: Awaited<ReturnType<typeof result.current.mutateAsync>>;
    await act(async () => {
      removed = await result.current.mutateAsync({ platform: 'bluesky', identity: 'alice.bsky.social' });
    });

    expect(removed.signIn).toEqual(refusal);
    expect(removed.event.tags).toEqual([['i', 'bluesky:Alice.bsky.social', 'oauth']]);
    expect(mockNostrEvent).toHaveBeenCalledTimes(1);
  });

  it('sends nothing to the verifier when publishing fails', async () => {
    mockNostrEvent.mockRejectedValueOnce(new Error('relay timeout'));
    const { result } = await setup([['i', 'bluesky:alice.bsky.social', 'oauth']]);

    await act(async () => {
      await expect(
        result.current.mutateAsync({ platform: 'bluesky', identity: 'alice.bsky.social' }),
      ).rejects.toThrow('relay timeout');
    });

    expect(mockRevoke).not.toHaveBeenCalled();
  });
});
