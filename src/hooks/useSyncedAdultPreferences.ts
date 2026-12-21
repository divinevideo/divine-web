// ABOUTME: Syncs 18+ confirmation and NSFW filter preferences via NIP-78 account state
// ABOUTME: Keeps divine-web settings in sync with divine-mobile (including iOS)

import { useCallback, useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';

import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAdultVerification } from '@/hooks/useAdultVerification';
import { useProtectedMinorStatus } from '@/hooks/useProtectedMinorStatus';
import {
  ADULT_VERIFIED_KEY,
  NUDITY_FILTER_KEY,
  SEXUAL_FILTER_KEY,
  contentFilterKeyForCategory,
  fetchAccountPreferenceSnapshot,
  publishAccountPreferenceUpdates,
  readAdultContentPreferences,
  type AccountPreferenceSnapshot,
  type AdultContentCategory,
  type AdultContentPreferences,
  type ContentFilterPreference,
} from '@/lib/accountPreferences';

const LOCKED_PREFS: AdultContentPreferences = {
  isAdultVerified: false,
  nudity: 'hide',
  sexual: 'hide',
};

export interface SyncedAdultPreferencesState extends AdultContentPreferences {
  isLoading: boolean;
  isSaving: boolean;
  isError: boolean;
  canSync: boolean;
  isProtectedMinor: boolean;
  isMinorUnknown: boolean;
  retry: () => void;
  setAdultVerified: (verified: boolean) => Promise<void>;
  setCategoryPreference: (
    category: AdultContentCategory,
    preference: ContentFilterPreference,
  ) => Promise<void>;
}

function buildAdultVerifiedUpdates(verified: boolean): Record<string, unknown> {
  if (verified) return { [ADULT_VERIFIED_KEY]: true };
  return {
    [ADULT_VERIFIED_KEY]: false,
    [NUDITY_FILTER_KEY]: 'hide',
    [SEXUAL_FILTER_KEY]: 'hide',
  };
}

export function useSyncedAdultPreferences(): SyncedAdultPreferencesState {
  const { user, signer } = useCurrentUser();
  const { nostr } = useNostr();
  const queryClient = useQueryClient();
  const { confirmAdult, revokeVerification } = useAdultVerification();
  const minorStatus = useProtectedMinorStatus();

  const pubkey = user?.pubkey;
  const canSync = !!pubkey && !!signer?.nip44;
  const isProtectedMinor = minorStatus.state === 'protected';
  const isMinorCheckPending = !minorStatus.isKnown && minorStatus.isChecking !== false;
  const isMinorUnknown = !minorStatus.isKnown && !isMinorCheckPending;
  const queryKey = useMemo(() => ['account-preferences', pubkey ?? 'anonymous'] as const, [pubkey]);

  const snapshotQuery = useQuery<AccountPreferenceSnapshot>({
    queryKey,
    enabled: canSync && !isProtectedMinor && minorStatus.isKnown,
    staleTime: 60_000,
    retry: false,
    queryFn: ({ signal }) => fetchAccountPreferenceSnapshot(nostr, signer!, pubkey!, signal),
  });

  const mutation = useMutation({
    mutationFn: async (updates: Record<string, unknown>) => {
      if (!canSync || !pubkey || !signer) {
        throw new Error('Cannot sync preferences without a NIP-44 signer');
      }
      return publishAccountPreferenceUpdates(nostr, signer, pubkey, updates);
    },
    // Keep the key of the account that saved: a switch mid-save rebinds `queryKey`.
    onMutate: () => queryKey,
    onSuccess: (nextSnapshot, _updates, savedKey) => queryClient.setQueryData(savedKey, nextSnapshot),
  });

  const preferences = useMemo<AdultContentPreferences>(() => {
    if (isProtectedMinor || !minorStatus.isKnown || !snapshotQuery.data) return LOCKED_PREFS;
    return readAdultContentPreferences(snapshotQuery.data.entries);
  }, [isProtectedMinor, minorStatus.isKnown, snapshotQuery.data]);

  const assertWritable = useCallback(() => {
    if (isProtectedMinor) throw new Error('Adult content settings are locked for minor accounts');
    if (!minorStatus.isKnown) throw new Error('Account eligibility could not be confirmed');
    if (!canSync) throw new Error('Signer does not support NIP-44 encryption');
    if (!snapshotQuery.isSuccess) throw new Error('Existing account preferences have not loaded');
  }, [canSync, isProtectedMinor, minorStatus.isKnown, snapshotQuery.isSuccess]);

  const setAdultVerified = useCallback(
    async (verified: boolean) => {
      if (!verified) revokeVerification();
      assertWritable();
      await mutation.mutateAsync(buildAdultVerifiedUpdates(verified));
      if (verified) confirmAdult();
    },
    [assertWritable, confirmAdult, mutation, revokeVerification],
  );

  const setCategoryPreference = useCallback(
    async (category: AdultContentCategory, preference: ContentFilterPreference) => {
      assertWritable();
      if (!preferences.isAdultVerified && preference !== 'hide') {
        throw new Error('Confirm 18+ before enabling NSFW categories');
      }
      if (preferences[category] === preference) return;
      await mutation.mutateAsync({ [contentFilterKeyForCategory(category)]: preference });
    },
    [assertWritable, mutation, preferences],
  );

  const retry = useCallback(() => {
    if (isMinorUnknown) {
      // Reset rather than invalidate: a check the login server refused turns itself off
      void queryClient.resetQueries({ queryKey: ['protected-minor'] });
    }
    if (snapshotQuery.isError) {
      void snapshotQuery.refetch();
    }
  }, [isMinorUnknown, queryClient, snapshotQuery]);

  return {
    ...preferences,
    isLoading: isMinorCheckPending || snapshotQuery.isLoading,
    isSaving: mutation.isPending,
    isError: snapshotQuery.isError,
    canSync,
    isProtectedMinor,
    isMinorUnknown,
    retry,
    setAdultVerified,
    setCategoryPreference,
  };
}
