import { describe, expect, it, vi } from 'vitest';
import { NSecSigner, type NostrEvent, type NostrFilter } from '@nostrify/nostrify';
import { generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools';

import { KIND_NUTZAP_INFO } from './nip60';
import { RetractionNotSignedError, retractNutzapInfo } from './nutzapRetraction';
import { createMemoryWalletStore, type WalletStore } from './walletStore';

const RELAY = 'wss://relay.divine.video';
const OTHER = 'wss://relay.elsewhere.example';
const secret = generateSecretKey();
const pubkey = getPublicKey(secret);
const base = new NSecSigner(secret);

/**
 * Relays that apply deletions by event ID. Only those listed in `deletesByAddress`
 * also act on a deletion's address. The Divine relay does not, for a kind 10019,
 * so the account's relay here does not either.
 */
function fakeRelays() {
  const held = new Map<string, NostrEvent[]>([[RELAY, []], [OTHER, []]]);
  const relays = {
    held,
    down: new Set<string>(),
    /** Relays whose reads fail while they still take writes. */
    unreadable: new Set<string>(),
    refuses: new Set<string>(),
    deletesByAddress: new Set<string>([OTHER]),
    readComplete: vi.fn(async (filters: NostrFilter[], relayUrl: string) => {
      if (relays.down.has(relayUrl) || relays.unreadable.has(relayUrl)) throw new Error('Relay ended the read before sending all stored events');
      return (held.get(relayUrl) ?? []).filter((event) => filters.some((filter) => filter.kinds?.includes(event.kind)));
    }),
    event: vi.fn(async (event: NostrEvent, options?: { relays?: string[] }) => {
      for (const relayUrl of options?.relays ?? []) {
        if (relays.down.has(relayUrl) || relays.refuses.has(relayUrl)) throw new Error('blocked: not accepted');
        if (event.kind !== 5) {
          held.get(relayUrl)!.push(event);
          continue;
        }
        const ids = new Set(event.tags.filter((tag) => tag[0] === 'e').map((tag) => tag[1]));
        const address = event.tags.find((tag) => tag[0] === 'a')?.[1];
        held.set(relayUrl, held.get(relayUrl)!.filter((stored) => !(
          stored.pubkey === event.pubkey && (
            ids.has(stored.id) ||
            (relays.deletesByAddress.has(relayUrl) && address === `${stored.kind}:${stored.pubkey}:` && stored.created_at <= event.created_at)
          )
        )));
      }
    }),
  };
  return relays;
}

const signedInfo = (created_at: number, relays: string[] = [RELAY]) => base.signEvent({
  kind: KIND_NUTZAP_INFO,
  content: '',
  tags: [...relays.map((relay) => ['relay', relay]), ['mint', 'https://mint.example.com', 'sat'], ['pubkey', '02'.padEnd(66, 'a')]],
  created_at,
});

function setup(store: WalletStore = createMemoryWalletStore()) {
  const relays = fakeRelays();
  const signEvent = vi.fn((event: Parameters<typeof base.signEvent>[0]) => base.signEvent(event));
  let clock = Date.parse('2026-12-16T00:00:00Z');
  const deps = { pubkey, signer: { signEvent }, nostr: relays, store, relayUrl: RELAY, now: () => clock };
  return { relays, signEvent, store, deps, tick: (ms: number) => { clock += ms; }, nowSeconds: () => Math.floor(clock / 1000) };
}

const deletionsSentTo = (s: ReturnType<typeof setup>, relay: string) => s.relays.event.mock.calls
  .filter(([event, options]) => event.kind === 5 && options?.relays?.includes(relay))
  .map(([event]) => event);

describe('retractNutzapInfo', () => {
  it('asks the signer for nothing when the relay confirms there is no record and this browser holds none', async () => {
    const s = setup();
    expect(await retractNutzapInfo(s.deps)).toBe('nothing-published');
    expect(s.signEvent).not.toHaveBeenCalled();
    expect(s.relays.event).not.toHaveBeenCalled();
  });

  it('deletes the published record by ID and by address, in the shape the mobile app uses', async () => {
    const s = setup();
    const info = await signedInfo(s.nowSeconds() - 100);
    s.relays.held.get(RELAY)!.push(info);

    expect(await retractNutzapInfo(s.deps)).toBe('retracted');
    const [deletion] = deletionsSentTo(s, RELAY);
    expect(verifyEvent(deletion)).toBe(true);
    expect(deletion).toMatchObject({ kind: 5, pubkey, content: 'retract nutzap receive info' });
    expect(deletion.tags).toEqual([['e', info.id], ['a', `10019:${pubkey}:`], ['k', '10019']]);
    expect(s.relays.held.get(RELAY)).toEqual([]);
  });

  it('withdraws a record this browser published that the relay does not serve yet', async () => {
    const s = setup();
    const info = await signedInfo(s.nowSeconds() - 5);
    await s.store.update((state) => {
      state.nutzapInfoEvent = info;
    });

    expect(await retractNutzapInfo(s.deps)).toBe('retracted');
    expect(deletionsSentTo(s, RELAY)[0].tags).toContainEqual(['e', info.id]);
    // The stored copy is gone, so nothing re-sends it later.
    expect((await s.store.read()).nutzapInfoEvent).toBeUndefined();
    expect((await s.store.read()).nutzapRetraction?.kind).toBe(5);
  });

  it('withdraws by address when the relay does not answer, since no answer is not "no record"', async () => {
    const s = setup();
    s.relays.down.add(RELAY);
    await expect(retractNutzapInfo(s.deps)).rejects.toThrow();
    expect(s.signEvent).toHaveBeenCalledTimes(1);
    expect(s.signEvent.mock.calls[0][0].tags).toEqual([['a', `10019:${pubkey}:`], ['k', '10019']]);
  });

  it('is not done when the relay took the deletion but could not be read: by address alone the relay keeps serving the record', async () => {
    const s = setup();
    const info = await signedInfo(s.nowSeconds() - 100);
    s.relays.held.get(RELAY)!.push(info);
    s.relays.unreadable.add(RELAY);

    // The deletion goes out, naming only the address, and the relay accepts it without acting on it.
    await expect(retractNutzapInfo(s.deps)).rejects.toThrow('could not be read');
    expect(deletionsSentTo(s, RELAY)).toHaveLength(1);
    expect(s.relays.held.get(RELAY)).toEqual([info]);

    // The next attempt reads the relay, names the record, and that is what removes it.
    s.relays.unreadable.clear();
    s.tick(120_000);
    expect(await retractNutzapInfo(s.deps)).toBe('retracted');
    expect(deletionsSentTo(s, RELAY).at(-1)!.tags).toContainEqual(['e', info.id]);
    expect(s.relays.held.get(RELAY)).toEqual([]);
  });

  it('is not done on the strength of an older copy this browser holds when the relay could not be read', async () => {
    const s = setup();
    const old = await signedInfo(s.nowSeconds() - 500);
    const current = await signedInfo(s.nowSeconds() - 100);
    await s.store.update((state) => {
      state.nutzapInfoEvent = old;
    });
    s.relays.held.get(RELAY)!.push(current);
    s.relays.unreadable.add(RELAY);

    await expect(retractNutzapInfo(s.deps)).rejects.toThrow('could not be read');
    expect(s.relays.held.get(RELAY)).toEqual([current]);
  });

  describe('when the withdrawal stops being wanted part-way', () => {
    it('signs nothing if that happens while the relay is being read', async () => {
      const s = setup();
      s.relays.held.get(RELAY)!.push(await signedInfo(s.nowSeconds() - 100));
      let wanted = true;
      const read = s.relays.readComplete.getMockImplementation()!;
      s.relays.readComplete.mockImplementation(async (...args) => {
        wanted = false; // the restriction is lifted while the read is out
        return read(...args);
      });

      expect(await retractNutzapInfo({ ...s.deps, stillWanted: () => wanted })).toBe('no-longer-wanted');
      expect(s.signEvent).not.toHaveBeenCalled();
      expect(s.relays.held.get(RELAY)).toHaveLength(1);
    });

    it('drops the deletion unsent and unstored if that happens while the signer is deciding', async () => {
      const s = setup();
      const info = await signedInfo(s.nowSeconds() - 100);
      s.relays.held.get(RELAY)!.push(info);
      let wanted = true;
      s.signEvent.mockImplementation(async (event) => {
        wanted = false; // lifted while the signer has the request
        return base.signEvent(event);
      });

      expect(await retractNutzapInfo({ ...s.deps, stillWanted: () => wanted })).toBe('no-longer-wanted');
      expect(s.relays.event).not.toHaveBeenCalled();
      expect((await s.store.read()).nutzapRetraction).toBeUndefined();
      // The record the account may now have is still there.
      expect(s.relays.held.get(RELAY)).toEqual([info]);
    });

    it('does not re-send a deletion kept from before once it is no longer wanted', async () => {
      const s = setup();
      const info = await signedInfo(s.nowSeconds() - 100);
      s.relays.held.get(RELAY)!.push(info);
      s.relays.refuses.add(RELAY);
      await expect(retractNutzapInfo(s.deps)).rejects.toThrow();
      s.relays.refuses.clear();
      s.relays.event.mockClear();

      expect(await retractNutzapInfo({ ...s.deps, stillWanted: () => false })).toBe('no-longer-wanted');
      expect(s.relays.event).not.toHaveBeenCalled();
      expect(s.relays.held.get(RELAY)).toEqual([info]);
    });
  });

  it('says so, in a way a caller can tell apart, when the signer does not sign the deletion', async () => {
    const s = setup();
    s.relays.held.get(RELAY)!.push(await signedInfo(s.nowSeconds() - 100));
    s.signEvent.mockRejectedValueOnce(new Error('User rejected'));

    await expect(retractNutzapInfo(s.deps)).rejects.toBeInstanceOf(RetractionNotSignedError);
    expect(s.relays.event).not.toHaveBeenCalled();
    expect((await s.store.read()).nutzapRetraction).toBeUndefined();
  });

  it('withdraws by address when wallet storage cannot be read', async () => {
    const s = setup({
      read: async () => { throw new Error('Wallet storage is unreadable'); },
      update: async () => { throw new Error('Wallet storage is unreadable'); },
    });
    expect(await retractNutzapInfo(s.deps)).toBe('retracted');
    expect(deletionsSentTo(s, RELAY)[0].tags).toEqual([['a', `10019:${pubkey}:`], ['k', '10019']]);
  });

  it('fails, keeping the signed deletion, when the account\'s relay does not take it', async () => {
    const s = setup();
    const info = await signedInfo(s.nowSeconds() - 100);
    s.relays.held.get(RELAY)!.push(info);
    s.relays.refuses.add(RELAY);

    await expect(retractNutzapInfo(s.deps)).rejects.toThrow('not accepted');
    const kept = (await s.store.read()).nutzapRetraction;
    expect(kept?.tags).toContainEqual(['e', info.id]);

    // The next attempt sends the same deletion again: no second signature.
    s.relays.refuses.clear();
    s.tick(120_000);
    expect(await retractNutzapInfo(s.deps)).toBe('retracted');
    expect(s.signEvent).toHaveBeenCalledTimes(1);
    expect(deletionsSentTo(s, RELAY).at(-1)!.id).toBe(kept!.id);
  });

  it('sends the deletion to every relay the record names, each on its own, and needs only the account\'s relay to accept', async () => {
    const s = setup();
    const info = await signedInfo(s.nowSeconds() - 100, [RELAY, OTHER]);
    s.relays.held.get(RELAY)!.push(info);
    s.relays.held.get(OTHER)!.push(info);

    expect(await retractNutzapInfo(s.deps)).toBe('retracted');
    expect(s.relays.held.get(OTHER)).toEqual([]);
    for (const [, options] of s.relays.event.mock.calls) expect(options?.relays).toHaveLength(1);

    // Another relay refusing does not undo it.
    const again = setup();
    again.relays.held.get(RELAY)!.push(info);
    again.relays.refuses.add(OTHER);
    expect(await retractNutzapInfo(again.deps)).toBe('retracted');
  });

  it('signs a new deletion when a newer record has appeared since the last one', async () => {
    const s = setup();
    const first = await signedInfo(s.nowSeconds() - 100);
    s.relays.held.get(RELAY)!.push(first);
    await retractNutzapInfo(s.deps);

    // Another device publishes the record again.
    s.tick(60_000);
    const second = await signedInfo(s.nowSeconds());
    s.relays.held.get(RELAY)!.push(second);
    s.tick(1000);
    expect(await retractNutzapInfo(s.deps)).toBe('retracted');
    expect(s.signEvent).toHaveBeenCalledTimes(2);
    expect(deletionsSentTo(s, RELAY).at(-1)!.tags).toContainEqual(['e', second.id]);
    expect(s.relays.held.get(RELAY)).toEqual([]);
  });

  it('dates the deletion no earlier than the record, so a relay does not keep a record from a fast clock', async () => {
    const s = setup();
    const ahead = await signedInfo(s.nowSeconds() + 90);
    s.relays.held.get(RELAY)!.push(ahead);

    await retractNutzapInfo(s.deps);
    expect(deletionsSentTo(s, RELAY)[0].created_at).toBe(ahead.created_at);
    expect(s.relays.held.get(RELAY)).toEqual([]);
  });

  it('costs no signature once the record is gone', async () => {
    const s = setup();
    s.relays.held.get(RELAY)!.push(await signedInfo(s.nowSeconds() - 100));
    await retractNutzapInfo(s.deps);
    s.signEvent.mockClear();

    expect(await retractNutzapInfo(s.deps)).toBe('nothing-published');
    expect(s.signEvent).not.toHaveBeenCalled();
  });
});
