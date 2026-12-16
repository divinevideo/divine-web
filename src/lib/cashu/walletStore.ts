// ABOUTME: Per-account local record of wallet proofs and in-flight mint operations
// ABOUTME: The local copy is written before anything is published, so a failed relay write never loses ecash

import type { NostrEvent } from '@nostrify/nostrify';

import type { MeltQuote, SavedOutputs } from './mint';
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

/**
 * A request to a mint that creates ecash, recorded before it is sent.
 *
 * It is removed in the same write that stores the request's result, so a
 * record that is still here means the result never arrived. The ecash can then
 * be rebuilt from `outputs` if the mint did act on the request.
 */
export interface PendingOperation {
  id: string;
  kind: 'deposit' | 'split' | 'lock' | 'receive';
  mint: string;
  outputs: SavedOutputs;
  /** Secrets of the proofs the request spends; gone from the wallet if the mint acted on it. */
  spends: string[];
  createdAt: number;
  /** When the mint first answered that it had signed none of the outputs. */
  emptySince?: number;
  /** For a deposit: the quote it collects. */
  quote?: string;
  /**
   * For a deposit, when the mint had signed nothing for it and the wait for a
   * late arrival was over. A new request may then be made, but this record
   * is kept until the quote is settled: it is still the only way back to the
   * ecash if the old request does get carried out.
   */
  stale?: boolean;
  /** For a lock: what is needed to announce the nutzap once its ecash is known. */
  nutzap?: Pick<PendingNutzap, 'mintUrl' | 'target' | 'comment' | 'relays'>;
  /** For a receive: the nutzap event being collected. */
  nutzapId?: string;
}

/** A signed nutzap event that no relay has accepted yet. */
export interface UndeliveredNutzap {
  event: NostrEvent;
  relays: string[];
  /** Lock operation that produced these proofs, so late delivery can report `paid` to waiting retries. */
  operationId?: string;
}

/** Terminal outcome of a nutzap lock operation, persisted across tabs so waiting retries do not double-pay. */
export type SettledLockOutcome =
  | { id: string; status: 'unsigned' }
  | { id: string; status: 'delivered'; delivered: number };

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
  /**
   * Our signed deletion (kind 5) of the nutzap info event, kept from the
   * moment it is signed. While it is here, no nutzap info event dated at or
   * before it counts as published, and the same deletion is sent again rather
   * than a new one signed.
   */
  nutzapRetraction?: NostrEvent;
  /**
   * ID of a nutzap info event signed because the one before it had gone
   * unserved. If this one goes unserved too, the relay is not serving this
   * account's record at all, and no further ones are signed.
   */
  nutzapInfoReissued?: string;
  mints: string[];
  /** Spendable proofs by normalized mint URL. */
  proofs: Record<string, WireProof[]>;
  deposits: PendingDeposit[];
  pendingMelts: PendingMelt[];
  pendingNutzaps: PendingNutzap[];
  outbox: UndeliveredNutzap[];
  /** Requests to a mint whose result has not been stored yet. */
  pendingOps: PendingOperation[];
  /** IDs of the 7375 events that currently hold each mint's proofs. */
  tokenEvents: Record<string, string[]>;
  /** 7375 event IDs already decrypted and merged, so each is decrypted once. */
  seenTokenEvents: string[];
  /** 9321 event IDs already swapped into the wallet. */
  redeemedNutzaps: string[];
  /** Mints whose proofs changed since the last successful 7375 publish. */
  dirtyMints: string[];
  /** Bounded history of settled nutzap lock operations, shared across tabs via the store. */
  settledLockOps: SettledLockOutcome[];
}

export interface WalletStore {
  read(): Promise<WalletState>;
  /**
   * Apply a change to the stored record and return the result.
   *
   * The read, the change and the write are one atomic step, so a change is
   * never computed from a copy another tab has since replaced.
   */
  update(change: (state: WalletState) => void): Promise<WalletState>;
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
    pendingOps: [],
    tokenEvents: {},
    seenTokenEvents: [],
    redeemedNutzaps: [],
    dirtyMints: [],
    settledLockOps: [],
  };
}

/** Key of the localStorage record the first version of the wallet used. */
export function legacyWalletStorageKey(pubkey: string): string {
  return `divine:cashu-wallet:v1:${pubkey}`;
}

const DB_NAME = 'divine-cashu-wallet';
const DB_VERSION = 1;
const STORE_NAME = 'wallets';

function withDefaults(record: unknown): WalletState {
  // An unreadable record may still hold proofs. Throw rather than hand back an
  // empty state that the next write would save over it.
  if (!record || typeof record !== 'object' || (record as WalletState).version !== 1) {
    throw new Error('Wallet storage is unreadable or was written by a newer version');
  }
  return { ...emptyWalletState(), ...(record as WalletState) };
}

function openWalletDb(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Wallet storage could not be opened'));
    request.onblocked = () => reject(new Error('Wallet storage is blocked by another tab'));
  });
}

/**
 * IndexedDB-backed store, one record per account.
 *
 * IndexedDB rather than localStorage because every tab sees a committed write
 * at once, and a read-modify-write runs as one transaction; localStorage gives
 * neither across tabs. The record is not encrypted: anything that can run
 * script on the origin can read it.
 */
export function createIndexedDbWalletStore(
  pubkey: string,
  factory: IDBFactory = indexedDB,
  legacy: Pick<Storage, 'getItem' | 'removeItem'> | null = typeof localStorage === 'undefined' ? null : localStorage,
): WalletStore {
  let opening: Promise<IDBDatabase> | null = null;
  const db = () => {
    opening ??= openWalletDb(factory).then((database) => {
      // A connection the browser closes, or one another tab needs out of the
      // way to upgrade the database, is reopened on the next use.
      const reopen = () => {
        opening = null;
      };
      database.onclose = reopen;
      database.onversionchange = () => {
        database.close();
        reopen();
      };
      return database;
    }, (error) => {
      opening = null;
      throw error;
    });
    return opening;
  };

  /** The record the first version of the wallet left in localStorage, if any. */
  const readLegacy = (): WalletState | null => {
    const raw = legacy?.getItem(legacyWalletStorageKey(pubkey));
    if (!raw) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('Wallet storage is unreadable');
    }
    const state = withDefaults(parsed);
    const previouslyTracked = new Set(Object.values(state.tokenEvents).flat());
    state.seenTokenEvents = state.seenTokenEvents.filter((id) => !previouslyTracked.has(id));
    state.tokenEvents = {};
    return state;
  };

  async function transact(mode: IDBTransactionMode, change?: (state: WalletState) => void): Promise<WalletState> {
    const database = await db();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, mode, { durability: 'strict' });
      const records = transaction.objectStore(STORE_NAME);
      let state: WalletState;
      let imported = false;

      const get = records.get(pubkey);
      get.onsuccess = () => {
        try {
          if (get.result === undefined) {
            const carried = readLegacy();
            imported = carried !== null;
            state = carried ?? emptyWalletState();
          } else {
            state = withDefaults(get.result);
          }
          if (change) {
            change(state);
            records.put(state, pubkey);
          }
        } catch (error) {
          transaction.abort();
          reject(error);
        }
      };
      transaction.oncomplete = () => {
        // The old record is removed only once its contents are safely stored here.
        if (imported && change) {
          try {
            legacy?.removeItem(legacyWalletStorageKey(pubkey));
          } catch (error) {
            console.warn('[cashu] Could not clear legacy wallet storage after import', error);
          }
        }
        resolve(structuredClone(state));
      };
      transaction.onerror = () => reject(transaction.error ?? new Error('Wallet storage write failed'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Wallet storage write was aborted'));
    });
  }

  return {
    read: () => transact('readonly'),
    update: (change) => transact('readwrite', change),
  };
}

export function createMemoryWalletStore(initial: WalletState = emptyWalletState()): WalletStore {
  let state = structuredClone(initial);
  return {
    read: async () => structuredClone(state),
    update: async (change) => {
      const next = structuredClone(state);
      change(next);
      state = next;
      return structuredClone(state);
    },
  };
}
