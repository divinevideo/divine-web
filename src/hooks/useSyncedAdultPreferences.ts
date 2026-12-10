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
  canSync: boolean;
  isProtectedMinor: boolean;
  isMinorCheckPending: boolean;
  setAdultVerified: (verified: boolean) => Promise<void>;
  setCategoryPreference: (
    category: AdultContentCategory,
    preference: ContentFilterPreference,
  ) => Promise<void>;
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
  const isMinorUnknown = !minorStatus.isKnown;
  const isMinorCheckPending = isMinorUnknown && minorStatus.isChecking !== false;
  const queryKey = useMemo(() => ['account-preferences', pubkey ?? 'anonymous'] as const, [pubkey]);

  const snapshotQuery = useQuery<AccountPreferenceSnapshot>({
    queryKey,
    enabled: canSync && !isProtectedMinor && !isMinorUnknown,
    staleTime: 60_000,
    queryFn: ({ signal }) => fetchAccountPreferenceSnapshot(nostr, signer!, pubkey!, signal),
  });

  const mutation = useMutation({
    mutationFn: async (updates: Record<string, unknown>) => {
      if (!canSync || !pubkey || !signer) {
        throw new Error('Cannot sync preferences without a NIP-44 signer');
      }
      return publishAccountPreferenceUpdates(nostr, signer, pubkey, updates, snapshotQuery.data);
    },
    onSuccess: (nextSnapshot) => {
      queryClient.setQueryData(queryKey, nextSnapshot);
    },
  });

  const preferences = useMemo<AdultContentPreferences>(() => {
    if (isProtectedMinor || isMinorUnknown || !snapshotQuery.data) return LOCKED_PREFS;
    return readAdultContentPreferences(snapshotQuery.data.entries);
  }, [isProtectedMinor, isMinorUnknown, snapshotQuery.data]);

  const setAdultVerified = useCallback(
    async (verified: boolean) => {
      if (isProtectedMinor || isMinorUnknown || !canSync) return;
      const updates: Record<string, unknown> = verified
        ? { [ADULT_VERIFIED_KEY]: true }
        : {
            [ADULT_VERIFIED_KEY]: false,
            [NUDITY_FILTER_KEY]: 'hide',
            [SEXUAL_FILTER_KEY]: 'hide',
          };
      await mutation.mutateAsync(updates);
      if (verified) confirmAdult();
      else revokeVerification();
    },
    [canSync, confirmAdult, isMinorUnknown, isProtectedMinor, mutation, revokeVerification],
  );

  const setCategoryPreference = useCallback(
    async (category: AdultContentCategory, preference: ContentFilterPreference) => {
      if (isProtectedMinor || isMinorUnknown || !canSync) return;
      if (!preferences.isAdultVerified && preference !== 'hide') return;
      await mutation.mutateAsync({ [contentFilterKeyForCategory(category)]: preference });
    },
    [canSync, isMinorUnknown, isProtectedMinor, mutation, preferences.isAdultVerified],
  );

  return {
    ...preferences,
    isLoading: snapshotQuery.isLoading || isMinorCheckPending,
    isSaving: mutation.isPending,
    canSync,
    isProtectedMinor,
    isMinorCheckPending,
    setAdultVerified,
    setCategoryPreference,
  };
}
