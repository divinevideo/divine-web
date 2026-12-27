import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DivineJWTSigner } from './DivineJWTSigner';
import { DIVINE_LOGIN_ORIGIN } from './divineLoginOrigin';

const mockFetch = vi.fn();
global.fetch = mockFetch as unknown as typeof fetch;

describe('DivineJWTSigner', () => {
  let mockToken: string;
  const rpcResponse = (result: unknown) => Response.json({ result });
  const mockPubkey = 'a'.repeat(64);

  beforeEach(() => {
    mockFetch.mockReset();
    mockToken = `mock-jwt-token-${Math.random().toString(36).slice(2)}`;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('uses the hosted divine signer RPC endpoint by default', async () => {
    mockFetch.mockResolvedValueOnce(rpcResponse(mockPubkey));

    const signer = new DivineJWTSigner({ token: mockToken });
    const pubkey = await signer.getPublicKey();

    expect(pubkey).toBe(mockPubkey);
    expect(mockFetch).toHaveBeenCalledWith(
      `${DIVINE_LOGIN_ORIGIN}/api/nostr`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${mockToken}`,
        },
        body: JSON.stringify({
          method: 'get_public_key',
          params: [],
        }),
      })
    );
  });

  it('caches the fetched public key', async () => {
    mockFetch.mockResolvedValueOnce(rpcResponse(mockPubkey));

    const signer = new DivineJWTSigner({ token: mockToken });

    await expect(signer.getPublicKey()).resolves.toBe(mockPubkey);
    await expect(signer.getPublicKey()).resolves.toBe(mockPubkey);

    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('coalesces concurrent public key lookups across signers that share a session token', async () => {
    mockFetch.mockImplementation(async () => rpcResponse(mockPubkey));

    const firstSigner = new DivineJWTSigner({ token: mockToken });
    const secondSigner = new DivineJWTSigner({ token: mockToken });

    await expect(Promise.all([
      firstSigner.getPublicKey(),
      secondSigner.getPublicKey(),
      firstSigner.getPublicKey(),
    ])).resolves.toEqual([mockPubkey, mockPubkey, mockPubkey]);

    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('signs events via the nostr RPC contract', async () => {
    const unsignedEvent = {
      kind: 1,
      content: 'Hello World',
      tags: [],
      created_at: 1234567890,
    };
    const signedEvent = {
      ...unsignedEvent,
      id: 'event-id-123',
      pubkey: mockPubkey,
      sig: 'signature-123',
    };

    mockFetch
      .mockResolvedValueOnce(rpcResponse(mockPubkey))
      .mockResolvedValueOnce(rpcResponse(signedEvent));

    const signer = new DivineJWTSigner({ token: mockToken });

    await expect(signer.signEvent(unsignedEvent)).resolves.toEqual(signedEvent);
    expect(mockFetch).toHaveBeenNthCalledWith(
      1,
      `${DIVINE_LOGIN_ORIGIN}/api/nostr`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${mockToken}`,
        },
        body: JSON.stringify({
          method: 'get_public_key',
          params: [],
        }),
      })
    );
    expect(mockFetch).toHaveBeenNthCalledWith(
      2,
      `${DIVINE_LOGIN_ORIGIN}/api/nostr`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${mockToken}`,
        },
        body: JSON.stringify({
          method: 'sign_event',
          params: [JSON.stringify({ ...unsignedEvent, pubkey: mockPubkey })],
        }),
      })
    );
  });

  it('self-heals the cached pubkey when the remote signer returns a different pubkey', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const stalePubkey = 'a'.repeat(64);
    const freshPubkey = 'b'.repeat(64);
    const unsignedEvent = {
      kind: 1,
      content: 'pubkey rotation',
      tags: [],
      created_at: 1234567890,
    };
    const signedEvent = {
      ...unsignedEvent,
      id: 'event-id-rotated',
      pubkey: freshPubkey, // remote signer used a different key than we cached
      sig: 'sig-rotated',
    };

    mockFetch
      .mockResolvedValueOnce(rpcResponse(stalePubkey))
      .mockResolvedValueOnce(rpcResponse(signedEvent))
      .mockResolvedValueOnce(rpcResponse(signedEvent));

    const signer = new DivineJWTSigner({ token: 'rotation-token' });

    // First sign uses the stale cached pubkey on the unsigned event,
    // but returns a signed event whose pubkey is the fresh one.
    await expect(signer.signEvent(unsignedEvent)).resolves.toEqual(signedEvent);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0].join(' ')).not.toContain(stalePubkey);
    expect(warn.mock.calls[0].join(' ')).not.toContain(freshPubkey);

    // The cache must now reflect the fresh pubkey, even though we never
    // re-fetched it from get_public_key.
    await expect(signer.getPublicKey()).resolves.toBe(freshPubkey);

    // Subsequent signEvent calls put the corrected pubkey on the unsigned event.
    await signer.signEvent(unsignedEvent);
    expect(mockFetch).toHaveBeenLastCalledWith(
      `${DIVINE_LOGIN_ORIGIN}/api/nostr`,
      expect.objectContaining({
        body: JSON.stringify({
          method: 'sign_event',
          params: [JSON.stringify({ ...unsignedEvent, pubkey: freshPubkey })],
        }),
      })
    );
  });

  it('routes nip04 and nip44 encryption through the same RPC endpoint', async () => {
    mockFetch
      .mockResolvedValueOnce(rpcResponse('nip04-ciphertext'))
      .mockResolvedValueOnce(rpcResponse('nip44-ciphertext'));

    const signer = new DivineJWTSigner({ token: mockToken });

    await expect(signer.nip04.encrypt('b'.repeat(64), 'secret')).resolves.toBe('nip04-ciphertext');
    await expect(signer.nip44.encrypt('c'.repeat(64), 'secret')).resolves.toBe('nip44-ciphertext');

    expect(mockFetch).toHaveBeenNthCalledWith(
      1,
      `${DIVINE_LOGIN_ORIGIN}/api/nostr`,
      expect.objectContaining({
        body: JSON.stringify({
          method: 'nip04_encrypt',
          params: ['b'.repeat(64), 'secret'],
        }),
      })
    );
    expect(mockFetch).toHaveBeenNthCalledWith(
      2,
      `${DIVINE_LOGIN_ORIGIN}/api/nostr`,
      expect.objectContaining({
        body: JSON.stringify({
          method: 'nip44_encrypt',
          params: ['c'.repeat(64), 'secret'],
        }),
      })
    );
  });

  it('rejects an HTTP error even when its body contains a result', async () => {
    mockFetch.mockResolvedValueOnce(Response.json({ result: mockPubkey }, { status: 403 }));
    const signer = new DivineJWTSigner({ token: mockToken });

    await expect(signer.getPublicKey()).rejects.toThrow('RPC failed: HTTP 403');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    [400, 'Invalid event JSON: missing field `kind`'],
    [403, 'Operation denied by policy'],
    [503, 'Database temporarily unavailable'],
    [504, 'RPC request timed out after 8s'],
  ])('passes on the reason the login server gives with HTTP %i', async (status, error) => {
    mockFetch.mockResolvedValueOnce(Response.json({ error }, { status }));
    const signer = new DivineJWTSigner({ token: mockToken });

    await expect(signer.signEvent({ kind: 1, content: '', tags: [], created_at: 1 })).rejects.toThrow(new Error(error));
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('asks the person to sign in again when the login server refuses the session', async () => {
    mockFetch.mockResolvedValueOnce(Response.json({ error: 'Invalid or expired token. Please log in again.' }, { status: 401 }));
    const signer = new DivineJWTSigner({ token: mockToken });

    await expect(signer.getPublicKey()).rejects.toThrow(new Error('Your Divine session expired. Sign in again.'));
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a gateway page', 502, '<html>Bad Gateway</html>'],
    ['an empty reason', 503, '{"error":""}'],
    ['a reason that is not text', 503, '{"error":{"code":"unavailable"}}'],
    ['internal details', 500, '{"error":"Invalid bunker_pubkey: malformed public key"}'],
  ])('gives only the status when the answer has %s', async (_answer, status, body) => {
    mockFetch.mockResolvedValueOnce(new Response(body, { status }));
    const signer = new DivineJWTSigner({ token: mockToken });

    await expect(signer.getPublicKey()).rejects.toThrow(`RPC failed: HTTP ${status}`);
  });

  it.each(['seconds', 'date'])('stops before retrying outside the deadline (%s)', async format => {
    vi.useFakeTimers();
    const wait = format === 'date' ? new Date(Date.now() + 90_000).toUTCString() : '1';
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': wait } }))
      .mockResolvedValueOnce(rpcResponse(mockPubkey));
    const signer = new DivineJWTSigner({ token: mockToken, timeout: 25 });
    const check = expect(signer.getPublicKey()).rejects.toThrow('HTTP 429');
    await vi.advanceTimersByTimeAsync(1500);
    await check;
    expect(mockFetch).toHaveBeenCalledOnce();
  });

  it('waits for a retry date within the deadline', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T10:00:00Z'));
    const wait = new Date(Date.now() + 2000).toUTCString();
    mockFetch.mockResolvedValueOnce(Response.json({ error: 'Too many requests' }, { status: 429, headers: { 'Retry-After': wait } }))
      .mockResolvedValueOnce(rpcResponse(mockPubkey));
    const request = new DivineJWTSigner({ token: mockToken }).getPublicKey();
    await vi.advanceTimersByTimeAsync(1999);
    expect(mockFetch).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    await expect(request).resolves.toBe(mockPubkey);
  });

  it('uses the same timeout for retry backoff and body consumption', async () => {
    vi.useFakeTimers();
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '1' } }))
      .mockResolvedValueOnce({ ok: true, status: 200, json: () => new Promise(() => {}) });
    const signer = new DivineJWTSigner({ token: mockToken, timeout: 1250 });
    const failed = vi.fn();
    const request = signer.getPublicKey().catch(failed);
    await vi.advanceTimersByTimeAsync(1250);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(failed).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('timeout') }));
    await request;
  });

  it('does not cache an earlier account’s key under a replacement token', async () => {
    let finish!: (response: Response) => void;
    mockFetch.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(rpcResponse('b'.repeat(64)));
    const signer = new DivineJWTSigner({ token: mockToken });
    const pending = signer.getPublicKey();
    signer.updateToken(mockToken + '-new');
    finish(rpcResponse(mockPubkey));
    await expect(pending).rejects.toThrow('Divine session expired');
    await expect(signer.getPublicKey()).resolves.toBe('b'.repeat(64));
  });

  it('does not retry after a timeout during default backoff', async () => {
    vi.useFakeTimers();
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 429 }));
    const signer = new DivineJWTSigner({ token: mockToken, timeout: 25 });
    const check = expect(signer.getPublicKey()).rejects.toThrow('Request timeout');
    await vi.advanceTimersByTimeAsync(1500);
    await check;
    expect(mockFetch).toHaveBeenCalledOnce();
  });

  it('does not retry a rate-limited request after its token expires', async () => {
    vi.useFakeTimers();
    const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 1 }));
    const signer = new DivineJWTSigner({ token: `header.${payload}.signature` });
    mockFetch
      .mockResolvedValueOnce(new Response(null, {
        status: 429,
        headers: { 'Retry-After': '2' },
      }))
      .mockResolvedValueOnce(rpcResponse(mockPubkey));

    await Promise.all([
      expect(signer.getPublicKey()).rejects.toThrow('Divine session expired'),
      vi.advanceTimersByTimeAsync(2000),
    ]);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('sends nothing once its token has expired (#818)', async () => {
    const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) - 1 }));
    const signer = new DivineJWTSigner({ token: `header.${payload}.signature` });

    await expect(signer.getPublicKey()).rejects.toThrow('Divine session expired');
    await expect(signer.signEvent({ kind: 1, content: '', tags: [], created_at: 1 })).rejects.toThrow('Divine session expired');
    await expect(signer.nip44.decrypt(mockPubkey, 'x')).rejects.toThrow('Divine session expired');
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
