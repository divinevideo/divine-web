// ABOUTME: Per-account local record of wallet proofs and in-flight mint operations
// ABOUTME: The local copy is written before anything is published, so a failed relay write never loses ecash

import type { NostrEvent } from '@nostrify/nostrify';

import type { MeltQuote } from './mint';
import type { WireProof } from './nip60';
import type { NutzapTarget } from './nip61';

export interface PendingDeposit {
  mint: string;
  quote: string;
  /** BOLT11 invoice the user pays to fund the wallet. */
  request: string;
  amount: number;
  createdAt: number;
  /** When the mint stops honouring the quote (unix seconds), if it said. */
  expiry?: number;
  /** Dismissed by the user. Still checked until it is collected or expires: its invoice may already be paid. */
  hidden?: boolean;
}

/** Proofs handed to a mint for a Lightning payment whose outcome is not known yet. */
export interface PendingMelt {
  mint: string;
  quote: MeltQuote;
  proofs: WireProof[];
  createdAt: number;
}

/**
 * Ecash already locked to a recipient whose announcing 9321 event is not signed yet.
 * Written the moment the mint returns, so a failed or refused signature cannot strand it.
 */
export interface PendingNutzap {
  id: string;
  mint: string;
  /** Mint URL exactly as written in the recipient's 10019. */
  mintUrl: string;
  proofs: WireProof[];
  target: NutzapTarget;
  comment: string;
  /** Relays the recipient reads nutzaps from. */
  relays: string[];
  createdAt: number;
}

/** A signed nutzap event that no relay has accepted yet. */
export interface UndeliveredNutzap {
  event: NostrEvent;
  relays: string[];
}

export interface WalletState {
  version: 1;
  /**
   * Our newest signed wallet event (kind 17375, encrypted to self), kept
   * because the relay can take minutes to serve an event it has accepted. Until
   * it does, this copy is what stops a reload from creating a second wallet key.
   */
  walletEvent?: NostrEvent;
  /** Wallet events of ours that another device's wallet replaced. Their keys can still redeem nutzaps locked to them. */
  retiredWalletEvents: NostrEvent[];
  /** Our newest signed nutzap info event (kind 10019), re-sent as is rather than re-signed. */
  nutzapInfoEvent?: NostrEvent;
  mints: string[];
  /** Spendable proofs by normalized mint URL. */
  proofs: Record<string, WireProof[]>;
  deposits: PendingDeposit[];
  pendingMelts: PendingMelt[];
  pendingNutzaps: PendingNutzap[];
  outbox: UndeliveredNutzap[];
  /** IDs of the 7375 events that currently hold each mint's proofs. */
  tokenEvents: Record<string, string[]>;
  /** 7375 event IDs already decrypted and merged, so each is decrypted once. */
  seenTokenEvents: string[];
  /** 9321 event IDs already swapped into the wallet. */
  redeemedNutzaps: string[];
  /** Mints whose proofs changed since the last successful 7375 publish. */
  dirtyMints: string[];
}

export interface WalletStore {
  read(): WalletState;
  write(state: WalletState): void;
}

export function emptyWalletState(): WalletState {
  return {
    version: 1,
    retiredWalletEvents: [],
    mints: [],
    proofs: {},
    deposits: [],
    pendingMelts: [],
    pendingNutzaps: [],
    outbox: [],
    tokenEvents: {},
    seenTokenEvents: [],
    redeemedNutzaps: [],
    dirtyMints: [],
  };
}

export function walletStorageKey(pubkey: string): string {
  return `divine:cashu-wallet:v1:${pubkey}`;
}

/**
 * localStorage-backed store, one record per account.
 *
 * First-pass storage: synchronous, so a write is durable before the next
 * network call, but unencrypted. Anything that can run script on the origin
 * can read it.
 */
export function createLocalWalletStore(pubkey: string, storage: Storage = localStorage): WalletStore {
  const key = walletStorageKey(pubkey);
  return {
    read() {
      const raw = storage.getItem(key);
      if (!raw) return emptyWalletState();
      // An unreadable record may still hold proofs. Throw rather than return
      // an empty state that the next write would save over it.
      let parsed: Partial<WalletState>;
      try {
        parsed = JSON.parse(raw) as Partial<WalletState>;
      } catch {
        throw new Error('Wallet storage is unreadable');
      }
      if (parsed.version !== 1) {
        throw new Error('Wallet storage was written by a newer version');
      }
      return { ...emptyWalletState(), ...parsed };
    },
    write(state) {
      storage.setItem(key, JSON.stringify(state));
    },
  };
}

export function createMemoryWalletStore(initial: WalletState = emptyWalletState()): WalletStore {
  let state = structuredClone(initial);
  return {
    read: () => structuredClone(state),
    write: (next) => {
      state = structuredClone(next);
    },
  };
}
