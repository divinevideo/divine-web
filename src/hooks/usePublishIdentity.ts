// ABOUTME: Hook to publish/update NIP-39 external identity claims (kind 10011)
// ABOUTME: Provides add/remove operations; removing or replacing a sign-in row also clears the verifier's sign-in record

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import { useCurrentUser } from './useCurrentUser';
import { cachePublishedIdentities, readCurrentIdentities } from './useExternalIdentities';
import { revokeSignInLink, signInPlatform, type SignInRevokeResult } from '@/lib/signInRevoke';
import { clearAccountVerificationCache } from '@/lib/verificationCache';
import { canonicalPlatform } from '@/lib/identityPlatform';
import {
  isValidIdentity,
  namesSameAccount,
  shouldKeepPublishedClaim,
  tidyIdentity,
  validateExternalIdentityClaim,
} from '@/lib/externalIdentityValidation';
import type { NostrEvent } from '@nostrify/nostrify';

export interface RemoveIdentityResult {
  /** The kind 10011 list that was published without the removed row. */
  event: NostrEvent;
  /** The verifier's answer, or null when there was nothing to ask it (see revocablePlatform). */
  signIn: SignInRevokeResult | null;
}

/**
 * The verifier's name for an account's sign-in platform, or null when it can
 * hold no sign-in record to clear: the platform has no sign-in, or the account
 * fails the verifier's identity rules (proof text saved as the account, #825),
 * which it answers with a 400 before looking for a record.
 */
function revocablePlatform(platform: string, identity: string) {
  return isValidIdentity(identity) ? signInPlatform(platform) : null;
}

/**
 * Matches the verifier's LINKED_ACCOUNTS_MAX_SECONDS_AHEAD window (600s).
 * Confirming lists created by verifier.divine.video or divine-mobile can sit
 * slightly ahead of this browser's clock; advancing by 1s keeps replacement
 * lists newer on NIP-01 relays and accepted by /auth/oauth/revoke without
 * propagating bogus far-future timestamps.
 */
const MAX_CLOCK_SKEW_SECONDS = 600;

function nextCreatedAt(nowSeconds: number, previousCreatedAt: number | undefined): number {
  if (
    typeof previousCreatedAt === 'number'
    && previousCreatedAt >= nowSeconds
    && previousCreatedAt < nowSeconds + MAX_CLOCK_SKEW_SECONDS
  ) {
    return previousCreatedAt + 1;
  }
  return nowSeconds;
}

export function usePublishIdentity() {
  const { nostr } = useNostr();
  const { user, signer } = useCurrentUser();
  const queryClient = useQueryClient();

  const publishEvent = async (tags: string[][]) => {
    if (!user || !signer) throw new Error('User is not logged in');

    const nowSeconds = Math.floor(Date.now() / 1000);
    const previousCreatedAt = queryClient.getQueryData<number>([
      'external-identities-created-at',
      user.pubkey,
    ]);

    const event = await signer.signEvent({
      kind: 10011,
      content: '',
      tags,
      created_at: nextCreatedAt(nowSeconds, previousCreatedAt),
    });

    // The signer is live state behind an async gap (e.g. an extension whose
    // active account changed), and the signed list is also sent to the verifier
    // as an auth proof, so never publish something signed as another account.
    if (event.pubkey !== user.pubkey) {
      throw new Error('Signer pubkey does not match the logged-in account');
    }

    await nostr.event(event, { signal: AbortSignal.timeout(5000) });
    cachePublishedIdentities(queryClient, user.pubkey, event);
    return event;
  };

  const invalidate = () => {
    if (user) {
      // Delay slightly to let the relay index the new event
      setTimeout(() => {
        queryClient.invalidateQueries({ queryKey: ['external-identities', user.pubkey] });
        queryClient.invalidateQueries({ queryKey: ['identity-verify'] });
      }, 500);
    }
  };

  /**
   * Publishing replaces the whole list, and another tab (the verifier page) may
   * have added to it since this one loaded, so every change starts from a new read.
   */
  const readPublished = async () => user ? readCurrentIdentities(nostr, queryClient, user.pubkey) : [];

  return { publishEvent, readPublished, invalidate, user };
}

export function useAddIdentity() {
  const { publishEvent, readPublished, invalidate, user } = usePublishIdentity();

  return useMutation({
    mutationFn: async ({ platform, identity: enteredIdentity, proof, replaces }: {
      platform: string;
      identity: string;
      proof: string;
      /** The row being edited; dropped in the same publish so a changed identity does not leave the old row behind. */
      replaces?: { platform: string; identity: string };
    }) => {
      const targetPlatform = canonicalPlatform(platform);
      const identity = tidyIdentity(targetPlatform, enteredIdentity);
      const isSameAccount = (other: { platform: string; identity: string }) =>
        canonicalPlatform(other.platform) === targetPlatform && namesSameAccount(targetPlatform, other.identity, identity);
      const validation = validateExternalIdentityClaim({
        platform: targetPlatform, identity, proof, pubkey: user?.pubkey,
      });
      if (!validation.valid) throw new Error(validation.error);
      const replacedPlatform = replaces && canonicalPlatform(replaces.platform);
      // Build tags: keep existing except malformed claims and the edited row, add new
      const tags = (await readPublished())
        .filter((id) => shouldKeepPublishedClaim(id) && !isSameAccount(id))
        .filter((id) => !(replaces && id.platform === replacedPlatform && id.identity === replaces.identity))
        .map((id) => ['i', `${id.platform}:${id.identity}`, id.proof]);

      tags.push(['i', `${targetPlatform}:${identity}`, proof]);

      const event = await publishEvent(tags);

      // An update that swaps in a different account has removed the old one,
      // so clear its sign-in record as Remove would. Its row is gone from the
      // list, so the page no longer offers Remove for it.
      const replaced = replaces && replacedPlatform
        && !isSameAccount(replaces)
        ? { platform: replacedPlatform, identity: replaces.identity }
        : null;
      const signInName = replaced && revocablePlatform(replaced.platform, replaced.identity);
      const signIn = signInName && user
        ? await revokeSignInLink({ platform: signInName, identity: replaced.identity, pubkey: user.pubkey, list: event })
        : null;

      if (user) {
        clearAccountVerificationCache(targetPlatform, identity, user.pubkey);
        if (replaced) clearAccountVerificationCache(replaced.platform, replaced.identity, user.pubkey);
      }
      return { event, signIn };
    },
    onSuccess: () => invalidate(),
  });
}

export function useRemoveIdentity() {
  const { publishEvent, readPublished, invalidate, user } = usePublishIdentity();

  return useMutation({
    mutationFn: async ({ platform, identity }: { platform: string; identity: string }): Promise<RemoveIdentityResult> => {
      const targetPlatform = canonicalPlatform(platform);
      const tags = (await readPublished())
        .filter(shouldKeepPublishedClaim)
        .filter((id) => !(id.platform === targetPlatform && id.identity === identity))
        .map((id) => ['i', `${id.platform}:${id.identity}`, id.proof]);

      const event = await publishEvent(tags);

      // Only after the new list is published: the verifier checks it before clearing.
      // A refusal never undoes the removal; revokeSignInLink does not reject.
      const signInName = revocablePlatform(platform, identity);
      const signIn = signInName && user
        ? await revokeSignInLink({ platform: signInName, identity, pubkey: user.pubkey, list: event })
        : null;

      if (user) {
        clearAccountVerificationCache(targetPlatform, identity, user.pubkey);
      }

      return { event, signIn };
    },
    onSuccess: () => invalidate(),
  });
}
