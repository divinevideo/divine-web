// ABOUTME: Withdraws an account's nutzap receive record (kind 10019) so it can no longer be paid
// ABOUTME: Needs no wallet key, so it runs for accounts that are not allowed to open their wallet

import type { NostrEvent, NostrFilter, NostrSigner } from '@nostrify/nostrify';

import { KIND_NUTZAP_INFO } from './nip60';
import type { WalletStore } from './walletStore';

const RELAY_TIMEOUT_MS = 8000;
const KIND_DELETION = 5;

export interface NutzapRetractionDeps {
  pubkey: string;
  signer: Pick<NostrSigner, 'signEvent'>;
  nostr: {
    /** Stored events from one relay; must throw unless that relay answered in full. */
    readComplete: (filters: NostrFilter[], relayUrl: string, signal: AbortSignal) => Promise<NostrEvent[]>;
    event: (event: NostrEvent, options?: { signal?: AbortSignal; relays?: string[] }) => Promise<unknown>;
  };
  store: WalletStore;
  /** The relay that holds the account's wallet events. */
  relayUrl: string;
  /**
   * Whether the withdrawal is still wanted. Asked again after each wait, just
   * before anything is stored or published: the signer or the relay can take
   * long enough for the restriction to be lifted meanwhile, and a deletion
   * published after that would take down a record the account may now have.
   */
  stillWanted?: () => boolean;
  now?: () => number;
}

/** The signer did not sign the deletion: it refused, or could not be reached. */
export class RetractionNotSignedError extends Error {
  constructor(readonly reason: unknown) {
    super('The deletion of the nutzap receive record was not signed');
    this.name = 'RetractionNotSignedError';
  }
}

/** The deletion covers an event when it names it, and was signed no earlier than it. */
function covers(deletion: NostrEvent, event: NostrEvent): boolean {
  return deletion.created_at >= event.created_at &&
    deletion.tags.some((tag) => tag[0] === 'e' && tag[1] === event.id);
}

const relaysNamedBy = (event: NostrEvent): string[] => event.tags
  .filter((tag) => tag[0] === 'relay' && typeof tag[1] === 'string' && /^wss:\/\//i.test(tag[1]))
  .map((tag) => tag[1]);

/**
 * Make sure the account's nutzap receive record is withdrawn.
 *
 * Publishes a NIP-09 deletion naming every copy of the record this browser
 * knows of, and the record's address, so a relay that deletes by address also
 * drops copies this read missed. The same shape as the mobile app's.
 *
 * Resolves `nothing-published` when the relay confirmed there is no record
 * and this browser holds none, without asking the signer for anything.
 * Resolves `no-longer-wanted` when `stillWanted` said so part-way: nothing
 * further was stored or published.
 * Resolves `retracted` once the account's relay has accepted a deletion that
 * names every copy the relay was seen to serve. Throws when that could not be
 * done; the caller tries again later.
 *
 * Success needs a completed read of the relay. Without one the deletion can
 * only name the record's address and whatever copy this browser holds, and
 * the Divine relay does not delete a kind 10019 by address: it would accept
 * the deletion and go on serving the record. Such a deletion is still sent,
 * for relays that do act on it, and then this throws so it is tried again.
 *
 * A deletion already signed is sent again unchanged while it still covers
 * what the relay serves, so repeating this costs no signature.
 */
export async function retractNutzapInfo(
  deps: NutzapRetractionDeps,
): Promise<'nothing-published' | 'retracted' | 'no-longer-wanted'> {
  const now = () => Math.floor((deps.now?.() ?? Date.now()) / 1000);
  const wanted = () => deps.stillWanted?.() ?? true;

  // Wallet storage that cannot be read may still hold a published record's
  // ID. The record is withdrawn by its address all the same.
  const state = await deps.store.read().catch(() => null);

  let remote: NostrEvent[] | null;
  try {
    remote = (await deps.nostr.readComplete(
      [{ kinds: [KIND_NUTZAP_INFO], authors: [deps.pubkey], limit: 2 }],
      deps.relayUrl,
      AbortSignal.timeout(RELAY_TIMEOUT_MS),
    )).filter((event) => event.kind === KIND_NUTZAP_INFO && event.pubkey === deps.pubkey);
  } catch {
    // No answer is not "no record": withdraw by address below.
    remote = null;
  }

  if (!wanted()) return 'no-longer-wanted';
  const known = [...(remote ?? []), ...(state?.nutzapInfoEvent ? [state.nutzapInfoEvent] : [])];
  const earlier = state?.nutzapRetraction;
  if (remote !== null && state !== null && known.length === 0) {
    return 'nothing-published';
  }

  let deletion = earlier && known.every((event) => covers(earlier, event)) ? earlier : undefined;
  if (!deletion) {
    const ids = Array.from(new Set(known.map((event) => event.id)));
    deletion = await deps.signer.signEvent({
      kind: KIND_DELETION,
      content: 'retract nutzap receive info',
      tags: [
        ...ids.map((id) => ['e', id]),
        ['a', `${KIND_NUTZAP_INFO}:${deps.pubkey}:`],
        ['k', String(KIND_NUTZAP_INFO)],
      ],
      // Not before anything it deletes, or a relay would keep the newer record.
      created_at: Math.max(now(), ...known.map((event) => event.created_at)),
    }).catch((error: unknown) => {
      throw new RetractionNotSignedError(error);
    });
    // The signer may have taken a while. A deletion nobody wants any more is dropped unsent and unstored.
    if (!wanted()) return 'no-longer-wanted';
    // A relay can act on the deletion though its answer never arrives. Keep
    // the deletion before sending it, so the old record is never sent again.
    const signed = deletion;
    await deps.store.update((next) => {
      next.nutzapRetraction = signed;
    }).catch(() => undefined);
  }

  // The account's relay must take it. Relays the record itself named are sent
  // it too, one at a time, since a shared publish reports success when any one accepts.
  if (!wanted()) return 'no-longer-wanted';
  const others = Array.from(new Set(known.flatMap(relaysNamedBy))).filter((relay) => relay !== deps.relayUrl);
  const send = (relay: string) => deps.nostr.event(deletion, { signal: AbortSignal.timeout(RELAY_TIMEOUT_MS), relays: [relay] });
  const [home] = await Promise.allSettled([send(deps.relayUrl), ...others.map(send)]);
  if (home.status === 'rejected') throw home.reason;
  // Sent, but without having seen what the relay serves it may have named nothing the relay will act on.
  if (remote === null) throw new Error('The relay could not be read, so the nutzap receive record is not known to be withdrawn');

  await deps.store.update((next) => {
    if (next.nutzapInfoEvent && covers(deletion, next.nutzapInfoEvent)) delete next.nutzapInfoEvent;
  }).catch(() => undefined);
  return 'retracted';
}
