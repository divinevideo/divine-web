import { describe, expect, it, vi } from 'vitest';
import { NSecSigner } from '@nostrify/nostrify';
import { generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools';

import { fetchAccountEnforcement } from './accountStatus';

const API = 'https://api.example.com';
const secret = generateSecretKey();
const pubkey = getPublicKey(secret);
const signer = new NSecSigner(secret);

const answering = (status: number, body: unknown) => (
  vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(
    typeof body === 'string' ? body : JSON.stringify(body),
    { status, headers: { 'content-type': 'application/json' } },
  ))
);

describe('fetchAccountEnforcement', () => {
  it('asks for this account\'s status with a request signed by the account', async () => {
    const fetchImpl = answering(200, { pubkey, status: 'active' });
    expect(await fetchAccountEnforcement(API, pubkey, signer, undefined, fetchImpl)).toBe('clear');

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(`${API}/api/users/${pubkey}/status`);
    const header = new Headers(init!.headers).get('Authorization')!;
    expect(header.startsWith('Nostr ')).toBe(true);
    const event = JSON.parse(atob(header.slice('Nostr '.length)));
    expect(verifyEvent(event)).toBe(true);
    expect(event).toMatchObject({ kind: 27235, pubkey });
    expect(event.tags).toEqual(expect.arrayContaining([['u', url], ['method', 'GET']]));
  });

  it.each(['suspended', 'banned'])('reads %s as enforced', async (status) => {
    expect(await fetchAccountEnforcement(API, pubkey, signer, undefined, answering(200, { pubkey, status }))).toBe('enforced');
  });

  it('accepts the account written in another letter case', async () => {
    const fetchImpl = answering(200, { pubkey: pubkey.toUpperCase(), status: 'active' });
    expect(await fetchAccountEnforcement(API, pubkey, signer, undefined, fetchImpl)).toBe('clear');
  });

  it.each([
    ['a status it does not know', 200, { pubkey, status: 'limited' }],
    ['no status', 200, { pubkey }],
    ['an answer for another account', 200, { pubkey: 'ab'.repeat(32), status: 'active' }],
    ['an answer naming no account', 200, { status: 'active' }],
    ['a list', 200, [{ pubkey, status: 'active' }]],
    ['text that is not JSON', 200, '<html>bad gateway</html>'],
    ['a refusal', 403, { error: 'Authenticated signer does not match pubkey' }],
    ['the server being unable to tell', 503, { error: 'Account status is unavailable' }],
    ['the route being switched off', 404, { error: 'not enabled' }],
  ])('throws on %s, which is neither clear nor enforced', async (_name, status, body) => {
    await expect(fetchAccountEnforcement(API, pubkey, signer, undefined, answering(status, body))).rejects.toThrow();
  });

  it.each([403, 404, 429, 500, 503])('throws on HTTP %i even when the body looks like a clearance', async (status) => {
    // An error answer is not the server vouching for the account, whatever it carries.
    const fetchImpl = answering(status, { pubkey, status: 'active' });
    await expect(fetchAccountEnforcement(API, pubkey, signer, undefined, fetchImpl)).rejects.toThrow(String(status));
  });

  it('throws when the request cannot be signed, without sending anything', async () => {
    const fetchImpl = answering(200, { pubkey, status: 'active' });
    const refusing = { getPublicKey: async () => pubkey, signEvent: async () => { throw new Error('User rejected'); } };
    await expect(fetchAccountEnforcement(API, pubkey, refusing, undefined, fetchImpl)).rejects.toThrow('could not be signed');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('gives up on a signer that never answers, without sending anything', async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = answering(200, { pubkey, status: 'active' });
      const silent = { getPublicKey: async () => pubkey, signEvent: () => new Promise<never>(() => {}) };
      const check = fetchAccountEnforcement(API, pubkey, silent, undefined, fetchImpl);
      const outcome = expect(check).rejects.toThrow('could not be signed');
      await vi.advanceTimersByTimeAsync(31_000);
      await outcome;
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('throws when the network fails', async () => {
    const failing = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    await expect(fetchAccountEnforcement(API, pubkey, signer, undefined, failing)).rejects.toThrow('Failed to fetch');
  });
});
