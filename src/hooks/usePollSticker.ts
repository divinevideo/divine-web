// ABOUTME: Loads the NIP-88 poll a video's poll, quiz or slider sticker points to, with its votes
// ABOUTME: Funnelcake counts the votes, the relays tell the viewer's own; publishes the viewer's kind:1018 vote

import { useCallback, useMemo, useRef, useState } from 'react';
import { useNostr } from '@nostrify/react';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { API_CONFIG } from '@/config/api';
import { PRIMARY_RELAY } from '@/config/relays';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { debugLog } from '@/lib/debug';
import { fetchPollResults } from '@/lib/funnelcakeClient';
import { isFunnelcakeAvailable } from '@/lib/funnelcakeHealth';
import {
  POLL_EVENT_KIND,
  POLL_VOTE_KIND,
  countedPollResults,
  isShownPoll,
  parsePollEvent,
  pollVoteTags,
  replacedPollPick,
  tallyPollVotes,
  withOwnVote,
  type Poll,
  type PollResults,
  type PollStickerContent,
} from '@/lib/polls';

/** A poll and the votes on it, as they were read. */
export interface PollStickerSnapshot {
  poll: Poll;
  results: PollResults;
  /** When the viewer's latest vote is stamped, so a vote that changes it is stamped later. */
  ownVoteCreatedAt?: number;
}

/** What became of the viewer's latest vote. */
export type PollVoteOutcome = 'sent' | 'failed' | 'ignored';

/** The most votes one read counts, the most the Divine relay answers. */
const MAX_VOTES_READ = 5000;

/** How long a read waits for Funnelcake's count once the relays answered. */
const SERVER_COUNT_WAIT_MS = 3000;

/** How long a read waits for the relays. */
const RELAY_READ_TIMEOUT_MS = 8000;

/**
 * How long a vote cast here counts while the relays do not return it yet: a
 * relay can take minutes to return a vote it took, and a read soon after would
 * otherwise offer the poll again as if unanswered.
 */
const CAST_VOTE_KEPT_SECONDS = 600;

/** The votes cast here that a relay took, by `viewer:poll`. */
const castVotes = new Map<string, NostrEvent>();

function castVoteKey(viewerPubkey: string, pollId: string): string {
  return `${viewerPubkey}:${pollId}`;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/** The vote `viewerPubkey` cast here on `pollId` within the last ten minutes. */
function recentCastVote(pollId: string, viewerPubkey: string | undefined): NostrEvent | undefined {
  if (!viewerPubkey) return undefined;
  const key = castVoteKey(viewerPubkey, pollId);
  const vote = castVotes.get(key);
  if (!vote) return undefined;
  if (nowSeconds() - vote.created_at < CAST_VOTE_KEPT_SECONDS) return vote;
  castVotes.delete(key);
  return undefined;
}

/** Forgets every vote cast here; for tests. */
export function clearCastPollVotes(): void {
  castVotes.clear();
}

type NostrQuery = Pick<ReturnType<typeof useNostr>['nostr'], 'query'>;

interface FetchPollStickerOptions {
  nostr: NostrQuery;
  pollId: string;
  /** The video's author, who published the poll. */
  authorPubkey: string;
  content: PollStickerContent;
  viewerPubkey?: string;
  apiUrl?: string;
  signal: AbortSignal;
}

async function serverTally(apiUrl: string, pollId: string, signal: AbortSignal) {
  try {
    return await fetchPollResults(apiUrl, pollId, signal);
  } catch (error) {
    // The relays' count stands in: capped, and without the server's filters
    // for deleted votes and moderated accounts.
    debugLog('[usePollSticker] Funnelcake poll results failed:', error);
    return null;
  }
}

function withTimeout<T>(promise: Promise<T | null>, ms: number): Promise<T | null> {
  return Promise.race([
    promise,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), ms)),
  ]);
}

/**
 * The poll the sticker points to and the votes on it, or null when no relay
 * has a poll of that id by the video's author asking what the sticker shows.
 */
export async function fetchPollSticker({
  nostr,
  pollId,
  authorPubkey,
  content,
  viewerPubkey,
  apiUrl = API_CONFIG.funnelcake.baseUrl,
  signal,
}: FetchPollStickerOptions): Promise<PollStickerSnapshot | null> {
  const readSignal = AbortSignal.any([signal, AbortSignal.timeout(RELAY_READ_TIMEOUT_MS)]);
  const tally = isFunnelcakeAvailable(apiUrl) ? serverTally(apiUrl, pollId, signal) : Promise.resolve(null);
  const ownVotes: NostrFilter[] = viewerPubkey
    ? [{ kinds: [POLL_VOTE_KIND], '#e': [pollId], authors: [viewerPubkey] }]
    : [];
  const fromRelays = await nostr.query(
    [{ ids: [pollId], kinds: [POLL_EVENT_KIND] }, ...ownVotes],
    { signal: readSignal },
  );
  const castVote = recentCastVote(pollId, viewerPubkey);
  const events = castVote ? [...fromRelays, castVote] : fromRelays;
  const pollEvent = events.find((event) => event.id === pollId && event.pubkey === authorPubkey);
  const poll = pollEvent ? parsePollEvent(pollEvent) : null;
  if (!poll || !isShownPoll(poll, content)) return null;

  const ownVoteCreatedAt = viewerPubkey
    ? events
      .filter((event) => event.kind === POLL_VOTE_KIND && event.pubkey === viewerPubkey)
      .reduce<number | undefined>((latest, event) => Math.max(latest ?? 0, event.created_at), undefined)
    : undefined;

  const counted = await withTimeout(tally, SERVER_COUNT_WAIT_MS);
  if (counted === null) {
    const votes = await nostr.query(
      [{ kinds: [POLL_VOTE_KIND], '#e': [pollId], limit: MAX_VOTES_READ }],
      { signal: readSignal },
    );
    return {
      poll,
      results: tallyPollVotes(poll, [...events, ...votes], viewerPubkey),
      ownVoteCreatedAt,
    };
  }

  // A vote cast here that the relays do not return yet is not in Funnelcake's
  // count either, so it moves the count as it did on the card when it was cast.
  const fromRelaysOwn = tallyPollVotes(poll, fromRelays, viewerPubkey).ownVoteId;
  const replaced = viewerPubkey ? replacedPollPick(poll, fromRelays, viewerPubkey) : undefined;
  const results = countedPollResults(counted, fromRelaysOwn, replaced);
  const ownVoteId = tallyPollVotes(poll, events, viewerPubkey).ownVoteId;
  return {
    poll,
    results: ownVoteId === undefined || ownVoteId === results.ownVoteId
      ? results
      : withOwnVote(results, ownVoteId),
    ownVoteCreatedAt,
  };
}

/** Set once the viewer was told that votes are public, after their first. */
export const POLL_VOTES_PUBLIC_NOTE_KEY = 'divine.pollVotesPublicNoteShown';

/** Whether this is the first vote this browser cast, which it then remembers. */
function takeFirstVoteNote(): boolean {
  try {
    if (localStorage.getItem(POLL_VOTES_PUBLIC_NOTE_KEY)) return false;
    localStorage.setItem(POLL_VOTES_PUBLIC_NOTE_KEY, '1');
    return true;
  } catch {
    // Storage unavailable (private mode): saying it every time beats never.
    return true;
  }
}

interface UsePollStickerOptions {
  pollId: string;
  authorPubkey: string;
  content: PollStickerContent | null;
  enabled?: boolean;
}

/**
 * The poll behind one poll, quiz or slider sticker and the viewer's vote on it.
 * `vote` shows the vote at once and takes it back if no relay takes it.
 */
export function usePollSticker({ pollId, authorPubkey, content, enabled = true }: UsePollStickerOptions) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { mutateAsync: publishEvent } = useNostrPublish();
  const queryClient = useQueryClient();
  const viewerPubkey = user?.pubkey;
  const queryKey = useMemo(
    () => ['poll-sticker', pollId, authorPubkey, viewerPubkey ?? null],
    [pollId, authorPubkey, viewerPubkey],
  );
  const [isSending, setIsSending] = useState(false);
  const sendingRef = useRef(false);

  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => fetchPollSticker({
      nostr,
      pollId,
      authorPubkey,
      content: content!,
      viewerPubkey,
      signal,
    }),
    enabled: enabled && content !== null && pollId.length > 0,
    staleTime: 30_000,
    gcTime: 300_000,
    retry: 1,
  });

  const vote = useCallback(async (optionId: string): Promise<{ outcome: PollVoteOutcome; isFirstVote?: boolean }> => {
    const snapshot = queryClient.getQueryData<PollStickerSnapshot | null>(queryKey);
    if (!snapshot || !viewerPubkey || sendingRef.current) return { outcome: 'ignored' };
    const { poll, results } = snapshot;
    if (results.ownVoteId === optionId || (poll.kind === 'quiz' && results.ownVoteId !== undefined)) {
      return { outcome: 'ignored' };
    }
    if (!poll.options.some((option) => option.id === optionId)) return { outcome: 'ignored' };

    sendingRef.current = true;
    setIsSending(true);
    queryClient.setQueryData<PollStickerSnapshot>(queryKey, { ...snapshot, results: withOwnVote(results, optionId) });
    try {
      const previous = snapshot.ownVoteCreatedAt;
      const event = await publishEvent({
        kind: POLL_VOTE_KIND,
        content: '',
        tags: pollVoteTags(poll.id, optionId, PRIMARY_RELAY.url),
        // A vote that changes an earlier one is stamped after it, even within
        // the same second: the latest vote counts.
        created_at: previous === undefined ? undefined : Math.max(previous + 1, nowSeconds()),
      });
      castVotes.set(castVoteKey(viewerPubkey, poll.id), event);
      queryClient.setQueryData<PollStickerSnapshot>(queryKey, (current) => (
        current ? { ...current, ownVoteCreatedAt: event.created_at } : current
      ));
      return { outcome: 'sent', isFirstVote: takeFirstVoteNote() };
    } catch (error) {
      debugLog('[usePollSticker] Vote failed:', error);
      queryClient.setQueryData<PollStickerSnapshot>(queryKey, (current) => (
        current ? { ...current, results } : current
      ));
      return { outcome: 'failed' };
    } finally {
      sendingRef.current = false;
      setIsSending(false);
    }
  }, [queryClient, queryKey, viewerPubkey, publishEvent]);

  return {
    snapshot: query.data ?? null,
    isLoading: query.isLoading,
    viewerPubkey,
    isAuthor: viewerPubkey !== undefined && viewerPubkey === authorPubkey.toLowerCase(),
    isSending,
    vote,
  };
}
