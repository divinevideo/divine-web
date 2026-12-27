import { generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';
import { SimplePool } from 'nostr-tools/pool';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pairSigner } from './signerPairing';

describe('signer pairing', () => {
  afterEach(() => vi.restoreAllMocks());

  it('accepts only the echoed secret and saves the signer and account as distinct keys', async () => {
    const remote = generateSecretKey();
    const account = getPublicKey(generateSecretKey());
    let receive!: (event: unknown) => void;
    vi.spyOn(SimplePool.prototype, 'subscribe').mockImplementation((_relays, _filter, options) => {
      receive = options.onevent as typeof receive;
      return { close: vi.fn() };
    });
    const destroy = vi.spyOn(SimplePool.prototype, 'destroy');
    let link!: URL;
    const pending = pairSigner(new AbortController().signal, (uri) => { link = new URL(uri); });
    const conversation = nip44.v2.utils.getConversationKey(remote, link.hostname);
    const send = (result: string, id = 'connect') => receive({
      pubkey: getPublicKey(remote),
      content: nip44.v2.encrypt(JSON.stringify({ result, id }), conversation),
    });
    const publish = vi.spyOn(SimplePool.prototype, 'publish').mockImplementation((_relays, event) => {
      const request = JSON.parse(nip44.v2.decrypt(event.content, conversation));
      expect(request.method).toBe('get_public_key');
      send(account, request.id);
      return [Promise.resolve('ok')];
    });
    expect(link.protocol).toBe('nostrconnect:');
    expect(link.searchParams.getAll('relay').every((relay) => relay.startsWith('wss://'))).toBe(true);
    send('unrelated');
    await Promise.resolve();
    expect(publish).not.toHaveBeenCalled();
    send(link.searchParams.get('secret')!);
    const login = await pending;
    expect(login.pubkey).toBe(account);
    expect(login.data.bunkerPubkey).toBe(getPublicKey(remote));
    const client = nip19.decode(login.data.clientNsec);
    expect(client.type === 'nsec' && getPublicKey(client.data)).toBe(link.hostname);
    expect(destroy).toHaveBeenCalled();
  });

  it('releases the relay pool when the scan is abandoned', async () => {
    vi.spyOn(SimplePool.prototype, 'subscribe').mockImplementation((_relays, _filter, options) => {
      options.abort?.addEventListener('abort', () => options.onclose?.([]));
      return { close: vi.fn() };
    });
    const destroy = vi.spyOn(SimplePool.prototype, 'destroy');
    const controller = new AbortController();
    const pending = pairSigner(controller.signal, vi.fn());
    controller.abort();
    await expect(pending).rejects.toThrow();
    expect(destroy).toHaveBeenCalled();
  });
});
