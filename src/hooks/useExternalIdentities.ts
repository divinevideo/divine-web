// ABOUTME: Hook to fetch and parse NIP-39 external identity claims (kind 10011)
// ABOUTME: Returns linked accounts with platform, identity, and proof info for a given pubkey

import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent } from '@nostrify/nostrify';
import { nip19 } from 'nostr-tools';
import { getCachedVerification, setCachedVerification } from '@/lib/verificationCache';
import { API_CONFIG, getFeatureFlag } from '@/config/api';
import { isDiscordMessageLink } from '@/lib/discordProof';
import { isYouTubeChannelId } from '@/lib/youtubeIdentity';
import { canonicalPlatform } from '@/lib/identityPlatform';
import { cleanProofId, validateExternalIdentityClaim } from '@/lib/externalIdentityValidation';

export interface ExternalIdentity {
  platform: string;
  identity: string;
  proof: string;
  profileUrl: string;
  proofUrl: string;
}

export interface PlatformConfig {
  label: string;
  profileUrl: (identity: string) => string;
  proofUrl: (identity: string, proof: string) => string;
  verificationText: (npub: string) => string[];
  /** URL to help user create the proof post */
  createProofUrl?: (identity: string, npub: string) => string;
  /** Whether verification can be done via browser fetch (CORS-friendly) */
  canVerifyInBrowser: boolean;
}

function buildYouTubeProfileUrl(identity: string): string {
  const normalized = identity.trim();
  if (normalized.startsWith('@')) return `https://www.youtube.com/${normalized}`;
  // A channel id has no @ form: youtube.com/@UC... is a handle that may not
  // exist, or may belong to someone else.
  if (isYouTubeChannelId(normalized)) return `https://www.youtube.com/channel/${normalized}`;
  // Tags published before the verifier settled on a channel id or an @handle.
  if (normalized.startsWith('channel/') || normalized.startsWith('c/') || normalized.startsWith('user/')) {
    return `https://www.youtube.com/${normalized}`;
  }
  return `https://www.youtube.com/@${normalized}`;
}

function buildYouTubeProofUrl(proof: string): string {
  const normalized = proof.trim();
  if (normalized.startsWith('shorts/') || normalized.startsWith('watch?') || normalized.startsWith('live/')) {
    return `https://www.youtube.com/${normalized}`;
  }
  return `https://www.youtube.com/watch?v=${normalized}`;
}

/** Well-known platforms with their profile URL patterns per NIP-39 */
const PLATFORM_CONFIG: Record<string, PlatformConfig> = {
  github: {
    label: 'GitHub',
    profileUrl: (id) => `https://github.com/${id}`,
    proofUrl: (id, proof) => `https://gist.github.com/${id}/${proof}`,
    verificationText: (npub) => [
      `verify connecting this account with my divine account: ${npub}`,
      `Verifying that I control the following Nostr public key: ${npub}`,
    ],
    createProofUrl: () => 'https://gist.github.com/',
    canVerifyInBrowser: true,
  },
  twitter: {
    label: 'Twitter / X',
    profileUrl: (id) => `https://twitter.com/${id}`,
    proofUrl: (id, proof) => `https://twitter.com/${id}/status/${proof}`,
    verificationText: (npub) => [
      `verify connecting this account with my divine account: ${npub}`,
      `@divinevideoapp Verifying my Nostr key: "${npub}"`,
      `Verifying my account on nostr My Public Key: "${npub}"`,
      `Verifying that I control the following Nostr public key: "${npub}"`,
    ],
    createProofUrl: (_id, npub) =>
      `https://twitter.com/intent/tweet?text=${encodeURIComponent(`I'm on @divinevideoapp, find me at: https://divine.video/profile/${npub}\n\nThis serves to verify connecting this account with my divine account: ${npub}`)}`,
    canVerifyInBrowser: false,
  },
  mastodon: {
    label: 'Mastodon',
    // NIP-39 identity format: "instance/@username" e.g. "bitcoinhackers.org/@semisol"
    profileUrl: (id) => {
      // id = "instance/@username"
      return `https://${id}`;
    },
    proofUrl: (id, proof) => {
      // id = "instance/@username", proof = post ID
      // URL: https://instance/@username/postId
      return `https://${id}/${proof}`;
    },
    verificationText: (npub) => [
      `verify connecting this account with my divine account: ${npub}`,
      `Verifying that I control the following Nostr public key: "${npub}"`,
    ],
    canVerifyInBrowser: false,
  },
  telegram: {
    label: 'Telegram',
    // NIP-39 identity: Telegram user ID (numeric)
    profileUrl: (id) => `https://t.me/${id}`,
    // NIP-39 proof format: "ref/id" e.g. "channel/123"
    proofUrl: (_id, proof) => `https://t.me/${proof}`,
    verificationText: (npub) => [
      `verify connecting this account with my divine account: ${npub}`,
      `Verifying that I control the following Nostr public key: ${npub}`,
    ],
    canVerifyInBrowser: false,
  },
  bluesky: {
    label: 'Bluesky',
    profileUrl: (id) => `https://bsky.app/profile/${id}`,
    proofUrl: (id, proof) => `https://bsky.app/profile/${id}/post/${proof}`,
    verificationText: (npub) => [
      `verify connecting this account with my divine account: ${npub}`,
      `Verifying that I control the following Nostr public key: "${npub}"`,
    ],
    createProofUrl: (_id, npub) =>
      `https://bsky.app/intent/compose?text=${encodeURIComponent(`I'm on divine.video, find me at: https://divine.video/profile/${npub}\n\nThis serves to verify connecting this account with my divine account: ${npub}`)}`,
    canVerifyInBrowser: false,
  },
  discord: {
    label: 'Discord',
    profileUrl: (id) => `https://discord.com/users/${id}`,
    proofUrl: (_id, proof) => isDiscordMessageLink(proof) ? proof.trim() : '',
    verificationText: (npub) => [
      `Verifying that I control the following Nostr public key: "${npub}"`,
    ],
    canVerifyInBrowser: false,
  },
  youtube: {
    label: 'YouTube',
    profileUrl: (id) => buildYouTubeProfileUrl(id),
    proofUrl: (_id, proof) => buildYouTubeProofUrl(proof),
    verificationText: (npub) => [
      `verify connecting this account with my divine account: ${npub}`,
      `Verifying that I control the following Nostr public key: "${npub}"`,
    ],
    canVerifyInBrowser: false,
  },
  instagram: {
    label: 'Instagram',
    profileUrl: (id) => /^(?!\.+$)[a-z0-9._]{1,30}$/i.test(id.replace(/^@/, ''))
      ? `https://www.instagram.com/${id.replace(/^@/, '')}/` : '',
    proofUrl: () => '',
    verificationText: () => [],
    canVerifyInBrowser: false,
  },
  tiktok: {
    label: 'TikTok',
    profileUrl: (id) => `https://www.tiktok.com/@${id.replace(/^@/, '')}`,
    proofUrl: (id, proof) => `https://www.tiktok.com/@${id.replace(/^@/, '')}/video/${proof}`,
    verificationText: (npub) => [
      `verify connecting this account with my divine account: ${npub}`,
      `Verifying that I control the following Nostr public key: "${npub}"`,
    ],
    canVerifyInBrowser: false,
  },
};

export const SUPPORTED_PLATFORMS = PLATFORM_CONFIG;

/**
 * The verification service's code for "couldn't be checked right now": the
 * platform didn't answer, so this isn't a verdict on the claim. Such answers
 * aren't saved, so the next view asks again.
 */
export const VERIFIER_TEMPORARILY_UNAVAILABLE = 'temporarily_unavailable';

export interface IdentityVerificationResult {
  verified: boolean;
  error?: string;
  /** The verification service's machine-readable reason, when it gave one. */
  code?: string;
}

export function parseIdentityTag(tag: string[]): ExternalIdentity | null {
  if (tag[0] !== 'i' || !tag[1]) return null;

  const colonIndex = tag[1].indexOf(':');
  if (colonIndex === -1) return null;

  const platform = canonicalPlatform(tag[1].slice(0, colonIndex));
  const identity = tag[1].slice(colonIndex + 1);
  const proof = tag[2] || '';

  const config = PLATFORM_CONFIG[platform];

  return {
    platform,
    identity,
    proof,
    profileUrl: config ? config.profileUrl(identity) : '',
    proofUrl: config && proof && proof !== 'oauth' ? config.proofUrl(identity, proof) : '',
  };
}

/**
 * How long to wait for the kind:10011 relay fan-out before settling with
 * whatever arrived. Kind 10011 is replaceable, so NPool.query waits for every
 * routed relay to EOSE — a single unreachable relay (hung WebSocket that never
 * opens or closes) would otherwise block the query forever. See issue #415.
 */
const IDENTITIES_QUERY_TIMEOUT_MS = 5000;

function isAbortLikeError(error: unknown): boolean {
  const name = typeof error === 'object' && error !== null && 'name' in error
    ? String(error.name)
    : '';
  return name === 'AbortError' || name === 'TimeoutError';
}

const identitiesKey = (pubkey: string | undefined) => ['external-identities', pubkey];
const CREATED_AT = 'external-identities-created-at';
export const createdAtKey = (pubkey: string) => [CREATED_AT, pubkey];

/** Reads a list's accounts and records its date, so an older copy read later can be told apart. */
function acceptIdentityList(queryClient: QueryClient, pubkey: string, list: NostrEvent): ExternalIdentity[] {
  // Nothing observes the date, so the default gcTime would drop it while the
  // list it belongs to is still on screen.
  queryClient.setQueryDefaults([CREATED_AT], { gcTime: Infinity });
  queryClient.setQueryData<number>(createdAtKey(pubkey), (prev) => Math.max(prev ?? 0, list.created_at));
  return list.tags.map(parseIdentityTag).filter((identity) => identity !== null);
}

/** Makes a list this tab just published the one it shows and builds the next change on. */
export function cachePublishedIdentities(queryClient: QueryClient, pubkey: string, list: NostrEvent): void {
  // Signed late, after a newer list went out: relays keep the newer one, so keep it here too.
  if (list.created_at < (queryClient.getQueryData<number>(createdAtKey(pubkey)) ?? 0)) return;
  queryClient.setQueryData(identitiesKey(pubkey), acceptIdentityList(queryClient, pubkey, list));
}

async function fetchIdentities(
  nostr: ReturnType<typeof useNostr>['nostr'],
  queryClient: QueryClient,
  pubkey: string,
  signal?: AbortSignal,
): Promise<ExternalIdentity[]> {
  const timeout = AbortSignal.timeout(IDENTITIES_QUERY_TIMEOUT_MS);
  let events: NostrEvent[] = [];
  try {
    events = await nostr.query(
      [{ kinds: [10011], authors: [pubkey], limit: 1 }],
      { signal: signal ? AbortSignal.any([signal, timeout]) : timeout },
    );
  } catch (error) {
    // NPool.query returns partial results when the signal aborts, but
    // other NRelay implementations may throw. Settle with no identities
    // rather than an error state that would retry-loop.
    if (!isAbortLikeError(error)) throw error;
    events = [];
  }

  // Replaceable event — take the most recent (NIP-01 breaks same-second ties by lowest id)
  const list = [...events].sort(
    (a, b) => b.created_at - a.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )[0];

  // A later read can time out, or reach only a relay with an old copy.
  // Neither means the accounts are gone, so keep the list already loaded.
  const loaded = queryClient.getQueryData<ExternalIdentity[]>(identitiesKey(pubkey));
  const loadedCreatedAt = queryClient.getQueryData<number>(createdAtKey(pubkey)) ?? 0;
  if (loaded && (!list || list.created_at < loadedCreatedAt)) return loaded;

  return list ? acceptIdentityList(queryClient, pubkey, list) : [];
}

/**
 * The accounts published now, for a change that is about to replace the list.
 * This doesn't go through the hook's query: closing the page would cancel that
 * one, and it would answer with the list it already had.
 */
export async function readCurrentIdentities(
  nostr: ReturnType<typeof useNostr>['nostr'],
  queryClient: QueryClient,
  pubkey: string,
): Promise<ExternalIdentity[]> {
  const identities = await fetchIdentities(nostr, queryClient, pubkey);
  queryClient.setQueryData(identitiesKey(pubkey), identities);
  return identities;
}

export function useExternalIdentities(pubkey: string | undefined) {
  const { nostr } = useNostr();
  const queryClient = useQueryClient();

  return useQuery({
    queryKey: identitiesKey(pubkey),
    queryFn: async ({ signal }) => (pubkey && nostr ? fetchIdentities(nostr, queryClient, pubkey, signal) : []),
    enabled: !!pubkey && !!nostr,
    staleTime: 5 * 60 * 1000, // 5 min
    gcTime: 30 * 60 * 1000,
    // The verifier page links accounts from its own tab, so read the list again
    // on return however recently it was loaded.
    refetchOnWindowFocus: 'always',
  });
}

/**
 * Verify an external identity claim by fetching the proof URL and checking for npub.
 * Checks localStorage cache first, then tries external verification service,
 * then falls back to browser-based verification (GitHub only).
 * For other platforms without service, returns 'manual'.
 */
export async function verifyIdentityClaim(
  identity: ExternalIdentity,
  pubkey: string,
): Promise<IdentityVerificationResult> {
  if (!identity.proofUrl && !identity.proof) {
    return { verified: false, error: 'No proof URL' };
  }

  const config = PLATFORM_CONFIG[identity.platform];
  if (!config) {
    return { verified: false, error: 'Unknown platform' };
  }

  // Clean up proof in case a full URL was stored instead of just the ID
  const cleanedProof = cleanProofId(identity.platform, identity.proof);
  const cleanedIdentity = { ...identity, proof: cleanedProof };
  // Rebuild proofUrl from cleaned proof if needed
  if (cleanedProof !== identity.proof) {
    cleanedIdentity.proofUrl = config.proofUrl(identity.identity, cleanedProof);
  }

  // The service answers these with a 400 every time, so don't ask (#825)
  const validation = validateExternalIdentityClaim({ ...cleanedIdentity, pubkey });
  if (!validation.valid) {
    return { verified: false, error: validation.error };
  }

  // Check localStorage cache first (skip 'manual' so verifyer service gets a chance)
  const cached = getCachedVerification(
    cleanedIdentity.platform,
    cleanedIdentity.identity,
    cleanedIdentity.proof,
    pubkey,
  );
  if (cached && cached.error !== 'manual') return cached;

  // Try verification service if available
  const serviceResult = await verifyViaService(cleanedIdentity, pubkey);
  if (serviceResult) {
    if (serviceResult.code !== VERIFIER_TEMPORARILY_UNAVAILABLE) {
      setCachedVerification(
        cleanedIdentity.platform,
        cleanedIdentity.identity,
        cleanedIdentity.proof,
        pubkey,
        serviceResult,
      );
    }
    return serviceResult;
  }

  // Only attempt browser-based verification for CORS-friendly platforms
  if (!config.canVerifyInBrowser) {
    return { verified: false, error: 'manual' };
  }

  const npub = nip19.npubEncode(pubkey);

  try {
    // GitHub gists: use the API which is CORS-friendly
    const url = cleanedIdentity.platform === 'github'
      ? `https://api.github.com/gists/${cleanedIdentity.proof}`
      : cleanedIdentity.proofUrl;

    const response = await fetch(url, {
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      const result = { verified: false, error: `HTTP ${response.status}` };
      setCachedVerification(
        cleanedIdentity.platform,
        cleanedIdentity.identity,
        cleanedIdentity.proof,
        pubkey,
        result,
      );
      return result;
    }

    const text = await response.text();
    const expectedTexts = config.verificationText(npub);

    const found = expectedTexts.some((expected) => text.includes(expected));
    const result = { verified: found, error: found ? undefined : 'npub not found in proof' };
    setCachedVerification(
      cleanedIdentity.platform,
      cleanedIdentity.identity,
      cleanedIdentity.proof,
      pubkey,
      result,
    );
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Fetch failed';
    return { verified: false, error: message };
  }
}

/**
 * Try to verify via external verification service.
 * Returns null if service is unavailable or feature flag is off.
 */
async function verifyViaService(
  identity: ExternalIdentity,
  pubkey: string,
): Promise<IdentityVerificationResult | null> {
  const baseUrl = API_CONFIG.verificationService.baseUrl;
  if (!baseUrl || !getFeatureFlag('useVerificationService')) return null;

  try {
    const response = await fetch(`${baseUrl}${API_CONFIG.verificationService.endpoints.verify}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        platform: identity.platform,
        identity: identity.identity,
        proof: identity.proof,
        pubkey,
      }),
      signal: AbortSignal.timeout(API_CONFIG.verificationService.timeout),
    });

    // A 400 is the service rejecting the claim itself, not an outage. Returning
    // it as a result lets the caller cache it instead of asking on every view.
    if (response.status === 400) {
      return { verified: false, error: 'Claim rejected by the verification service' };
    }
    if (!response.ok) return null;

    const data = await response.json();
    return {
      verified: !!data.verified,
      error: data.error,
      ...(typeof data.code === 'string' ? { code: data.code } : {}),
    };
  } catch {
    return null; // Service unavailable, fall through to browser verification
  }
}
