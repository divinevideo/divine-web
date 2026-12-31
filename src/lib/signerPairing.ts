import { generateSecretKey, getPublicKey } from 'nostr-tools';
import { BunkerSigner, createNostrConnectURI } from 'nostr-tools/nip46';
import { SimplePool } from 'nostr-tools/pool';

import { buildBunkerLogin } from './bunkerSigner';

const relays = ['wss://relay.nsec.app', 'wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net'];

export async function pairSigner(signal: AbortSignal, showLink: (uri: string) => void) {
  signal.throwIfAborted();
  const client = generateSecretKey();
  const uri = createNostrConnectURI({
    clientPubkey: getPublicKey(client),
    secret: crypto.randomUUID(),
    relays,
    name: 'Divine',
    url: window.location.origin,
  });
  const pool = new SimplePool();
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const timeout = setTimeout(cancel, 120_000);
  signal.addEventListener('abort', cancel);
  let signer: BunkerSigner | undefined;
  const canceled = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason));
  });
  try {
    showLink(uri);
    signer = await Promise.race([
      BunkerSigner.fromURI(client, uri, { pool, skipSwitchRelays: true }, controller.signal),
      canceled,
    ]);
    controller.signal.throwIfAborted();
    const pubkey = await Promise.race([signer.getPublicKey(), canceled]);
    controller.signal.throwIfAborted();
    if (!/^[0-9a-f]{64}$/.test(pubkey)) throw new Error('Invalid account');
    return buildBunkerLogin(pubkey, signer.bp.pubkey, relays, client);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', cancel);
    await signer?.close().catch(() => {});
    pool.destroy();
    client.fill(0);
  }
}
