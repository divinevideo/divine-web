// ABOUTME: The Divine Cashu wallet: NIP-60 state, Lightning deposits, invoice payment, and NIP-61 nutzaps
// ABOUTME: Orchestrates signer, relay, mint and local store; holds the rules that keep ecash from being lost

import type { NostrEvent, NostrFilter, NostrSigner } from '@nostrify/nostrify';

import { generateWalletPrivkey, walletPubkeyXOnly } from './keys';
import { LightningRequestNotWanted } from './lightningAddress';
import type { LightningAddressApi, LightningQuote, LightningQuoteRef, RegisterOutcome } from './lightningAddress';
import {
  MintRefusedError,
  isAlreadySpentRefusal,
  isMintUnreachable,
  isStillWorkingRefusal,
  type BeforeSend,
  type MintOps,
} from './mint';
import { normalizeMintUrl, tryNormalizeMintUrl, type NormalizeMintUrlOptions } from './mintUrl';
import {
  KIND_NUTZAP,
  KIND_NUTZAP_INFO,
  KIND_TOKEN,
  KIND_WALLET,
  WALLET_UNIT,
  chunkProofs,
  dedupeProofs,
  encodeTokenContent,
  encodeWalletContent,
  parseTokenContent,
  parseWalletContent,
  sumProofs,
  type WalletMeta,
  type WireProof,
} from './nip60';
import {
  buildNutzapInfoTags,
  buildNutzapTags,
  findSharedMint,
  isRedeemableNutzap,
  parseNutzap,
  parseNutzapInfo,
  type NutzapInfo,
  type NutzapTarget,
} from './nip61';
import {
  emptyWalletState,
  type PendingDeposit,
  type PendingNutzap,
  type PendingOperation,
  type SettledLockOutcome,
  type WalletState,
  type WalletStore,
} from './walletStore';

const RELAY_TIMEOUT_MS = 8000;
const AUTOMATIC_CREATION_CANCELLED = Symbol('Automatic wallet creation cancelled');
const KIND_RELAY_LIST = 10002;
const NUTZAP_PAGE_SIZE = 100;
const NUTZAP_MAX_PAGES = 20;
/** Most relays from an account's own list that are checked before creating a wallet unasked. */
const MAX_OWN_RELAYS = 8;
/** How long an unpaid deposit record is kept when the mint gave no expiry. */
const DEPOSIT_RECORD_SECONDS = 24 * 60 * 60;
const DEPOSIT_EXPIRY_GRACE_SECONDS = 60 * 60;
const MAX_REMEMBERED_IDS = 2000;
const MAX_SETTLED_LOCK_OPS = 200;
/** Most quotes the Lightning address server accepts in one report. */
const LIGHTNING_REPORT_BATCH = 200;
/**
 * Pages of the server's quote list handled in one run. It bounds the work:
 * every quote costs a request to its mint. Anyone can ask for invoices, and
 * an expired, unpaid one stays listed until a run reports it, so the list can
 * grow past this while the wallet is away. Each run then clears up to this
 * many pages of it, and a payment behind such a backlog is reached after
 * several runs. Rows this wallet skips and never reports (another key's,
 * another mint's, an unpaid one with no expiry) keep their place; past this
 * many pages of those, a payment waits for a later run in the same session.
 */
const LIGHTNING_PAGES_PER_RUN = 5;
/**
 * How long a request is still treated as one that may arrive late, counted
 * from the first time the mint answered that it had signed nothing for it.
 * Until then its record is kept and it is not retried.
 */
const OPERATION_GRACE_SECONDS = 3 * 60;
/**
 * How long an earlier nutzap whose mint cannot be asked holds up another zap
 * to the same target. Past this the user may zap again some other way; the
 * record is still kept, and the nutzap delivered if the mint ever answers.
 */
const NUTZAP_HOLD_SECONDS = 60 * 60;
/**
 * How long a receive record this browser published may go unserved by the
 * relay before that is read as "withdrawn" and not as "not served yet". The
 * relay serves an accepted event a few minutes late, never this late.
 */
const NUTZAP_INFO_UNSERVED_SECONDS = 10 * 60;
/** Failed attempts at one mint after which the rest of what is waiting on it is left for the next pass. */
const FAILURES_PER_MINT = 2;

/** What asking the mint about a recorded request found. */
type Resolution =
  /** The mint had acted on it; its ecash is now in the wallet and the record is gone. */
  | { status: 'recovered'; amount: number }
  /** The mint signed nothing and will not; the record is gone. */
  | { status: 'unsigned' }
  /** A deposit the mint signed nothing for, its wait over; a new request may be made, and the record stays. */
  | { status: 'stale' }
  /** The mint has signed nothing so far, but the request may still arrive; the record stays. */
  | { status: 'open' }
  /** There is no such record: the request was never sent. */
  | { status: 'absent' };

/**
 * Whether two zaps are for the same thing: the same creator and, for a video,
 * the same video. A video is told by its address where it has one, since an
 * edit gives it a new event ID.
 */
function sameTarget(a: NutzapTarget | undefined, b: NutzapTarget): boolean {
  if (!a || a.pubkey !== b.pubkey) return false;
  if (!a.event || !b.event) return !a.event && !b.event;
  if (a.event.dTag !== undefined && b.event.dTag !== undefined) {
    return a.event.kind === b.event.kind && a.event.dTag === b.event.dTag;
  }
  return a.event.id === b.event.id;
}

/** The target a signed nutzap event was made for, read back from its tags. */
function targetOfNutzap(event: NostrEvent): NutzapTarget | undefined {
  const tag = (name: string) => event.tags.find((candidate) => candidate[0] === name)?.[1];
  const pubkey = tag('p');
  if (!pubkey) return undefined;
  const id = tag('e');
  if (!id) return { pubkey };
  // kind:pubkey:d-tag, and a d-tag may itself contain colons.
  const address = tag('a')?.split(':');
  return {
    pubkey,
    event: {
      id,
      kind: Number(tag('k') ?? address?.[0]),
      ...(address && address.length >= 3 ? { dTag: address.slice(2).join(':') } : {}),
    },
  };
}

/** Sats carried by a signed nutzap event. */
function amountOfNutzap(event: NostrEvent): number {
  return event.tags
    .filter((tag) => tag[0] === 'proof')
    .reduce((sum, tag) => {
      try {
        return sum + Number((JSON.parse(tag[1]) as { amount?: unknown }).amount ?? 0);
      } catch {
        return sum;
      }
    }, 0);
}

function forgetOperation(state: WalletState, id: string): void {
  state.pendingOps = state.pendingOps.filter((pending) => pending.id !== id);
}

/** Forget every request made for a deposit quote, once the quote is settled one way or the other. */
export function forgetDepositOperations(state: WalletState, mint: string, quote: string): void {
  state.pendingOps = state.pendingOps.filter((pending) => !(pending.mint === mint && pending.quote === quote));
}

function forgetMelt(state: WalletState, mint: string, quote: string): void {
  state.pendingMelts = state.pendingMelts.filter((pending) => !(pending.mint === mint && pending.quote.quote === quote));
}

function recordSettledLockOp(state: WalletState, outcome: SettledLockOutcome): void {
  state.settledLockOps = [
    ...state.settledLockOps.filter((entry) => entry.id !== outcome.id),
    outcome,
  ].slice(-MAX_SETTLED_LOCK_OPS);
}

export interface WalletNostrClient {
  /**
   * Stored events from one relay, resolving only after that relay's EOSE.
   * Must throw when the relay closes the read, drops, or does not answer in time.
   */
  readComplete: (filters: NostrFilter[], relayUrl: string, signal: AbortSignal) => Promise<NostrEvent[]>;
  query: (
    filters: NostrFilter[],
    options?: { signal?: AbortSignal; relays?: string[] },
  ) => Promise<NostrEvent[]>;
  event: (event: NostrEvent, options?: { signal?: AbortSignal; relays?: string[] }) => Promise<unknown>;
}

export type SendNutzapInfo = NutzapInfo & {
  createdAt?: number;
  eventId?: string;
  expiresAt?: number;
};

/** NIP-01 replaceable-event order: newer createdAt wins; on ties, lexicographically lower eventId wins. */
function isOlderNutzapInfo(
  candidate: Pick<SendNutzapInfo, 'createdAt' | 'eventId'>,
  baseline: Pick<SendNutzapInfo, 'createdAt' | 'eventId'>,
): boolean {
  if (baseline.createdAt === undefined || baseline.eventId === undefined) return false;
  if (candidate.createdAt === undefined || candidate.eventId === undefined) return true;
  if (candidate.createdAt !== baseline.createdAt) return candidate.createdAt < baseline.createdAt;
  return candidate.eventId > baseline.eventId;
}

export interface SendNutzapOptions {
  /**
   * Re-fetch and verify recipient kind-10019 routing after acquiring the
   * wallet lock and resolving earlier pending sends, before committing
   * `sendLocked`. Returning null or throwing aborts cleanly without locking.
   */
  refreshRouting?: () => Promise<SendNutzapInfo | null>;
}

export interface CashuWalletDeps {
  pubkey: string;
  signer: NostrSigner;
  nostr: WalletNostrClient;
  mint: MintOps;
  store: WalletStore;
  /** Relay that holds the wallet's events. */
  relayUrl: string;
  /** Mints to start a new wallet with. Empty means the user adds one first. */
  defaultMints?: string[];
  /**
   * Create a wallet from `defaultMints` without being asked. Even then, only
   * once the account's relay list has been read and every relay it names, and
   * every relay in `lookupRelays`, has answered that it holds no wallet for
   * this account: any key may have been imported with a wallet already.
   */
  autoCreate?: boolean;
  /** Relays where an account's relay list and wallet from another app are likely to be found. */
  lookupRelays?: string[];
  /**
   * Send, advertise and collect NIP-61 nutzaps. Off until the relay accepts
   * kind 9321: advertising a wallet there before then invites ecash that can
   * never be delivered.
   */
  nutzapsEnabled?: boolean;
  /**
   * True while the account may neither send nor receive: it is a marked
   * minor, suspended, banned or closed, or that could not be checked. Asked at
   * the start of each such action, since the answer changes while a wallet is
   * open. A paused wallet publishes no receive record, collects nothing, takes
   * no deposit and pays nothing; what it holds stays where it is.
   */
  paused?: () => boolean;
  /**
   * True once the app has let go of this wallet and will open another when
   * one is needed: the account signed out, another signed in, or the sign-in
   * mode changed. Nothing tells a released wallet whether the account may
   * receive, so it registers no Lightning address and cannot start saving
   * an automatically created wallet. A write already submitted may finish.
   */
  released?: () => boolean;
  /**
   * Called when a request to register the Lightning address has ended, with
   * an answer or without one: the server may now hold a registration. The wallet
   * never removes one. Whoever removes the registration of an account that may
   * not have one must do it again after this, because a removal sent while the
   * request was on its way can have reached the server first.
   */
  lightningRegistrationSettled?: () => void;
  /**
   * The accounts this one has blocked or muted. Nutzaps from them are not collected
   * unasked; they stay claimable, and the person can collect them by hand.
   * Must throw when the list cannot be established: a list that failed to load
   * is not an empty one, and that pass then collects nothing unasked.
   */
  blockedSenders?: () => Promise<ReadonlySet<string>>;
  /**
   * The browser's Web Locks, which take wallet operations one at a time across
   * tabs. `null` says the browser has none: the wallet is then unavailable,
   * because two tabs could overwrite each other's ecash. Leave unset only
   * where a single wallet instance exists, as in tests.
   */
  locks?: Pick<LockManager, 'request'> | null;
  /**
   * The server that hands out invoices for the account's Lightning address,
   * locked to this wallet's key. Absent means the wallet has no Lightning address.
   */
  lightningAddress?: LightningAddressApi;
  lightningSyncAllowed?: () => boolean;
  mintUrlOptions?: NormalizeMintUrlOptions;
  now?: () => number;
}

export type WalletStatus =
  /** Not loaded yet. */
  | 'idle'
  | 'loading'
  | 'ready'
  /** No wallet exists and there is no mint to create one with. */
  | 'needs-mint'
  /** The signer cannot encrypt to itself, so the wallet cannot be read or written. */
  | 'unavailable'
  /** The wallet could not be read. Never treated as "no wallet". */
  | 'error';

export interface WalletSnapshot {
  status: WalletStatus;
  mints: string[];
  /** Spendable sats per mint. */
  balances: Record<string, number>;
  total: number;
  /** Sats handed to a mint for a payment whose outcome is still unknown. */
  pendingTotal: number;
  deposits: PendingDeposit[];
  /** Nutzaps whose ecash is locked to the recipient but not yet delivered to a relay. */
  undeliveredNutzaps: number;
  /**
   * Nutzaps from accounts this one has blocked or muted that the last collection left
   * alone, as a count and their sats. Collected only when the person asks.
   */
  heldNutzaps: { count: number; total: number };
}

export type PayStatus = 'paid' | 'failed' | 'unknown';

/**
 * Outcome of a payment. `unknown` means money may have moved: the caller must
 * not try another way of paying the same invoice.
 */
export interface PayResult {
  status: PayStatus;
  reason?:
    | 'not-ready'
    /** The account may not send or receive right now. */
    | 'paused'
    | 'insufficient-balance'
    | 'mint-rejected'
    | 'no-shared-mint'
    | 'routing-unavailable'
    | 'routing-expired'
    | 'storage-error'
    | 'amount-mismatch'
    | 'mint-without-dleq'
    | 'payment-pending'
    | 'delivery-pending';
  message?: string;
  /** Sats that left the wallet, fees included, when paid. */
  spent?: number;
  /**
   * Sats the recipient was sent, when an earlier nutzap to the same target was
   * delivered in place of the one asked for. It can differ from what was asked.
   */
  delivered?: number;
}

function isPermanentRelayRejection(error: unknown): boolean {
  const causes = error instanceof Error && 'errors' in error && Array.isArray(error.errors) ? error.errors : [error];
  return causes.length > 0 && causes.every((cause) => (
    cause instanceof Error && /^(invalid|blocked|restricted)\b|not allowed/i.test(cause.message)
  ));
}

/** The event a relay would keep for a replaceable kind: newest, then lowest ID. */
function newerOf(a: NostrEvent | undefined, b: NostrEvent | undefined): NostrEvent | undefined {
  if (!a || !b) return a ?? b;
  if (a.created_at !== b.created_at) return a.created_at > b.created_at ? a : b;
  return a.id <= b.id ? a : b;
}

function newestOf(events: NostrEvent[]): NostrEvent | undefined {
  return events.reduce<NostrEvent | undefined>(newerOf, undefined);
}

function remember(ids: string[], added: string[]): string[] {
  return Array.from(new Set([...ids, ...added])).slice(-MAX_REMEMBERED_IDS);
}

export class CashuWallet {
  private status: WalletStatus = 'idle';
  private privkey: string | null = null;
  /** Keys of wallets of ours that were replaced; nutzaps and quotes locked to them can still be collected. */
  private retiredPrivkeys: string[] = [];
  /** Mints carried by replaced wallet events, keyed by privkey, kept collectable across zero-balance reloads. */
  private retiredMintsByKey = new Map<string, string[]>();
  /** Mints persisted in the active kind 17375 wallet event (excludes ephemeral local-only balance mints). */
  private durableMints: string[] = [];
  /** Last kind 17375 event ID and retired count hydrated into this instance's cached keys. */
  private hydratedWalletEventId: string | null = null;
  private hydratedRetiredCount = 0;
  /** Highest observed quote progress per (mint, quote) to ignore stale UNPAID/older snapshots. */
  private readonly seenQuoteProgress = new Map<string, { updatedAt?: number; paidOrIssued: boolean }>();
  /** Whether the current wallet event was observed on a relay rather than existing only in local storage. */
  private walletConfirmedOnRelay = false;
  /** Whether the last look for a wallet elsewhere got an answer from every relay it had to ask. */
  private confirmedNoWalletElsewhere = false;
  private syncBlocked = false;
  /** What the last collection left alone because its sender is blocked or muted. Not stored: re-evaluated per pass. */
  private heldNutzapsById = new Map<string, number>();
  private heldNutzaps = { count: 0, total: 0 };
  private queue: Promise<unknown> = Promise.resolve();
  private loading: Promise<void> | null = null;
  private lightningSync: Promise<number> | null = null;
  /** Where the next run resumes in the server's quote list; null starts from the oldest. */
  private lightningCursor: string | null = null;
  private snapshot: WalletSnapshot;
  /** The stored state as last read or written; what snapshots are built from between reads. */
  private lastState: WalletState = emptyWalletState();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly deps: CashuWalletDeps) {
    this.snapshot = this.buildSnapshot(this.lastState);
  }

  // --- observation -------------------------------------------------------

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): WalletSnapshot => this.snapshot;

  /** Whether the account is barred from sending and receiving right now. */
  private get paused(): boolean {
    return this.deps.paused?.() ?? false;
  }

  private now(): number {
    return Math.floor((this.deps.now?.() ?? Date.now()) / 1000);
  }

  private async readState(): Promise<WalletState> {
    const state = await this.deps.store.read();
    this.lastState = state;
    return state;
  }

  private buildSnapshot(state: WalletState): WalletSnapshot {
    const balances: Record<string, number> = {};
    for (const mint of state.mints) {
      balances[mint] = sumProofs(state.proofs[mint] ?? []);
    }
    return {
      status: this.status,
      mints: state.mints,
      balances,
      total: Object.values(balances).reduce((sum, value) => sum + value, 0),
      pendingTotal: state.pendingMelts.reduce((sum, melt) => sum + sumProofs(melt.proofs), 0),
      deposits: state.deposits.filter((deposit) => !deposit.hidden),
      // Counts nutzaps whose locking request has not been settled yet, too.
      undeliveredNutzaps: state.outbox.length + state.pendingNutzaps.length +
        state.pendingOps.filter((pending) => pending.kind === 'lock').length,
      heldNutzaps: this.heldNutzaps,
    };
  }

  private refreshHeldSummary(): boolean {
    let total = 0;
    for (const amount of this.heldNutzapsById.values()) total += amount;
    const nextHeld = { count: this.heldNutzapsById.size, total };
    if (nextHeld.count === this.heldNutzaps.count && nextHeld.total === this.heldNutzaps.total) {
      return false;
    }
    this.heldNutzaps = nextHeld;
    return true;
  }

  private pruneRedeemedHeld(redeemedNutzaps: readonly string[]): void {
    if (this.heldNutzapsById.size === 0 || redeemedNutzaps.length === 0) return;
    const redeemed = new Set(redeemedNutzaps);
    let removed = false;
    for (const id of Array.from(this.heldNutzapsById.keys())) {
      if (redeemed.has(id)) {
        this.heldNutzapsById.delete(id);
        removed = true;
      }
    }
    if (removed) this.refreshHeldSummary();
  }

  /** Publish a snapshot, from the given state or the last one read. */
  private emit(state: WalletState = this.lastState): void {
    this.lastState = state;
    this.pruneRedeemedHeld(state.redeemedNutzaps);
    this.snapshot = this.buildSnapshot(state);
    for (const listener of this.listeners) listener();
  }

  private setStatus(status: WalletStatus): void {
    this.status = status;
    this.emit();
  }

  /** Change the stored state in one atomic step, then notify. */
  private async update(change: (state: WalletState) => void): Promise<WalletState> {
    const state = await this.deps.store.update(change);
    this.emit(state);
    return state;
  }

  /** One wallet mutation at a time, in this tab and across tabs. */
  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const locks = this.deps.locks;
    const run = () => (
      locks ? locks.request(`divine-cashu-wallet:${this.deps.pubkey}`, task) as Promise<T> : task()
    );
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  // --- relay helpers -----------------------------------------------------

  private async readOwn(kinds: number[], limit: number): Promise<NostrEvent[]> {
    const events = await this.deps.nostr.readComplete(
      [{ kinds, authors: [this.deps.pubkey], limit }],
      this.deps.relayUrl,
      AbortSignal.timeout(RELAY_TIMEOUT_MS),
    );
    return events.filter((event) => event.pubkey === this.deps.pubkey && kinds.includes(event.kind));
  }

  private async publish(
    template: { kind: number; content: string; tags: string[][]; created_at?: number },
    relays: string[] = [this.deps.relayUrl],
  ): Promise<NostrEvent> {
    const event = await this.deps.signer.signEvent({
      kind: template.kind,
      content: template.content,
      tags: template.tags,
      created_at: template.created_at ?? this.now(),
    });
    await this.deps.nostr.event(event, { signal: AbortSignal.timeout(RELAY_TIMEOUT_MS), relays });
    return event;
  }

  private encryptToSelf(plaintext: string): Promise<string> {
    return this.deps.signer.nip44!.encrypt(this.deps.pubkey, plaintext);
  }

  private decryptFromSelf(ciphertext: string): Promise<string> {
    return this.deps.signer.nip44!.decrypt(this.deps.pubkey, ciphertext);
  }

  // --- loading and initialization ----------------------------------------

  /** Load the wallet, creating it only when the relay positively reports there is none. */
  load(): Promise<void> {
    if (this.status === 'ready') return Promise.resolve();
    this.loading ??= this.exclusive(() => this.loadInner()).finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private async loadInner(): Promise<void> {
    // Without NIP-44 the wallet cannot be read; without Web Locks two tabs could overwrite each other.
    if (!this.deps.signer.nip44 || this.deps.locks === null) {
      this.setStatus('unavailable');
      return;
    }
    this.status = 'loading';
    try {
      this.emit(await this.readState());
    } catch (error) {
      // Storage that cannot be read may still hold a balance. Do nothing that could write over it.
      console.warn('[cashu] Wallet storage could not be read', error);
      this.setStatus('error');
      return;
    }

    let meta: WalletMeta | null;
    try {
      meta = await this.resolveWallet();
    } catch (error) {
      // A failed read or an undecryptable wallet is not "no wallet". Creating
      // one here would replace a key that nutzaps may already be locked to.
      console.warn('[cashu] Wallet could not be read; leaving it untouched', error);
      this.setStatus('error');
      return;
    }

    if (!meta) {
      const mints = (await this.startingMints());
      if (mints.length === 0) {
        this.setStatus('needs-mint');
        return;
      }
      try {
        meta = await this.createWallet(mints, true);
      } catch (error) {
        if (error === AUTOMATIC_CREATION_CANCELLED) {
          this.setStatus('idle');
          return;
        }
        console.warn('[cashu] Wallet could not be created', error);
        this.setStatus('error');
        return;
      }
    }

    await this.finishLoad(meta);
  }

  private async finishLoad(meta: WalletMeta): Promise<void> {
    this.privkey = meta.privkey;
    this.durableMints = [...meta.mints];
    const mints = meta.mints;
    await this.update((state) => {
      // Keep any local-only mint that still holds proofs.
      const withFunds = state.mints.filter((mint) => (state.proofs[mint]?.length ?? 0) > 0);
      state.mints = Array.from(new Set([...mints, ...withFunds]));
    });
    this.setStatus('ready');

    // Housekeeping is best-effort: a failure here must not hide a loaded wallet.
    await this.settle(() => this.ensureNutzapInfo());
    await this.settle(() => this.recoverOperations());
    await this.settle(() => this.settleQuoteRecords());
    await this.settle(() => this.resolvePendingMelts());
    await this.settle(() => this.collectDeposits());
    await this.settle(() => this.mergeRemoteTokens());
    await this.settle(() => this.pruneSpent());
    await this.settle(() => this.flushOutbox());
    await this.settle(() => this.syncTokens());
  }

  private async settle(task: () => Promise<unknown>): Promise<void> {
    try {
      await task();
    } catch (error) {
      console.warn('[cashu] Wallet housekeeping step failed', error);
    }
  }

  private async startingMints(): Promise<string[]> {
    // Mints the user added themselves are a request for a wallet. Configured
    // defaults are used unasked only when no wallet can exist anywhere else.
    const local = (await this.readState()).mints;
    const unasked = this.deps.autoCreate && this.confirmedNoWalletElsewhere ? this.deps.defaultMints ?? [] : [];
    const candidates = local.length > 0 ? local : unasked;
    const mints: string[] = [];
    for (const candidate of candidates) {
      try {
        const mint = normalizeMintUrl(candidate, this.deps.mintUrlOptions);
        if (!mints.includes(mint)) mints.push(mint);
      } catch {
        // Skip a misconfigured default rather than block the wallet.
      }
    }
    return mints;
  }

  private async decryptWalletEvent(event: NostrEvent): Promise<WalletMeta> {
    const meta = parseWalletContent(await this.decryptFromSelf(event.content), this.deps.mintUrlOptions);
    if (!meta) throw new Error('Wallet event is unreadable');
    return meta;
  }

  /**
   * The account's current wallet, or null when there is none anywhere. Throws when unsure.
   *
   * The relay can take minutes to serve an event it has accepted, so "the
   * relay has none" is not proof on its own: a wallet this browser already
   * created counts too. Between our copy and the relay's, the one the relay
   * would keep wins.
   */
  private async resolveWallet(): Promise<WalletMeta | null> {
    const remote = newestOf(await this.readOwn([KIND_WALLET], 5));
    const local = (await this.readState()).walletEvent;
    let current = newerOf(remote, local);
    let fromElsewhere = false;
    if (!current) {
      // Nothing here. The account may still have a wallet from another app on
      // its other relays; look before concluding there is none.
      const elsewhere = await this.findWalletElsewhere();
      this.confirmedNoWalletElsewhere = elsewhere.confirmedNone;
      current = elsewhere.event;
      fromElsewhere = current !== undefined;
      if (!current) {
        this.walletConfirmedOnRelay = false;
        return null;
      }
    }

    const meta = await this.decryptWalletEvent(current);
    this.durableMints = [...meta.mints];
    this.walletConfirmedOnRelay = remote?.id === current.id || (!local && fromElsewhere);

    if (local && current.id !== local.id) {
      // Another device wrote a newer wallet. Keep the replaced event if it held
      // a different key OR a mint dropped by the newer wallet so quotes and
      // nutzaps already locked to that key-and-mint pair stay collectable.
      const replaced = await this.decryptWalletEvent(local);
      const droppedMint = replaced.mints.some((mint) => !meta.mints.includes(mint));
      await this.update((state) => {
        if ((replaced.privkey !== meta.privkey || droppedMint) && !state.retiredWalletEvents.some((event) => event.id === local.id)) {
          state.retiredWalletEvents.push(local);
        }
        state.walletEvent = current;
      });
    } else if (!local) {
      await this.update((state) => {
        state.walletEvent = current;
      });
    }
    if (remote?.id !== current.id) {
      // The relay does not serve this event yet, never got it, or it came from
      // another relay. Sending the same signed event is harmless and needs
      // nothing from the signer.
      void this.deps.nostr
        .event(current, { signal: AbortSignal.timeout(RELAY_TIMEOUT_MS), relays: [this.deps.relayUrl] })
        .catch((error) => console.warn('[cashu] Wallet event not confirmed by the relay yet', error));
    }

    const finalState = await this.readState();
    const retiredMintsByKey = new Map<string, Set<string>>();
    const retiredPrivkeys = new Set<string>();
    for (const event of finalState.retiredWalletEvents) {
      try {
        const old = await this.decryptWalletEvent(event);
        const mints = retiredMintsByKey.get(old.privkey) ?? new Set<string>();
        for (const mint of old.mints) mints.add(mint);
        retiredMintsByKey.set(old.privkey, mints);
        if (old.privkey !== meta.privkey) retiredPrivkeys.add(old.privkey);
      } catch {
        // An unreadable retired wallet only means its nutzaps cannot be collected here.
      }
    }
    this.privkey = meta.privkey;
    this.retiredPrivkeys = Array.from(retiredPrivkeys);
    this.retiredMintsByKey = new Map(
      Array.from(retiredMintsByKey.entries()).map(([key, mints]) => [key, Array.from(mints)]),
    );
    this.hydratedWalletEventId = current.id;
    this.hydratedRetiredCount = finalState.retiredWalletEvents.length;
    return meta;
  }

  /**
   * Look for this account's wallet on relays other than ours.
   *
   * Asks the lookup relays for the account's relay list and wallet, then asks
   * each relay that list names. `confirmedNone` is true only when every relay
   * asked gave a complete answer and none held a wallet; a relay that is down,
   * or a list too long to check, leaves it false.
   */
  private async findWalletElsewhere(): Promise<{ event?: NostrEvent; confirmedNone: boolean }> {
    const filters = [{ kinds: [KIND_WALLET, KIND_RELAY_LIST], authors: [this.deps.pubkey], limit: 10 }];
    const found: NostrEvent[] = [];
    const asked = new Set<string>([this.deps.relayUrl]);
    let complete = true;

    const ask = async (relays: string[]) => {
      const fresh = relays.filter((relay) => !asked.has(relay));
      fresh.forEach((relay) => asked.add(relay));
      await Promise.all(fresh.map(async (relay) => {
        try {
          const events = await this.deps.nostr.readComplete(filters, relay, AbortSignal.timeout(RELAY_TIMEOUT_MS));
          found.push(...events.filter((event) => event.pubkey === this.deps.pubkey));
        } catch {
          complete = false;
        }
      }));
    };

    await ask(this.deps.lookupRelays ?? []);
    try {
      found.push(...await this.readOwn([KIND_RELAY_LIST], 2));
    } catch {
      complete = false;
    }

    const relayList = newestOf(found.filter((event) => event.kind === KIND_RELAY_LIST));
    const named = (relayList?.tags ?? []).filter((tag) => tag[0] === 'r');
    const usable = named.filter((tag) => typeof tag[1] === 'string' && /^wss:\/\//i.test(tag[1]));
    // A relay this client will not connect to may still hold a wallet.
    if (usable.length < named.length) complete = false;
    const own = Array.from(new Set(usable.map((tag) => tag[1].replace(/\/+$/, ''))))
      .filter((relay) => !asked.has(relay));
    if (own.length > MAX_OWN_RELAYS) complete = false;
    await ask(own.slice(0, MAX_OWN_RELAYS));

    const event = newestOf(found.filter((candidate) => candidate.kind === KIND_WALLET));
    return { event, confirmedNone: complete && !event };
  }

  /**
   * Sign a wallet event, save it locally, then publish it.
   *
   * Saved before publishing so that whatever happens to the publish, this
   * browser never signs a second, different wallet for the account.
   */
  private async publishWalletEvent(
    meta: WalletMeta,
    { deferRelayFailure = false, automaticCreation = false }: { deferRelayFailure?: boolean; automaticCreation?: boolean } = {},
  ): Promise<void> {
    const checkCreationAllowed = () => {
      if (automaticCreation && this.deps.released?.()) throw AUTOMATIC_CREATION_CANCELLED;
    };
    checkCreationAllowed();
    const previous = (await this.readState()).walletEvent;
    const content = await this.encryptToSelf(encodeWalletContent(meta));
    checkCreationAllowed();
    const event = await this.deps.signer.signEvent({
      kind: KIND_WALLET,
      content,
      tags: [],
      created_at: Math.max(this.now(), (previous?.created_at ?? 0) + 1),
    });
    await this.update((state) => {
      checkCreationAllowed();
      state.walletEvent = event;
      state.mints = Array.from(new Set([...state.mints, ...meta.mints]));
    });
    this.privkey = meta.privkey;
    this.durableMints = [...meta.mints];
    this.hydratedWalletEventId = event.id;
    this.walletConfirmedOnRelay = false;
    try {
      await this.deps.nostr.event(event, { signal: AbortSignal.timeout(RELAY_TIMEOUT_MS), relays: [this.deps.relayUrl] });
    } catch (error) {
      if (!deferRelayFailure) throw error;
      console.warn('[cashu] Wallet event with the new mint not confirmed by the relay yet', error);
    }
  }

  private async createWallet(mints: string[], automaticCreation = false): Promise<WalletMeta> {
    const meta = { privkey: generateWalletPrivkey(), mints };
    await this.publishWalletEvent(meta, { automaticCreation });
    return meta;
  }

  /** Publish 10019 when it is missing or no longer matches the wallet. */
  private async ensureNutzapInfo(): Promise<void> {
    if (!this.privkey || !this.deps.nutzapsEnabled || this.paused) return;
    const state = (await this.readState());
    if (state.mints.length === 0) return;
    const pubkeyXOnly = walletPubkeyXOnly(this.privkey);

    // A record withdrawn while the account could not receive is not put back
    // as it was: nothing dated at or before the withdrawal counts as published,
    // whether this browser kept it or a relay still serves it.
    const withdrawnAt = state.nutzapRetraction?.created_at ?? -Infinity;
    const standing = (event: NostrEvent | undefined) => (event && event.created_at > withdrawnAt ? event : undefined);
    const remote = standing(newestOf(await this.readOwn([KIND_NUTZAP_INFO], 2)));
    const local = standing(state.nutzapInfoEvent);
    const newest = newerOf(remote, local);
    const current = newest ? parseNutzapInfo(newest, this.deps.mintUrlOptions) : null;
    const sameKey = current?.lockPubkey.slice(2) === pubkeyXOnly;
    const mints = new Map((sameKey ? current.mints : []).map((mint) => [mint.normalized, mint]));
    const relays = new Set(sameKey ? current.relays : []);
    let changed = !sameKey;

    for (const mint of state.mints) {
      const able = await this.deps.mint.canReceive(mint).catch(() => null);
      if (able === false && mints.delete(mint)) changed = true;
      if (!able) continue;

      const existing = mints.get(mint);
      if (!existing || (existing.units.length > 0 && !existing.units.includes(WALLET_UNIT))) {
        const units = [...(existing?.units ?? []), WALLET_UNIT];
        mints.set(mint, { url: existing?.url ?? mint, normalized: mint, units });
        changed = true;
      }
      if (!relays.has(this.deps.relayUrl)) {
        relays.add(this.deps.relayUrl);
        changed = true;
      }
    }
    if (mints.size === 0 && !sameKey) return;

    // The relay serves no record and ours is not new: it was withdrawn somewhere
    // this browser has no note of (another device, or the mobile app). Sending
    // the same event again would be ignored, so a fresh one is signed below.
    // Done once: if the fresh one goes unserved as well, the relay is not serving
    // this account's record at all, and signing more of them would help nobody.
    const withdrawnElsewhere = !remote && !!local &&
      this.now() - local.created_at > NUTZAP_INFO_UNSERVED_SECONDS &&
      state.nutzapInfoReissued !== local.id;

    if (!changed && newest && !withdrawnElsewhere) {
      if (newest.id !== remote?.id) {
        // Ours is right but the relay does not serve it yet: send the same event again, unsigned work.
        await this.deps.nostr.event(newest, { signal: AbortSignal.timeout(RELAY_TIMEOUT_MS), relays: [this.deps.relayUrl] });
      } else if (local?.id !== newest.id || state.nutzapInfoReissued) {
        // The relay serves the current record, so whatever was reissued has been taken.
        await this.update((next) => {
          next.nutzapInfoEvent = newest;
          delete next.nutzapInfoReissued;
        });
      }
      return;
    }

    const event = await this.deps.signer.signEvent({
      kind: KIND_NUTZAP_INFO,
      content: '',
      tags: buildNutzapInfoTags({ relays: Array.from(relays), mints: Array.from(mints.values()), pubkeyXOnly }),
      // Later than the withdrawal too, or a relay that deletes by address would refuse it.
      created_at: Math.max(this.now(), (newest?.created_at ?? 0) + 1, withdrawnAt + 1),
    });
    if (this.paused) return;
    await this.update((next) => {
      next.nutzapInfoEvent = event;
      if (withdrawnElsewhere) next.nutzapInfoReissued = event.id;
      else delete next.nutzapInfoReissued;
    });
    await this.deps.nostr.event(event, { signal: AbortSignal.timeout(RELAY_TIMEOUT_MS), relays: [this.deps.relayUrl] });
    // The relay holds the new record, so the withdrawal has done its work.
    await this.update((next) => {
      if (next.nutzapRetraction && next.nutzapRetraction.created_at < event.created_at) delete next.nutzapRetraction;
    });
  }

  /**
   * Called when the account may send and receive again after a pause, for a
   * wallet that stayed loaded through it: puts the receive record back.
   * Nothing else needs doing; the other paths ask `paused` each time they run.
   */
  resume(): Promise<void> {
    return this.exclusive(async () => {
      if (this.status !== 'ready') return;
      await this.settle(() => this.ensureNutzapInfo());
    });
  }

  /** Add a mint to the wallet, creating the wallet with it if there is none yet. */
  addMint(input: string): Promise<void> {
    return this.exclusive(async () => {
      if (this.paused) throw new Error('Wallet is paused');
      const mint = normalizeMintUrl(input, this.deps.mintUrlOptions);
      // Fails for an unreachable mint, one without a supported sat keyset, or one that cannot restore ecash.
      await this.deps.mint.describe(mint);

      const needsMint = this.status === 'needs-mint';
      if (!needsMint && this.status !== 'ready') throw new Error('Wallet is not ready');

      const current = await this.resolveWallet();
      if (!current) {
        if (!needsMint) throw new Error('Wallet is not ready');
        await this.finishLoad(await this.createWallet([mint]));
        return;
      }

      const meta = { privkey: current.privkey, mints: Array.from(new Set([...current.mints, mint])) };
      if (!current.mints.includes(mint)) await this.publishWalletEvent(meta, { deferRelayFailure: true });
      if (needsMint) {
        await this.finishLoad(meta);
      } else {
        this.privkey = meta.privkey;
        await this.settle(() => this.ensureNutzapInfo());
      }
    });
  }

  // --- proofs ------------------------------------------------------------

  /**
   * Add proofs to the wallet. `also` runs in the same write, so the record that
   * led to these proofs is cleared together with their arrival or not at all.
   */
  private async addProofs(mint: string, proofs: WireProof[], also?: (state: WalletState) => void): Promise<void> {
    if (proofs.length === 0 && !also) return;
    await this.update((state) => {
      if (proofs.length > 0) {
        if (!state.mints.includes(mint)) state.mints.push(mint);
        state.proofs[mint] = dedupeProofs([...(state.proofs[mint] ?? []), ...proofs]);
        if (!state.dirtyMints.includes(mint)) state.dirtyMints.push(mint);
      }
      also?.(state);
    });
  }

  private async setProofs(mint: string, proofs: WireProof[], extra?: (state: WalletState) => void): Promise<void> {
    await this.update((state) => {
      state.proofs[mint] = dedupeProofs(proofs);
      if (!state.dirtyMints.includes(mint)) state.dirtyMints.push(mint);
      extra?.(state);
    });
  }

  // --- requests that create ecash ----------------------------------------
  //
  // A deposit, a swap or a nutzap collection asks the mint to sign new ecash.
  // If the answer is lost, the mint has still spent the inputs and signed the
  // outputs, and only the outputs' secrets can turn those signatures into
  // ecash. So the outputs are stored before the request is sent, the record is
  // removed in the write that stores the result, and a record left behind is
  // settled by asking the mint which of its outputs it signed (NUT-09).

  /** A callback that records a request before it is sent. */
  private recordOperation(operation: Omit<PendingOperation, 'outputs' | 'spends' | 'createdAt'>): BeforeSend {
    return async (outputs, spends) => {
      await this.update((state) => {
        state.pendingOps.push({ ...operation, outputs, spends, createdAt: this.now() });
      });
    };
  }

  /**
   * Ask the mint what became of a recorded request and store the answer.
   *
   * `refused` says the mint answered the request with a refusal, so signing
   * nothing is its final word. Throws when the mint could not be asked, leaving
   * the record in place: no answer is not "nothing was issued".
   */
  private async resolveOperation(id: string, refused = false): Promise<Resolution> {
    const operation = (await this.readState()).pendingOps.find((pending) => pending.id === id);
    if (!operation) return { status: 'absent' };
    const { mint } = operation;

    const restored = await this.deps.mint.restoreOutputs(mint, operation.outputs);
    const issued = [...restored.keep, ...restored.send];
    if (issued.length > 0 && !restored.complete) {
      // A request is carried out in full or not at all. Anything else is not an answer to act on.
      throw new Error('The mint reports only part of a request as signed');
    }
    if (issued.length === 0) {
      if (!refused) {
        // The grace runs from this answer, not from when the request was made:
        // a request can take minutes to fail, or its tab may have been closed.
        const emptySince = operation.emptySince ?? this.now();
        if (operation.emptySince === undefined) {
          await this.update((state) => {
            const stored = state.pendingOps.find((pending) => pending.id === id);
            if (stored) stored.emptySince = emptySince;
          });
        }
        if (this.now() - emptySince <= OPERATION_GRACE_SECONDS) return { status: 'open' };
        if (operation.kind === 'deposit') {
          // A quote is issued once. Until that has happened, a request made
          // for it can still be the one the mint carries out.
          if (!operation.stale) {
            await this.update((state) => {
              const stored = state.pendingOps.find((pending) => pending.id === id);
              if (stored) stored.stale = true;
            });
          }
          return { status: 'stale' };
        }
      }
      await this.update((state) => {
        forgetOperation(state, id);
        if (operation.kind === 'lock') recordSettledLockOp(state, { id, status: 'unsigned' });
      });
      return { status: 'unsigned' };
    }

    // Ecash the mint reports as spent is left out: for a nutzap, that means
    // the recipient already has it.
    const states = await this.deps.mint.checkStates(mint, issued);
    const spent = new Set(issued.filter((_, index) => states[index] === 'SPENT').map((proof) => proof.secret));
    const unspent = (proofs: WireProof[]) => proofs.filter((proof) => !spent.has(proof.secret));
    const locked = operation.kind === 'lock' ? unspent(restored.send) : [];
    const mine = unspent(operation.kind === 'lock' ? restored.keep : issued);
    const inputs = new Set(operation.spends);

    await this.update((state) => {
      forgetOperation(state, id);
      // A mint carries out a request in full or not at all: having signed the
      // outputs, it has spent the inputs.
      const remaining = (state.proofs[mint] ?? []).filter((proof) => !inputs.has(proof.secret));
      if (!state.mints.includes(mint)) state.mints.push(mint);
      state.proofs[mint] = dedupeProofs([...remaining, ...mine]);
      if (!state.dirtyMints.includes(mint)) state.dirtyMints.push(mint);
      if (operation.kind === 'deposit' && operation.quote) {
        // Drop an ordinary deposit record once this request covered its full amount;
        // never wipe sibling pendingOps here because partial issuance can leave
        // another signed request for the same quote.
        const deposit = state.deposits.find((pending) => pending.quote === operation.quote && pending.mint === mint);
        if (deposit && sumProofs(issued) >= deposit.amount) {
          state.deposits = state.deposits.filter((pending) => !(pending.quote === operation.quote && pending.mint === mint));
          forgetDepositOperations(state, mint, operation.quote);
        }
      }
      if (operation.nutzapId) {
        state.redeemedNutzaps = remember(state.redeemedNutzaps, [operation.nutzapId]);
      }
      if (operation.nutzap && locked.length > 0) {
        state.pendingNutzaps.push({ id, mint, proofs: locked, ...operation.nutzap, createdAt: operation.createdAt });
      }
      if (operation.kind === 'lock' && locked.length === 0) {
        // Every locked proof was already spent by the recipient.
        recordSettledLockOp(state, { id, status: 'delivered', delivered: sumProofs(restored.send) });
      }
    });
    return { status: 'recovered', amount: sumProofs(mine) };
  }

  /**
   * Work out what a failed request left behind.
   *
   * `unchanged`: the mint did nothing, so the wallet is as it was. `open`: the
   * mint has done nothing yet but the request may still reach it. `unknown`:
   * the mint could not be asked. In the last two the record is kept.
   */
  private async settleFailedRequest(
    id: string,
    error: unknown,
  ): Promise<{ status: 'recovered'; amount: number } | { status: 'unchanged' | 'open' | 'unknown' }> {
    // A mint that is still working on a request refuses a second copy of it; that is not its final word.
    const refused = error instanceof MintRefusedError && !isStillWorkingRefusal(error);
    try {
      const resolution = await this.resolveOperation(id, refused);
      if (resolution.status === 'recovered' || resolution.status === 'open') return resolution;
      if (resolution.status === 'stale') return { status: 'open' };
      return { status: 'unchanged' };
    } catch (failure) {
      console.warn('[cashu] Could not ask the mint what became of a request', failure);
      return { status: 'unknown' };
    }
  }

  /**
   * Ask the mint about every request on record for a quote, after the quote
   * itself was asked about. Settles each request independently so partial
   * issuance across multiple requests restores all of them without dropping
   * unresolved sibling records.
   *
   * `recovered` is the total ecash rebuilt across all requests, or null when
   * none was. `open` says at least one may still go through. `incomplete` says
   * at least one request could not be checked (or hit the per-mint restore
   * failure budget) so the quote's remaining records must stay.
   */
  private async askRecordedRequests(
    mint: string,
    quote: string,
    issued: boolean,
    restoreFailures?: Map<string, number>,
  ): Promise<{ recovered: number | null; open: boolean; incomplete: boolean; failure?: unknown }> {
    const earlier = (await this.readState()).pendingOps.filter((operation) => (
      operation.kind === 'deposit' && operation.mint === mint && operation.quote === quote &&
      // A request whose wait is over need not be asked about again until the quote is issued.
      (issued || !operation.stale)
    ));
    let recovered: number | null = null;
    let open = false;
    let incomplete = false;
    let failure: unknown;
    for (const operation of earlier) {
      if (restoreFailures && (restoreFailures.get(mint) ?? 0) >= FAILURES_PER_MINT) {
        incomplete = true;
        break;
      }
      let resolution: Resolution;
      try {
        resolution = await this.resolveOperation(operation.id);
      } catch (error) {
        // One request that cannot be answered for must not hide another that holds ecash,
        // and each unreachable restore counts against the per-mint budget.
        if (restoreFailures && isMintUnreachable(error)) {
          restoreFailures.set(mint, (restoreFailures.get(mint) ?? 0) + 1);
        }
        incomplete = true;
        failure ??= error;
        continue;
      }
      if (resolution.status === 'recovered') {
        recovered = (recovered ?? 0) + resolution.amount;
      } else if (resolution.status === 'open') {
        open = true;
      }
    }
    if (recovered === null && failure !== undefined && !restoreFailures) throw failure;
    return { recovered, open, incomplete, ...(failure !== undefined ? { failure } : {}) };
  }

  /**
   * Settle every request whose answer never arrived. One the mint cannot
   * answer for does not hold up the rest, and stays on record however long
   * that lasts: it may be the only way back to ecash the mint did issue.
   *
   * A mint that does not answer twice in a pass is left alone until the next
   * one, so a mint that is down costs two attempts and not one per record. A
   * record that fails some other way does not count against its mint, so it
   * cannot shut out the records behind it. A deposit's request that the mint
   * had signed nothing for is not asked about here: it can only matter once
   * its quote is issued, and whatever collects the deposit asks then.
   */
  private async recoverOperations(): Promise<void> {
    const failures = new Map<string, number>();
    for (const operation of (await this.readState()).pendingOps.filter((pending) => !pending.stale)) {
      if ((failures.get(operation.mint) ?? 0) >= FAILURES_PER_MINT) continue;
      try {
        await this.resolveOperation(operation.id);
      } catch (error) {
        console.warn('[cashu] Could not ask the mint about an earlier request', error);
        if (isMintUnreachable(error)) failures.set(operation.mint, (failures.get(operation.mint) ?? 0) + 1);
      }
    }
  }

  /** Drop proofs the mint reports as spent, for example by another device. */
  private async pruneSpent(): Promise<void> {
    const state = (await this.readState());
    for (const mint of state.mints) {
      const proofs = state.proofs[mint] ?? [];
      if (proofs.length === 0) continue;
      const states = await this.deps.mint.checkStates(mint, proofs);
      const spent = new Set(proofs.filter((_, i) => states[i] === 'SPENT').map((proof) => proof.secret));
      if (spent.size === 0) continue;
      await this.setProofs(mint, ((await this.readState()).proofs[mint] ?? []).filter((proof) => !spent.has(proof.secret)));
    }
  }

  // --- NIP-60 token sync (best-effort) -----------------------------------

  /**
   * Pull token events written by other devices, or other apps, into the local store.
   *
   * An event becomes ours to replace and delete only when every proof in it is
   * accounted for: parsed, and either in the wallet or confirmed spent. An
   * event holding anything this client could not read, or a proof whose state
   * is still open, is left on the relay untouched.
   */
  private async mergeRemoteTokens(): Promise<void> {
    const events = await this.readOwn([KIND_TOKEN], 500);
    const seen = new Set((await this.readState()).seenTokenEvents);
    const fresh = events.filter((event) => !seen.has(event.id));
    if (fresh.length === 0) return;

    const parsed: Array<{ id: string; mint: string; proofs: WireProof[]; del: string[]; skipped: number }> = [];
    for (const event of fresh) {
      try {
        const content = parseTokenContent(await this.decryptFromSelf(event.content), this.deps.mintUrlOptions);
        if (content && content.unit === WALLET_UNIT) {
          parsed.push({
            id: event.id,
            mint: content.mint,
            proofs: content.proofs,
            del: content.del ?? [],
            skipped: content.skipped,
          });
        }
      } catch {
        // Unreadable now; leave it unseen so a later load retries.
      }
    }
    const replaced = new Set(parsed.flatMap((token) => token.del));
    const live = parsed.filter((token) => !replaced.has(token.id));
    const unsettled = new Set<string>();

    for (const mint of new Set(live.map((token) => token.mint))) {
      const tokens = live.filter((token) => token.mint === mint);
      const incoming = dedupeProofs(tokens.flatMap((token) => token.proofs));
      const held = new Set(((await this.readState()).proofs[mint] ?? []).map((proof) => proof.secret));
      const unknown = incoming.filter((proof) => !held.has(proof.secret));
      // A token event can outlive its proofs; only keep what the mint still honours.
      const states = unknown.length ? await this.deps.mint.checkStates(mint, unknown) : [];
      const settled = new Set(held);
      unknown.forEach((proof, i) => {
        if (states[i] === 'UNSPENT' || states[i] === 'SPENT') settled.add(proof.secret);
      });
      const ours = tokens
        .filter((token) => token.skipped === 0 && token.proofs.every((proof) => settled.has(proof.secret)))
        .map((token) => token.id);
      // An event with a proof still in flight at the mint is read again next time.
      tokens
        .filter((token) => !token.proofs.every((proof) => settled.has(proof.secret)))
        .forEach((token) => unsettled.add(token.id));

      await this.addProofs(mint, unknown.filter((_, i) => states[i] === 'UNSPENT'), (state) => {
        state.tokenEvents[mint] = Array.from(new Set([...(state.tokenEvents[mint] ?? []), ...ours]));
      });
    }
    await this.update((state) => {
      state.seenTokenEvents = remember(
        state.seenTokenEvents,
        parsed.map((token) => token.id).filter((id) => !unsettled.has(id)),
      );
    });
  }

  /** Publish the current proofs of every changed mint as 7375 events and retire the old ones. */
  private async syncTokens(): Promise<void> {
    if (this.syncBlocked) return;
    for (const mint of [...(await this.readState()).dirtyMints]) {
      const state = (await this.readState());
      const proofs = state.proofs[mint] ?? [];
      const previous = state.tokenEvents[mint] ?? [];
      const published: string[] = [];
      try {
        const chunks = chunkProofs(proofs);
        for (let i = 0; i < chunks.length; i++) {
          const content = encodeTokenContent({
            mint,
            unit: WALLET_UNIT,
            proofs: chunks[i],
            ...(i === 0 ? { del: previous } : {}),
          });
          const event = await this.publish({ kind: KIND_TOKEN, content: await this.encryptToSelf(content), tags: [] });
          published.push(event.id);
        }
        if (previous.length > 0) {
          await this.publish({
            kind: 5,
            content: '',
            tags: [...previous.map((id) => ['e', id]), ['k', String(KIND_TOKEN)]],
          });
        }
      } catch (error) {
        if (isPermanentRelayRejection(error)) {
          // The relay does not take these kinds yet. Stop asking the signer to
          // encrypt and sign events that cannot be stored; local state stays authoritative.
          this.syncBlocked = true;
        }
        if (published.length > 0) {
          await this.update((next) => {
            next.tokenEvents[mint] = [...(next.tokenEvents[mint] ?? []), ...published];
            next.seenTokenEvents = remember(next.seenTokenEvents, published);
          });
        }
        throw error;
      }
      await this.update((next) => {
        next.tokenEvents[mint] = published;
        next.seenTokenEvents = remember(next.seenTokenEvents, published);
        next.dirtyMints = next.dirtyMints.filter((dirty) => dirty !== mint);
      });
    }
  }

  private syncInBackground(): void {
    void this.exclusive(() => this.settle(() => this.syncTokens()));
  }

  // --- deposits ----------------------------------------------------------

  /** Ask a mint for a Lightning invoice that funds the wallet. */
  startDeposit(amount: number, mint?: string): Promise<PendingDeposit> {
    return this.exclusive(async () => {
      if (this.paused) throw new Error('Wallet is paused');
      const target = mint ?? (await this.readState()).mints[0];
      if (this.status !== 'ready' || !target) throw new Error('Wallet is not ready');
      if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Invalid amount');
      const quote = await this.deps.mint.createDeposit(target, amount);
      const deposit: PendingDeposit = {
        mint: target,
        quote: quote.quote,
        request: quote.request,
        amount,
        createdAt: this.now(),
        ...(quote.expiry ? { expiry: quote.expiry } : {}),
      };
      await this.update((state) => {
        state.deposits.push(deposit);
      });
      return deposit;
    });
  }

  /**
   * Collect a deposit once its invoice is paid. Resolves true when the sats
   * are in the wallet. `mint` tells two mints' deposits apart should they
   * share a quote ID.
   */
  checkDeposit(quote: string, mint?: string): Promise<boolean> {
    return this.exclusive(() => this.collectDeposit(quote, mint));
  }

  private async collectDeposit(quote: string, mint?: string): Promise<boolean> {
    const deposit = (await this.readState()).deposits.find((pending) => (
      pending.quote === quote && (mint === undefined || pending.mint === mint)
    ));
    if (!deposit) return false;
    // Dropping the deposit also drops every request made for it: its quote is settled.
    const drop = (state: WalletState) => {
      state.deposits = state.deposits.filter((pending) => !(pending.quote === quote && pending.mint === deposit.mint));
      forgetDepositOperations(state, deposit.mint, quote);
    };

    // The quote is asked about first and the recorded requests second. In
    // that order a request that lands in between is seen by the second
    // question; the other way round, neither would see it.
    const status = await this.deps.mint.getDeposit(deposit.mint, quote);
    if (this.observeDepositQuote(deposit.mint, quote, status) === 'stale') return false;
    if (status.state === 'ISSUED') {
      // A quote is issued once: settle every recorded request independently and
      // retain unresolved records until all outputs are accounted for.
      const earlier = await this.askRecordedRequests(deposit.mint, quote, true);
      if (earlier.recovered !== null) {
        const fullyRecovered = status.amount > 0 && earlier.recovered >= status.amount;
        if (fullyRecovered || (!earlier.open && !earlier.incomplete)) {
          await this.update(drop);
        }
        this.syncInBackground();
        return true;
      }
      if (earlier.open || earlier.incomplete) return false;
      // Asked after the mint said it had issued, and none of them was signed.
      // There is nothing here to rebuild the ecash from.
      console.warn('[cashu] Deposit was already issued by the mint');
      await this.update(drop);
      return false;
    }
    if (status.state === 'UNPAID') {
      // Unpaid: the invoice can still be paid, so the record stays until the quote runs out,
      // and never drops while any unresolved mint request exists for it.
      const hasRecordedOps = (await this.readState()).pendingOps.some((op) => (
        op.kind === 'deposit' && op.mint === deposit.mint && op.quote === quote
      ));
      const expiresAt = deposit.expiry ?? deposit.createdAt + DEPOSIT_RECORD_SECONDS;
      if (!hasRecordedOps && this.now() > expiresAt + DEPOSIT_EXPIRY_GRACE_SECONDS) {
        await this.update(drop);
      }
      return false;
    }
    if (status.state !== 'PAID') {
      // Inconclusive / pending state: keep both the deposit and any recorded requests.
      return false;
    }

    // Paid and not fully issued. When counters show partial issuance, check all
    // recorded requests (including stale ones) so signed outputs are recovered.
    const earlier = await this.askRecordedRequests(deposit.mint, quote, Boolean(status.hasIssuance));
    if (earlier.recovered !== null && !status.hasIssuance) {
      this.syncInBackground();
      return true;
    }
    if (earlier.open || earlier.incomplete) {
      if (earlier.recovered !== null) {
        this.syncInBackground();
        return true;
      }
      return false;
    }

    const mintAmount = status.amount > 0 ? status.amount : deposit.amount;
    const operationId = crypto.randomUUID();
    let proofs: WireProof[];
    try {
      proofs = await this.deps.mint.mintDeposit(deposit.mint, mintAmount, quote, {
        beforeSend: this.recordOperation({ id: operationId, kind: 'deposit', mint: deposit.mint, quote }),
      });
    } catch (error) {
      const settled = await this.settleFailedRequest(operationId, error);
      if (settled.status !== 'recovered') throw error;
      this.syncInBackground();
      return true;
    }
    await this.addProofs(deposit.mint, proofs, (state) => forgetOperation(state, operationId));
    const after = await this.deps.mint.getDeposit(deposit.mint, quote).catch(() => null);
    if (after?.state === 'ISSUED') {
      const remaining = await this.askRecordedRequests(deposit.mint, quote, true);
      if (!remaining.open && !remaining.incomplete) {
        await this.update(drop);
      }
    } else if (!after && !status.hasIssuance && sumProofs(proofs) >= deposit.amount) {
      await this.update(drop);
    }
    this.syncInBackground();
    return true;
  }

  /** Check every open deposit, shown or dismissed. */
  private async collectDeposits(): Promise<void> {
    for (const deposit of (await this.readState()).deposits) {
      await this.settle(() => this.collectDeposit(deposit.quote, deposit.mint));
    }
  }

  /**
   * Stop showing a deposit. Its record is kept and still checked, because the
   * invoice may already be paid or be paid later.
   */
  dismissDeposit(quote: string, mint?: string): Promise<void> {
    return this.exclusive(async () => {
      await this.update((state) => {
        state.deposits = state.deposits.map((pending) => (
          pending.quote === quote && (mint === undefined || pending.mint === mint) ? { ...pending, hidden: true } : pending
        ));
      });
    });
  }

  // --- paying a Lightning invoice ----------------------------------------

  /**
   * Pay a BOLT11 invoice from the wallet's balance.
   *
   * `maxAmount` is the most the caller agreed to pay, in sats, before fees. An
   * invoice the mint prices above it is refused before anything is committed.
   */
  payInvoice(invoice: string, options: { maxAmount?: number } = {}): Promise<PayResult> {
    return this.exclusive(async () => {
      if (this.paused) return { status: 'failed', reason: 'paused' };
      if (this.status !== 'ready') return { status: 'failed', reason: 'not-ready' };

      const state = (await this.readState());
      const funded = state.mints
        .map((mint) => ({ mint, balance: sumProofs(state.proofs[mint] ?? []) }))
        .filter(({ balance }) => balance > 0)
        .sort((a, b) => b.balance - a.balance);

      // Everything up to the melt request is pre-flight: nothing has been
      // committed to a payment, so the caller may fall back to another rail.
      let lastMessage: string | undefined;
      for (const { mint, balance } of funded) {
        let quote;
        let split;
        try {
          quote = await this.deps.mint.quoteMelt(mint, invoice);
        } catch (error) {
          lastMessage = error instanceof Error ? error.message : undefined;
          continue;
        }
        if (options.maxAmount !== undefined && quote.amount > options.maxAmount) {
          return { status: 'failed', reason: 'amount-mismatch' };
        }
        const need = quote.amount + quote.feeReserve;
        if (balance < need) continue;
        const operationId = crypto.randomUUID();
        try {
          split = await this.deps.mint.split(
            mint,
            (await this.readState()).proofs[mint] ?? [],
            need,
            this.recordOperation({ id: operationId, kind: 'split', mint }),
          );
        } catch (error) {
          // If the swap went through, what it produced is back in the wallet as
          // ordinary ecash. If that cannot be told yet, drop any inputs the mint
          // no longer honours; the record of the swap stays to be settled later.
          const settled = await this.settleFailedRequest(operationId, error);
          if (settled.status === 'recovered') this.syncInBackground();
          else await this.settle(() => this.pruneSpent());
          lastMessage = error instanceof Error ? error.message : undefined;
          continue;
        }

        // Record the proofs as committed before the request leaves the browser.
        const sending = split.send;
        try {
          await this.setProofs(mint, split.keep, (next) => {
            forgetOperation(next, operationId);
            next.pendingMelts.push({ mint, quote, proofs: sending, createdAt: this.now() });
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : undefined;
          return { status: 'failed', reason: 'storage-error', message };
        }

        let result;
        try {
          result = await this.deps.mint.melt(mint, quote, sending);
        } catch (error) {
          // The request may or may not have reached the mint.
          console.warn('[cashu] Melt outcome unknown', error);
          return { status: 'unknown', reason: 'payment-pending' };
        }

        if (result.outcome === 'paid') {
          const change = result.change;
          await this.settle(() => this.addProofs(mint, change, (next) => {
            forgetMelt(next, mint, quote.quote);
          }));
          this.syncInBackground();
          return { status: 'paid', spent: sumProofs(sending) - sumProofs(change) };
        }
        if (result.outcome === 'pending') {
          return { status: 'unknown', reason: 'payment-pending' };
        }

        // The mint refused. It is a failure only once the mint confirms it did not pay.
        const settled = await this.settleUnpaidMelt(mint, quote.quote).catch(() => 'pending' as const);
        if (settled === 'pending') return { status: 'unknown', reason: 'payment-pending' };
        this.syncInBackground();
        return { status: 'failed', reason: 'mint-rejected', message: result.message };
      }

      return { status: 'failed', reason: 'insufficient-balance', message: lastMessage };
    });
  }

  /**
   * Close out a pending melt the mint says it did not pay.
   *
   * `restored`: the proofs are untouched and back in the wallet. `spent`: the
   * mint did not pay, but the proofs were spent some other way, so there is
   * nothing to return. `pending`: not provable yet.
   */
  private async settleUnpaidMelt(mint: string, quoteId: string): Promise<'restored' | 'spent' | 'pending'> {
    const melt = (await this.readState()).pendingMelts.find((pending) => pending.mint === mint && pending.quote.quote === quoteId);
    if (!melt) return 'pending';
    if ((await this.deps.mint.getMeltState(melt.mint, quoteId)) !== 'UNPAID') return 'pending';
    const states = await this.deps.mint.checkStates(melt.mint, melt.proofs);
    const drop = (next: WalletState) => forgetMelt(next, mint, quoteId);
    if (states.some((state) => state === 'PENDING')) return 'pending';
    // The mint did not pay and holds none of these in flight: whatever is
    // unspent comes back, and anything spent some other way is gone.
    const unspent = melt.proofs.filter((_, index) => states[index] === 'UNSPENT');
    await this.addProofs(melt.mint, unspent, drop);
    return unspent.length === melt.proofs.length ? 'restored' : 'spent';
  }

  /**
   * Settle anything left in flight: requests to a mint whose answer never
   * arrived, payments whose outcome was unknown, and nutzaps not yet signed
   * or delivered. Cheap when there is nothing pending.
   */
  refresh(): Promise<void> {
    return this.exclusive(async () => {
      if (this.status !== 'ready') return;
      if ((await this.readState()).pendingOps.length > 0) {
        await this.settle(() => this.recoverOperations());
        await this.settle(() => this.settleQuoteRecords());
        this.syncInBackground();
      }
      // Read again: settling a request can queue a nutzap or close a deposit.
      const state = (await this.readState());
      this.emit(state);
      if (state.pendingMelts.length > 0) await this.settle(() => this.resolvePendingMelts());
      if (state.deposits.length > 0) await this.collectDeposits();
      if (state.pendingNutzaps.length + state.outbox.length > 0) await this.settle(() => this.flushOutbox());
    });
  }

  /** Settle payments left in an unknown state by an earlier session. */
  private async resolvePendingMelts(): Promise<void> {
    for (const melt of (await this.readState()).pendingMelts) {
      const quoteId = melt.quote.quote;
      // One melt the mint cannot answer for must not hold up the rest.
      await this.settle(async () => {
        const quoteState = await this.deps.mint.getMeltState(melt.mint, quoteId);
        if (quoteState === 'PAID') {
          // Paid; any unused fee reserve from this path is not recoverable in this first pass.
          await this.update((next) => {
            forgetMelt(next, melt.mint, quoteId);
          });
        } else if (quoteState === 'UNPAID') {
          await this.settleUnpaidMelt(melt.mint, quoteId);
        }
      });
    }
  }

  // --- nutzaps -----------------------------------------------------------

  /** Whether a nutzap to this recipient can be sent from the current balance. */
  canNutzap(info: NutzapInfo, amount: number): boolean {
    if (!this.deps.nutzapsEnabled || this.status !== 'ready') return false;
    const shared = findSharedMint(info, this.snapshot.mints);
    return shared !== null && (this.snapshot.balances[shared.normalized] ?? 0) > amount;
  }

  /**
   * Deal with an earlier nutzap to this target that was never heard back
   * from, before the same thing is zapped again by any way of paying.
   *
   * Null when nothing is in the way. `unknown`: the earlier one may still go
   * out, so nothing else should be paid. `paid`: it had gone through and has
   * now been delivered, including a locked or signed nutzap cleared while
   * waiting for the wallet lock. `delivered` is what the recipient was sent.
   *
   * This does not depend on the balance or on the wallet being loaded: a
   * nutzap that went through has already taken its ecash out of the wallet.
   */
  async settleEarlierNutzap(target: NutzapTarget): Promise<PayResult | null> {
    // Nearly every zap has nothing in its way, and finding that out is one
    // read of the stored record. It is done without waiting for the wallet's
    // turn, so a zap paid some other way never queues behind a slow mint.
    let observed: WalletState;
    try {
      observed = await this.deps.store.read();
      if (!this.hasEarlierNutzap(observed, target)) return null;
    } catch (error) {
      // Storage that cannot be read has no record to go by.
      console.warn('[cashu] Could not look for an earlier nutzap', error);
      return null;
    }
    return this.exclusive(async () => {
      try {
        const state = await this.readState();
        if (this.hasEarlierNutzap(state, target)) return await this.earlierNutzapTo(target, state);

        const signed = observed.outbox.find((queued) => sameTarget(targetOfNutzap(queued.event), target));
        if (signed) return { status: 'paid', delivered: amountOfNutzap(signed.event) };
        const locked = observed.pendingNutzaps.find((queued) => sameTarget(queued.target, target));
        if (locked) return { status: 'paid', delivered: sumProofs(locked.proofs) };
        const lockOps = observed.pendingOps.filter((pending) => pending.kind === 'lock' && sameTarget(pending.nutzap?.target, target));
        if (lockOps.length > 0) {
          const outcomes = lockOps.map((pending) => state.settledLockOps.find((entry) => entry.id === pending.id));
          const delivered = outcomes.find((outcome): outcome is { id: string; status: 'delivered'; delivered: number } => outcome?.status === 'delivered');
          if (delivered) return { status: 'paid', delivered: delivered.delivered };
          if (outcomes.every((outcome) => outcome?.status === 'unsigned')) return null;
        }
        return { status: 'unknown', reason: 'payment-pending' };
      } catch (error) {
        console.warn('[cashu] Could not settle an earlier nutzap', error);
        return { status: 'unknown', reason: 'payment-pending' };
      }
    });
  }

  /** Whether the record holds a nutzap to this target in any of the three states one can be left in. */
  private hasEarlierNutzap(state: WalletState, target: NutzapTarget): boolean {
    return state.pendingOps.some((pending) => pending.kind === 'lock' && sameTarget(pending.nutzap?.target, target)) ||
      state.pendingNutzaps.some((queued) => sameTarget(queued.target, target)) ||
      state.outbox.some((queued) => sameTarget(targetOfNutzap(queued.event), target));
  }

  private async earlierNutzapTo(target: NutzapTarget, state: WalletState): Promise<PayResult | null> {
    // Signed and waiting for a relay to take it.
    const signed = state.outbox.find((queued) => sameTarget(targetOfNutzap(queued.event), target));
    if (signed) {
      const delivered = amountOfNutzap(signed.event);
      return (await this.deliver(signed.event, signed.relays, signed.operationId))
        ? { status: 'paid', delivered }
        : { status: 'unknown', reason: 'delivery-pending', delivered };
    }

    const announce = async (queued: PendingNutzap): Promise<PayResult> => {
      const delivered = sumProofs(queued.proofs);
      const announced = await this.announce(queued);
      this.syncInBackground();
      return announced ? { status: 'paid', delivered } : { status: 'unknown', reason: 'delivery-pending', delivered };
    };

    // Locked already and only waiting to be signed.
    const waiting = state.pendingNutzaps.find((queued) => sameTarget(queued.target, target));
    if (waiting) return announce(waiting);

    // The locking request itself was never heard back from.
    let open = false;
    for (const operation of state.pendingOps.filter((pending) => pending.kind === 'lock' && sameTarget(pending.nutzap?.target, target))) {
      let resolution: Resolution;
      try {
        resolution = await this.resolveOperation(operation.id);
      } catch {
        // The mint cannot be asked. That holds the zap up for a while, not for ever.
        if (this.now() - operation.createdAt <= NUTZAP_HOLD_SECONDS) open = true;
        continue;
      }
      if (resolution.status === 'open') open = true;
      if (resolution.status === 'recovered') {
        // The earlier attempt did go through. Deliver that one rather than send a second.
        const queued = (await this.readState()).pendingNutzaps.find((candidate) => candidate.id === operation.id);
        // Nothing queued means the recipient has collected it already.
        return queued ? announce(queued) : { status: 'paid' };
      }
    }
    return open ? { status: 'unknown', reason: 'payment-pending' } : null;
  }

  /** Send ecash locked to the recipient's wallet key and announce it with a 9321 event. */
  sendNutzap(
    info: SendNutzapInfo,
    amount: number,
    target: NutzapTarget,
    comment: string,
    options?: SendNutzapOptions,
  ): Promise<PayResult> {
    return this.exclusive(async () => {
      if (this.paused) return { status: 'failed', reason: 'paused' };
      if (!this.deps.nutzapsEnabled || this.status !== 'ready') return { status: 'failed', reason: 'not-ready' };

      const state = await this.readState();

      // First, an earlier nutzap to the same target whose fate is still open:
      // it must not be doubled.
      const earlier = await this.earlierNutzapTo(target, state);
      if (earlier) return earlier;

      // Revalidate recipient kind-10019 routing inside the wallet lock and after
      // any pending-send recovery so expired, rotated, or withdrawn routing is
      // never used for `sendLocked`.
      let activeInfo: SendNutzapInfo = info;
      if (options?.refreshRouting) {
        let refreshed: SendNutzapInfo | null = null;
        try {
          refreshed = await options.refreshRouting();
        } catch {
          return { status: 'failed', reason: 'routing-unavailable' };
        }
        if (!refreshed || isOlderNutzapInfo(refreshed, info)) {
          return { status: 'failed', reason: 'routing-unavailable' };
        }
        activeInfo = refreshed;
      }
      // The account may have been restricted while routing was being fetched.
      if (this.paused) return { status: 'failed', reason: 'paused' };
      if (activeInfo.expiresAt !== undefined && this.now() >= activeInfo.expiresAt) {
        return { status: 'failed', reason: 'routing-expired' };
      }

      const currentState = await this.readState();
      const shared = findSharedMint(activeInfo, currentState.mints);
      if (!shared) return { status: 'failed', reason: 'no-shared-mint' };
      const mint = shared.normalized;

      const held = currentState.proofs[mint] ?? [];
      if (sumProofs(held) <= amount) return { status: 'failed', reason: 'insufficient-balance' };
      // NIP-61 requires a DLEQ on every nutzap proof. Ecash held without one is
      // taken as a sign the mint does not give them, so no funds are locked there.
      if (!held.every((proof) => proof.dleq)) return { status: 'failed', reason: 'mint-without-dleq' };

      const operationId = crypto.randomUUID();
      const nutzap = {
        mintUrl: shared.url,
        target,
        comment,
        relays: Array.from(new Set([...activeInfo.relays, this.deps.relayUrl])),
      };
      const recordLock = this.recordOperation({ id: operationId, kind: 'lock', mint, nutzap });
      class PreCommitAbort extends Error {
        constructor(
          readonly reason: 'paused' | 'routing-expired' | 'storage-error',
          readonly detail?: string,
        ) {
          super(detail ?? reason);
        }
      }
      let split;
      try {
        split = await this.deps.mint.sendLocked(
          mint,
          held,
          amount,
          activeInfo.lockPubkey,
          async (outputs, spends) => {
            const abortReason = (): 'paused' | 'routing-expired' | null => {
              if (this.paused) return 'paused';
              if (activeInfo.expiresAt !== undefined && this.now() >= activeInfo.expiresAt) {
                return 'routing-expired';
              }
              return null;
            };
            // Asked again at the last point before anything is committed.
            const beforeRecord = abortReason();
            if (beforeRecord) throw new PreCommitAbort(beforeRecord);
            try {
              await recordLock(outputs, spends);
            } catch (error) {
              const detail = error instanceof Error ? error.message : undefined;
              throw new PreCommitAbort('storage-error', detail);
            }
            // Recheck immediately after the async journal write so a restriction
            // or routing expiry that landed during storage never dispatches a swap.
            const afterRecord = abortReason();
            if (afterRecord) {
              try {
                await this.update((next) => {
                  forgetOperation(next, operationId);
                  recordSettledLockOp(next, { id: operationId, status: 'unsigned' });
                });
              } catch (error) {
                if (afterRecord === 'paused') {
                  console.warn('[cashu] Wallet housekeeping step failed', error);
                  throw new PreCommitAbort('paused');
                }
                const detail = error instanceof Error ? error.message : undefined;
                throw new PreCommitAbort('storage-error', detail);
              }
              throw new PreCommitAbort(afterRecord);
            }
          },
        );
      } catch (error) {
        if (error instanceof PreCommitAbort) {
          return {
            status: 'failed',
            reason: error.reason,
            ...(error.detail ? { message: error.detail } : {}),
          };
        }
        const message = error instanceof Error ? error.message : undefined;
        const settled = await this.settleFailedRequest(operationId, error);
        if (settled.status === 'unchanged') {
          // A refusal is often about ecash that was already spent elsewhere.
          await this.settle(() => this.pruneSpent());
          return { status: 'failed', reason: 'mint-rejected', message };
        }
        if (settled.status !== 'recovered') {
          // The request may still reach the mint, or already has. Its record
          // stays, and if the ecash does get locked it is delivered. So this
          // is never reported as a failure: the caller would pay a second time
          // another way. Drop any inputs the mint no longer honours meanwhile.
          await this.settle(() => this.pruneSpent());
          return { status: 'unknown', reason: 'payment-pending' };
        }
      }

      // The locked proofs can now only be spent by the recipient. Record them
      // before asking the signer for anything: a signer that times out or
      // refuses must not be able to strand them.
      let pending: PendingNutzap | undefined;
      if (split) {
        const queued: PendingNutzap = { id: operationId, mint, proofs: split.send, ...nutzap, createdAt: this.now() };
        await this.setProofs(mint, split.keep, (next) => {
          forgetOperation(next, operationId);
          next.pendingNutzaps.push(queued);
        });
        pending = queued;
      } else {
        // The answer was lost, and the mint has since said what it signed.
        pending = (await this.readState()).pendingNutzaps.find((queued) => queued.id === operationId);
        if (!pending) return { status: 'unknown', reason: 'payment-pending' };
      }

      const spent = sumProofs(held) - sumProofs((await this.readState()).proofs[mint] ?? []);
      const delivered = await this.announce(pending);
      this.syncInBackground();
      return delivered ? { status: 'paid', spent } : { status: 'unknown', reason: 'delivery-pending', spent };
    });
  }

  /** Sign the 9321 for ecash that is already locked, then deliver it. False leaves it queued. */
  private async announce(pending: PendingNutzap): Promise<boolean> {
    let event: NostrEvent;
    try {
      event = await this.deps.signer.signEvent({
        kind: KIND_NUTZAP,
        content: pending.comment,
        created_at: this.now(),
        tags: buildNutzapTags({
          proofs: pending.proofs.map((proof) => JSON.stringify(proof)),
          mintUrl: pending.mintUrl,
          target: pending.target,
          relayHint: this.deps.relayUrl,
        }),
      });
    } catch (error) {
      console.warn('[cashu] Nutzap not signed yet; it stays queued', error);
      return false;
    }
    await this.update((state) => {
      state.pendingNutzaps = state.pendingNutzaps.filter((queued) => queued.id !== pending.id);
      state.outbox.push({ event, relays: pending.relays, operationId: pending.id });
    });
    return this.deliver(event, pending.relays, pending.id);
  }

  private async deliver(event: NostrEvent, relays: string[], operationId?: string): Promise<boolean> {
    try {
      await this.deps.nostr.event(event, { signal: AbortSignal.timeout(RELAY_TIMEOUT_MS), relays });
    } catch (error) {
      console.warn('[cashu] Nutzap not delivered yet; it stays queued', error);
      return false;
    }
    await this.update((state) => {
      state.outbox = state.outbox.filter((queued) => queued.event.id !== event.id);
      if (operationId) {
        recordSettledLockOp(state, { id: operationId, status: 'delivered', delivered: amountOfNutzap(event) });
      }
    });
    return true;
  }

  private async flushOutbox(): Promise<void> {
    for (const pending of (await this.readState()).pendingNutzaps) {
      await this.announce(pending);
    }
    for (const queued of (await this.readState()).outbox) {
      await this.deliver(queued.event, queued.relays, queued.operationId);
    }
  }

  /** Every nutzap addressed to us that the relay will give, newest first, a page at a time. */
  private async readNutzaps(): Promise<{ events: NostrEvent[]; complete: boolean }> {
    const byId = new Map<string, NostrEvent>();
    let until: number | undefined;
    let pagesWithNothingNew = 0;
    let skippedSaturatedSecond = false;
    let complete = false;
    for (let page = 0; page < NUTZAP_MAX_PAGES; page++) {
      let events: NostrEvent[];
      try {
        events = await this.deps.nostr.readComplete(
          [{ kinds: [KIND_NUTZAP], '#p': [this.deps.pubkey], limit: NUTZAP_PAGE_SIZE, ...(until ? { until } : {}) }],
          this.deps.relayUrl,
          AbortSignal.timeout(RELAY_TIMEOUT_MS),
        );
      } catch (error) {
        console.warn('[cashu] Nutzap read did not complete', error);
        break;
      }
      const added = events.filter((event) => !byId.has(event.id));
      added.forEach((event) => byId.set(event.id, event));
      if (events.length < NUTZAP_PAGE_SIZE) {
        complete = !skippedSaturatedSecond;
        break;
      }
      // `until` is inclusive, so events sharing the oldest second are asked for again, not skipped.
      const oldest = Math.min(...events.map((event) => event.created_at));
      // A page with nothing new means that second alone fills a page. Step past
      // it rather than stop: what else it holds cannot be reached, older events
      // can. Nothing new twice running means the relay is not paging at all.
      pagesWithNothingNew = added.length === 0 ? pagesWithNothingNew + 1 : 0;
      if (pagesWithNothingNew > 1) break;
      if (added.length === 0) {
        skippedSaturatedSecond = true;
        until = oldest - 1;
      } else {
        until = oldest;
      }
    }
    return { events: [...byId.values()], complete };
  }

  /**
   * Swap nutzaps addressed to us into the wallet. Resolves with the sats collected.
   *
   * Nutzaps from accounts this one has blocked or muted are left alone: not collected,
   * not marked, so they stay claimable. `includeBlocked` collects them too,
   * and is for when the person asks to.
   */
  claimNutzaps(options: { includeBlocked?: boolean } = {}): Promise<number> {
    return this.exclusive(async () => {
      if (this.paused || !this.deps.nutzapsEnabled || this.status !== 'ready' || !this.privkey) return 0;
      // The current key, then any key of ours a newer wallet replaced.
      const keys = [this.privkey, ...this.retiredPrivkeys];

      // Whose nutzaps to leave alone. If that cannot be found out, nothing new
      // is collected unasked this pass: collecting would pay in a nutzap the
      // person may have blocked the sender of. The list is read even when the
      // person has asked to collect everything, to know what is still waiting
      // from blocked senders afterwards.
      const collectAll = !!options.includeBlocked;
      let blocked: ReadonlySet<string> | null = new Set();
      if (this.deps.blockedSenders) {
        blocked = await this.deps.blockedSenders().catch((error) => {
          console.warn('[cashu] Block list not read', error);
          return null;
        });
      }
      const { events, complete: readCompleted } = await this.readNutzaps();
      const observedHeld = new Map<string, number>();
      const seenEventIds = new Set<string>();

      let collected = 0;
      // A collection whose answer was lost comes first: asking again would
      // only be told the nutzap is already spent.
      // A mint that does not answer twice is left for the next pass, here and
      // below. Only that counts: a nutzap the library cannot process, or one the
      // mint refuses, says nothing about the mint and must not stall the rest.
      const failures = new Map<string, number>();
      const down = (mint: string) => (failures.get(mint) ?? 0) >= FAILURES_PER_MINT;
      const failed = (mint: string) => failures.set(mint, (failures.get(mint) ?? 0) + 1);
      for (const operation of (await this.readState()).pendingOps.filter((pending) => pending.kind === 'receive')) {
        if (down(operation.mint)) continue;
        try {
          const resolution = await this.resolveOperation(operation.id);
          if (resolution.status === 'recovered') collected += resolution.amount;
        } catch (error) {
          console.warn('[cashu] Could not ask the mint about an earlier collection', error);
          if (isMintUnreachable(error)) failed(operation.mint);
        }
      }

      for (const event of events) {
        seenEventIds.add(event.id);
        const state = (await this.readState());
        if (state.redeemedNutzaps.includes(event.id)) continue;
        const nutzap = parseNutzap(event, this.deps.mintUrlOptions);
        const privkey = nutzap && keys.find((key) => isRedeemableNutzap(nutzap, {
          pubkey: this.deps.pubkey,
          mints: Array.from(new Set([...state.mints, ...(this.retiredMintsByKey.get(key) ?? [])])),
          walletPubkeyXOnly: walletPubkeyXOnly(key),
        }));
        if (!nutzap || !privkey) continue;

        // A nutzap is "held" while it is from a blocked or muted sender and has not been
        // collected: left alone on purpose, or asked for by hand and not through
        // yet. With the list unread, a nutzap asked for by hand that did not come
        // through counts too, so the panel never says nothing is waiting when something is.
        const fromBlocked = blocked === null ? collectAll : blocked.has(event.pubkey.toLowerCase());
        const hold = () => {
          if (!fromBlocked) return;
          observedHeld.set(event.id, sumProofs(nutzap.proofs));
        };

        // Still waiting to hear what an earlier attempt came to.
        if (state.pendingOps.some((pending) => pending.nutzapId === event.id)) {
          hold();
          continue;
        }
        if (!collectAll) {
          if (blocked === null) continue;
          if (fromBlocked) {
            hold();
            continue;
          }
        }
        if (down(nutzap.mint)) {
          hold();
          continue;
        }

        const operationId = crypto.randomUUID();
        try {
          // One that fails this check can never be collected; remember it so it is never counted as waiting again.
          if (!(await this.deps.mint.verifyDleq(nutzap.mint, nutzap.proofs))) {
            await this.update((next) => {
              next.redeemedNutzaps = remember(next.redeemedNutzaps, [event.id]);
            });
            continue;
          }
          const proofs = await this.deps.mint.receive(
            nutzap.mint,
            nutzap.proofs,
            privkey,
            this.recordOperation({ id: operationId, kind: 'receive', mint: nutzap.mint, nutzapId: event.id }),
          );
          await this.addProofs(nutzap.mint, proofs, (next) => {
            forgetOperation(next, operationId);
            next.redeemedNutzaps = remember(next.redeemedNutzaps, [event.id]);
          });
          collected += sumProofs(proofs);
        } catch (error) {
          if (isMintUnreachable(error)) failed(nutzap.mint);
          const settled = await this.settleFailedRequest(operationId, error);
          if (settled.status === 'recovered') {
            collected += settled.amount;
          } else if (settled.status === 'unchanged' && isAlreadySpentRefusal(error)) {
            // Collected on another device, or by an earlier session.
            await this.update((next) => {
              next.redeemedNutzaps = remember(next.redeemedNutzaps, [event.id]);
            });
          } else {
            hold();
          }
        }
      }
      // An unasked pass that could not read the block/mute list says nothing about what is held.
      // Complete scans replace the held map; partial scans preserve unseen entries while
      // incorporating newly observed holds and clearing events that were redeemed, invalid, or unblocked.
      if (blocked !== null || collectAll) {
        if (readCompleted) {
          this.heldNutzapsById = observedHeld;
        } else {
          const redeemed = new Set((await this.readState()).redeemedNutzaps);
          for (const id of Array.from(this.heldNutzapsById.keys())) {
            if (seenEventIds.has(id) || redeemed.has(id)) {
              this.heldNutzapsById.delete(id);
            }
          }
          for (const [id, amount] of observedHeld) {
            this.heldNutzapsById.set(id, amount);
          }
        }
        if (this.refreshHeldSummary()) {
          this.emit();
        }
      }
      if (collected > 0) this.syncInBackground();
      return collected;
    });
  }

  // --- Lightning address -------------------------------------------------

  /**
   * Point the account's Lightning address at this wallet and collect what was
   * paid to it. Resolves with the sats collected.
   *
   * The server hands a payer an invoice from one of the wallet's mints, locked
   * to the wallet key, and remembers the quote. Only this wallet can turn a
   * paid quote into ecash. Each run handles a bounded number of pages of the
   * server's list and the next run resumes after them. When an address was
   * removed during a sync, afterCurrent ensures registration is checked again.
   */
  syncLightningAddress(options: { afterCurrent?: boolean } = {}): Promise<number> {
    if (this.paused || this.deps.lightningSyncAllowed?.() === false) return Promise.resolve(0);
    if (options.afterCurrent && this.lightningSync) {
      return this.lightningSync.catch(() => 0).then(() => this.syncLightningAddress());
    }
    this.lightningSync ??= this.runLightningSync().finally(() => {
      this.lightningSync = null;
    });
    return this.lightningSync;
  }

  /** Track highest observed quote progress so stale UNPAID/older snapshots are ignored. */
  private observeDepositQuote(
    mint: string,
    quote: string,
    status: { state: string; hasIssuance?: boolean; updatedAt?: number },
  ): 'fresh' | 'stale' {
    const key = JSON.stringify([mint, quote]);
    const previous = this.seenQuoteProgress.get(key);
    if (status.updatedAt !== undefined && previous?.updatedAt !== undefined && status.updatedAt < previous.updatedAt) {
      return 'stale';
    }
    if (status.state === 'UNPAID' && previous?.paidOrIssued) {
      return 'stale';
    }
    const paidOrIssued = Boolean(
      previous?.paidOrIssued || status.state === 'PAID' || status.state === 'ISSUED' || status.hasIssuance,
    );
    const updatedAt = status.updatedAt !== undefined
      ? Math.max(previous?.updatedAt ?? status.updatedAt, status.updatedAt)
      : previous?.updatedAt;
    this.seenQuoteProgress.set(key, { paidOrIssued, ...(updatedAt !== undefined ? { updatedAt } : {}) });
    return 'fresh';
  }

  private async runLightningSync(): Promise<number> {
    const api = this.deps.lightningAddress;
    if (!api || this.status !== 'ready' || !this.privkey) return 0;
    // The server takes the account from each request's signature. A signer for
    // any other account would register this wallet's key under that account.
    if ((await this.deps.signer.getPublicKey()) !== this.deps.pubkey) return 0;
    const restoreUnreachable = new Map<string, number>();
    // Requests already on record come first: the server may no longer list their quotes.
    let recovered = 0;
    if ((await this.quotesWithOnlyRecords()).length > 0) {
      await this.settle(async () => {
        recovered = await this.exclusive(() => this.settleQuoteRecords(restoreUnreachable));
      });
    }
    // Quotes already handed out stay collectable whether or not registering works.
    await this.settle(() => this.registerLightningAddress(api));
    return recovered + await this.collectLightningPayments(api, restoreUnreachable);
  }

  /**
   * Settle requests on record for quotes the wallet keeps no deposit for,
   * which are the quotes of its Lightning address. Resolves with the sats
   * recovered. Must run inside the wallet lock.
   *
   * A request the mint signed nothing for is kept until its quote is settled,
   * because it can still be the one the mint carries out. The server stops
   * listing a quote once any holder of the key reports it, so the list cannot
   * be what brings such a request back: its own record does. It needs no
   * server, so it runs with the rest of the wallet's recovery.
   */
  private async settleQuoteRecords(restoreUnreachable = new Map<string, number>()): Promise<number> {
    let recovered = 0;
    const quoteUnreachable = new Map<string, number>();
    for (const { mint, quote } of await this.quotesWithOnlyRecords()) {
      const quoteDown = (quoteUnreachable.get(mint) ?? 0) >= FAILURES_PER_MINT;
      const restoreDown = (restoreUnreachable.get(mint) ?? 0) >= FAILURES_PER_MINT;
      if (quoteDown && restoreDown) continue;
      let quoteIssued = false;
      let quoteHasIssuance = false;
      let quoteAmount: number | undefined;
      let quoteInconclusive = quoteDown;
      if (!quoteDown) {
        try {
          // Until the quote has issued any ecash, none of its stale requests can hold ecash.
          const quoteStatus = await this.deps.mint.getDeposit(mint, quote);
          if (this.observeDepositQuote(mint, quote, quoteStatus) === 'stale') {
            quoteInconclusive = true;
          } else {
            quoteIssued = quoteStatus.state === 'ISSUED';
            quoteHasIssuance = quoteIssued || Boolean(quoteStatus.hasIssuance);
            if (quoteIssued) quoteAmount = quoteStatus.amount;
          }
        } catch (error) {
          if (isMintUnreachable(error)) {
            quoteUnreachable.set(mint, (quoteUnreachable.get(mint) ?? 0) + 1);
          }
          // Even when the quote endpoint fails or purged the quote, NUT-09
          // can still restore saved outputs independently.
          quoteInconclusive = true;
          console.warn('[cashu] Could not check quote status while settling a recorded request', error);
        }
      }
      if (!quoteHasIssuance && !quoteInconclusive) continue;
      if (restoreDown) continue;
      const earlier = await this.askRecordedRequests(mint, quote, true, restoreUnreachable);
      if (earlier.recovered !== null) {
        recovered += earlier.recovered;
      }
      const fullyRecovered = quoteIssued
        && earlier.recovered !== null
        && quoteAmount !== undefined
        && quoteAmount > 0
        && earlier.recovered >= quoteAmount;
      if (quoteIssued && (fullyRecovered || (!earlier.open && !earlier.incomplete))) {
        // Every request on record was checked after the mint said it had issued,
        // or the full quote amount has already been recovered.
        await this.update((next) => forgetDepositOperations(next, mint, quote));
      }
      if (earlier.failure !== undefined) {
        console.warn('[cashu] Could not settle a request recorded for a Lightning address quote', earlier.failure);
      }
    }
    if (recovered > 0) this.syncInBackground();
    return recovered;
  }

  /** Quotes that have a request on record and no deposit of the wallet's own. */
  private async quotesWithOnlyRecords(): Promise<Array<{ mint: string; quote: string }>> {
    const state = await this.readState();
    const quotes = new Map<string, { mint: string; quote: string }>();
    for (const operation of state.pendingOps) {
      const { mint, quote } = operation;
      if (operation.kind !== 'deposit' || !quote) continue;
      if (state.deposits.some((deposit) => deposit.quote === quote && deposit.mint === mint)) continue;
      quotes.set(JSON.stringify([mint, quote]), { mint, quote });
    }
    return [...quotes.values()];
  }

  /** Re-read kind 17375 from the relay and refresh durable wallet metadata under the lock. */
  private reconcileActiveWallet(): Promise<WalletMeta | null> {
    return this.exclusive(async () => {
      const meta = await this.resolveWallet();
      if (!meta) return null;
      this.privkey = meta.privkey;
      this.durableMints = [...meta.mints];
      await this.update((state) => {
        const withFunds = state.mints.filter((mint) => (state.proofs[mint]?.length ?? 0) > 0);
        state.mints = Array.from(new Set([...meta.mints, ...withFunds]));
      });
      return meta;
    });
  }

  /**
   * Hydrate this tab's cached active/retired wallet keys from shared storage when
   * another tab has reconciled a newer kind 17375 event.
   */
  private async refreshCachedKeysFromState(state: WalletState): Promise<void> {
    if (!state.walletEvent) return;
    if (
      state.walletEvent.id === this.hydratedWalletEventId
      && state.retiredWalletEvents.length === this.hydratedRetiredCount
    ) {
      return;
    }
    const meta = await this.decryptWalletEvent(state.walletEvent);
    const retiredMintsByKey = new Map<string, Set<string>>();
    const retiredPrivkeys = new Set<string>();
    for (const event of state.retiredWalletEvents) {
      try {
        const old = await this.decryptWalletEvent(event);
        const mints = retiredMintsByKey.get(old.privkey) ?? new Set<string>();
        for (const mint of old.mints) mints.add(mint);
        retiredMintsByKey.set(old.privkey, mints);
        if (old.privkey !== meta.privkey) retiredPrivkeys.add(old.privkey);
      } catch {
        // Ignore unreadable retired wallet events.
      }
    }
    this.privkey = meta.privkey;
    this.durableMints = [...meta.mints];
    this.retiredPrivkeys = Array.from(retiredPrivkeys);
    this.retiredMintsByKey = new Map(
      Array.from(retiredMintsByKey.entries()).map(([key, mints]) => [key, Array.from(mints)]),
    );
    this.hydratedWalletEventId = state.walletEvent.id;
    this.hydratedRetiredCount = state.retiredWalletEvents.length;
  }

  /**
   * Check kind 17375 against the relay before registration. Takes the wallet
   * lock only when the relay serves a different event that requires updating
   * local wallet state, so registration does not block behind an in-flight melt.
   */
  private async confirmWalletForRegistration(): Promise<{ privkey: string; mints: string[]; confirmedOnRelay: boolean } | null> {
    const remote = newestOf(await this.readOwn([KIND_WALLET], 5));
    const state = await this.readState();
    const local = state.walletEvent;
    if (remote && local && remote.id === local.id) {
      await this.refreshCachedKeysFromState(state);
      const meta = await this.decryptWalletEvent(remote);
      this.walletConfirmedOnRelay = true;
      this.durableMints = [...meta.mints];
      return { privkey: meta.privkey, mints: meta.mints, confirmedOnRelay: true };
    }
    if (!remote && local) {
      await this.refreshCachedKeysFromState(state);
      const meta = await this.decryptWalletEvent(local);
      return { privkey: meta.privkey, mints: meta.mints, confirmedOnRelay: false };
    }
    const meta = await this.reconcileActiveWallet();
    if (!meta) return null;
    return { privkey: meta.privkey, mints: meta.mints, confirmedOnRelay: this.walletConfirmedOnRelay };
  }

  /** Make the server's registration name this wallet's key and one of its durable mints. */
  private async registerLightningAddress(api: LightningAddressApi): Promise<void> {
    // Reconcile kind 17375 before trusting a matching registration or updating it,
    // so a newer wallet event on the relay is never masked by a stale local cache.
    const confirmed = await this.confirmWalletForRegistration();
    if (!confirmed) return;
    let activePrivkey = confirmed.privkey;
    let walletPubkey = walletPubkeyXOnly(activePrivkey);
    let current = await api.getRegistration();
    let currentMint = current ? tryNormalizeMintUrl(current.mintUrl, this.deps.mintUrlOptions) : null;
    const isCurrentKeyRetired = current
      ? this.retiredPrivkeys.some((key) => walletPubkeyXOnly(key) === current!.walletPubkey)
      : false;
    if (!confirmed.confirmedOnRelay && (!current || (current.walletPubkey !== walletPubkey && !isCurrentKeyRetired))) {
      return;
    }

    const mints = [...confirmed.mints];
    const mintInUse = currentMint !== null && mints.includes(currentMint);
    const currentCapability = mintInUse ? await this.deps.mint.canReceive(currentMint!).catch(() => null) : false;
    if (current?.walletPubkey === walletPubkey && mintInUse && currentCapability !== false) return;

    // Keep the registered mint when only the key changed. One that could not
    // be asked keeps it too, as it does when the key is unchanged.
    const candidates = mintInUse ? [currentMint!, ...mints.filter((mint) => mint !== currentMint)] : mints;
    for (const mint of candidates) {
      const canReceive = mint === currentMint ? currentCapability !== false : await this.deps.mint.canReceive(mint).catch(() => false);
      if (!canReceive) continue;

      // Always re-verify both the server registration and relay kind 17375 after
      // mint network I/O so a newer wallet reaching the relay during canReceive
      // is adopted even when the server still has no registration.
      const latest = await api.getRegistration();
      const registrationChanged = latest?.walletPubkey !== current?.walletPubkey || latest?.mintUrl !== current?.mintUrl;
      const fresh = await this.confirmWalletForRegistration();
      if (!fresh) return;
      current = latest;
      currentMint = current ? tryNormalizeMintUrl(current.mintUrl, this.deps.mintUrlOptions) : null;
      activePrivkey = fresh.privkey;
      walletPubkey = walletPubkeyXOnly(activePrivkey);
      const latestIsRetired = current
        ? this.retiredPrivkeys.some((key) => walletPubkeyXOnly(key) === current!.walletPubkey)
        : false;
      if (!fresh.confirmedOnRelay && (!current || (current.walletPubkey !== walletPubkey && !latestIsRetired))) {
        return;
      }
      if (registrationChanged && current && current.walletPubkey === walletPubkey && currentMint && fresh.mints.includes(currentMint)) {
        return;
      }
      if (!fresh.mints.includes(mint)) continue;

      const outcome = await this.registerWhileAllowed(api, mint, walletPubkey);
      // Nothing sent, or an answer that is the same for every mint.
      if (outcome?.status !== 'mint-not-allowed') return;
    }
    // When the registered mint loses capability and no replacement qualifies,
    // leave teardown to a future conditional DELETE (matching mint/key) rather
    // than sending an unconditional DELETE that could erase another device's
    // concurrent migration to a healthy mint.
  }

  /** Whether this wallet may still put a Lightning address registration on the server. */
  private get mayRegister(): boolean {
    return !this.paused && !this.deps.released?.();
  }

  /**
   * Send one registration request, unless the account stops being allowed to
   * receive first. Resolves null when nothing was sent.
   */
  private async registerWhileAllowed(
    api: LightningAddressApi,
    mint: string,
    walletPubkey: string,
  ): Promise<RegisterOutcome | null> {
    // The account may have lost the right to receive while the caller's checks
    // were waiting. Registering now would put back an address that was just
    // removed for that reason. The same is asked again once the request is signed.
    if (!this.mayRegister) return null;
    let sent = true;
    try {
      return await api.register(mint, walletPubkey, {
        pubkey: this.deps.pubkey,
        stillWanted: () => this.mayRegister,
      });
    } catch (error) {
      if (!(error instanceof LightningRequestNotWanted)) throw error;
      sent = false;
      return null;
    } finally {
      // A removal sent while this request was on its way can have reached the
      // server first, leaving this registration behind it. Only the app can
      // remove it: it holds the current signer and knows the account's mark.
      // A failure is reported too, since it may have come after the request left.
      if (sent) this.deps.lightningRegistrationSettled?.();
    }
  }

  private async collectLightningPayments(
    api: LightningAddressApi,
    restoreUnreachable: Map<string, number>,
  ): Promise<number> {
    let collected = 0;
    // Mints whose quote endpoint did not answer in this run, and how often.
    const unreachable = new Map<string, number>();
    for (let page = 0; page < LIGHTNING_PAGES_PER_RUN; page++) {
      const cursor = this.lightningCursor ?? undefined;
      // Cleared until this page is dealt with. If the server refuses the
      // cursor, or reporting the page fails, the next run starts again from
      // the oldest quote and so comes back to it.
      this.lightningCursor = null;
      const { quotes, nextCursor } = await api.listQuotes(cursor);
      collected += await this.collectLightningPage(api, quotes, unreachable, restoreUnreachable);
      this.lightningCursor = nextCursor;
      if (nextCursor === null) break;
    }
    return collected;
  }

  private async collectLightningPage(
    api: LightningAddressApi,
    quotes: LightningQuote[],
    unreachable: Map<string, number>,
    restoreUnreachable: Map<string, number>,
  ): Promise<number> {
    const state = await this.readState();
    await this.refreshCachedKeysFromState(state);
    // The current key, then any key of ours a newer wallet replaced.
    const keys = [this.privkey!, ...this.retiredPrivkeys];
    const { mints } = state;
    const finished: LightningQuoteRef[] = [];
    let collected = 0;
    for (const quote of quotes) {
      // The list is the server's word. A quote is acted on only on a mint this
      // wallet (or the retired wallet key that owns the quote) uses, and for a
      // key it holds.
      const mint = tryNormalizeMintUrl(quote.mintUrl, this.deps.mintUrlOptions);
      if (!mint) continue;
      const privkey = keys.find((key) => walletPubkeyXOnly(key) === quote.walletPubkey);
      if (!privkey) continue;
      const allowedMints = Array.from(new Set([...mints, ...(this.retiredMintsByKey.get(privkey) ?? [])]));
      if (!allowedMints.includes(mint)) continue;
      // A mint that is down is left alone for the rest of the run: each try can take a minute.
      if ((unreachable.get(mint) ?? 0) >= FAILURES_PER_MINT) continue;
      try {
        const settled = await this.collectLightningQuote(mint, quote, privkey, restoreUnreachable);
        if (settled === null) continue;
        collected += settled.sats;
        if (settled.report) {
          finished.push({ mintUrl: quote.mintUrl, quoteId: quote.quoteId });
        }
      } catch (error) {
        // Left listed: the next run asks the mint again.
        if (isMintUnreachable(error)) unreachable.set(mint, (unreachable.get(mint) ?? 0) + 1);
        console.warn('[cashu] Lightning address quote could not be collected', error);
      }
    }

    if (collected > 0) this.syncInBackground();
    // Reported only now that the ecash is saved. If the report fails, a later
    // run lists the quote again, the mint answers that it is already issued,
    // and it is reported then.
    for (let start = 0; start < finished.length; start += LIGHTNING_REPORT_BATCH) {
      await api.reportCollected(finished.slice(start, start + LIGHTNING_REPORT_BATCH));
    }
    return collected;
  }

  /**
   * After minting or recovering ecash for a Lightning address quote, confirm
   * the mint now reports `ISSUED`, settle any remaining recorded requests for
   * that quote, and allow reporting only when zero balance and zero unresolved
   * records remain.
   */
  private async confirmIssuedLightningQuote(
    mint: string,
    quoteId: string,
    sats: number,
    restoreUnreachable: Map<string, number>,
  ): Promise<{ sats: number; report: boolean }> {
    const after = await this.deps.mint.getDeposit(mint, quoteId).catch(() => null);
    if (after) this.observeDepositQuote(mint, quoteId, after);
    if (after?.state !== 'ISSUED') return { sats, report: false };
    const remaining = await this.askRecordedRequests(mint, quoteId, true, restoreUnreachable);
    const total = sats + (remaining.recovered ?? 0);
    const fullyRecovered = after.amount > 0 && total >= after.amount;
    if (fullyRecovered || (!remaining.open && !remaining.incomplete)) {
      await this.update((state) => forgetDepositOperations(state, mint, quoteId));
      return { sats: total, report: true };
    }
    return { sats: total, report: false };
  }

  /**
   * Settle one quote with its mint. Resolves with sats added and whether the
   * quote is fully settled and safe to report back to the server, or null when
   * nothing changed and the quote stays listed.
   */
  private async collectLightningQuote(
    mint: string,
    quote: LightningQuote,
    privkey: string,
    restoreUnreachable: Map<string, number>,
  ): Promise<{ sats: number; report: boolean } | null> {
    const status = await this.deps.mint.getDeposit(mint, quote.quoteId);
    // Sign only for a quote the mint itself says is locked to this key.
    if (status.lockXOnly !== walletPubkeyXOnly(privkey)) return null;
    if (this.observeDepositQuote(mint, quote.quoteId, status) === 'stale') return null;
    if (status.state === 'UNPAID') {
      // Reporting takes the quote off the server's list, so an unpaid one is
      // reported only on the mint's explicit word, well after it could be paid,
      // and never while any recorded mint request exists for it.
      if (quote.expiresAt === null) return null;
      const hasRecordedOps = (await this.readState()).pendingOps.some((op) => (
        op.kind === 'deposit' && op.mint === mint && op.quote === quote.quoteId
      ));
      if (hasRecordedOps) return null;
      const expiresAt = Math.max(quote.expiresAt, status.expiry ?? 0);
      return this.now() > expiresAt + DEPOSIT_EXPIRY_GRACE_SECONDS ? { sats: 0, report: true } : null;
    }
    if (status.state !== 'PAID' && status.state !== 'ISSUED') return null;

    return this.exclusive(async () => {
      const issued = status.state === 'ISSUED';
      const earlier = await this.askRecordedRequests(
        mint,
        quote.quoteId,
        issued || Boolean(status.hasIssuance),
        restoreUnreachable,
      );
      if (earlier.recovered !== null) {
        if (issued) {
          const fullyRecovered = status.amount > 0 && earlier.recovered >= status.amount;
          if (fullyRecovered || (!earlier.open && !earlier.incomplete)) {
            await this.update((state) => forgetDepositOperations(state, mint, quote.quoteId));
            return { sats: earlier.recovered, report: true };
          }
          return { sats: earlier.recovered, report: false };
        }
        return this.confirmIssuedLightningQuote(mint, quote.quoteId, earlier.recovered, restoreUnreachable);
      }
      // One may still go through, or restore could not confirm it, so a new request must wait.
      if (earlier.open || earlier.incomplete) return null;
      // Every request on record was asked about after the mint said it had
      // issued, and none was signed: another holder of the key has the ecash.
      // The quote is settled, and `settleQuoteRecords` clears what is left.
      if (issued) {
        await this.update((state) => forgetDepositOperations(state, mint, quote.quoteId));
        return { sats: 0, report: true };
      }

      const operationId = crypto.randomUUID();
      let proofs: WireProof[];
      try {
        proofs = await this.deps.mint.mintDeposit(mint, status.amount, quote.quoteId, {
          privkey,
          beforeSend: this.recordOperation({ id: operationId, kind: 'deposit', mint, quote: quote.quoteId }),
        });
      } catch (error) {
        const settled = await this.settleFailedRequest(operationId, error);
        if (settled.status !== 'recovered') throw error;
        return this.confirmIssuedLightningQuote(mint, quote.quoteId, settled.amount, restoreUnreachable);
      }
      const minted = sumProofs(proofs);
      await this.addProofs(mint, proofs, (state) => forgetOperation(state, operationId));
      return this.confirmIssuedLightningQuote(mint, quote.quoteId, minted, restoreUnreachable);
    });
  }
}
