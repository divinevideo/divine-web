// ABOUTME: Whether the signed-in account is under a suspension, ban or closure, for gates that must fail closed
// ABOUTME: A restriction confirmed once stays in force for the session until the server confirms it is lifted

import { useCallback, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { API_CONFIG } from '@/config/api';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { fetchAccountEnforcement, type AccountEnforcement } from '@/lib/accountStatus';

/** How long an answer is taken as current. Past this, `confirm()` asks again. */
const FRESH_MS = 60_000;

/**
 * Accounts the server confirmed as restricted during this page session. A
 * later check that fails must not read as "not restricted", so the last
 * confirmed restriction stands until a check confirms it is gone.
 */
const confirmedRestricted = new Set<string>();

/** For tests. */
export function resetAccountEnforcementMemory(): void {
  confirmedRestricted.clear();
}

export interface AccountEnforcementResult {
  state: AccountEnforcement;
  /** The last check failed, so `unknown` here means "could not find out", not "not asked yet". */
  failed: boolean;
  /**
   * The state as of now: asks the server unless the last answer is under a
   * minute old. This is what bounds how long an account restricted mid-session
   * can go on acting, so it is called before each action that matters.
   */
  confirm: () => Promise<AccountEnforcement>;
}

/**
 * The enforcement state of the signed-in account. Instances share one answer per account.
 *
 * The check signs a request with the account's key. `enabled` says whether
 * this instance may make it by itself: once when it first has no answer, and
 * again when the tab regains focus with an answer over a minute old. One
 * instance at the app root does that for accounts whose signer does not
 * prompt; everything else passes `enabled: false` and only reads, so a page
 * full of zap buttons signs nothing. `confirm()` asks whenever it is called,
 * whatever `enabled` says: that is how a prompting signer is asked, at the
 * moment the person does something that needs the answer.
 */
export function useAccountEnforcement(options: { enabled?: boolean } = {}): AccountEnforcementResult {
  const { user, signer } = useCurrentUser();
  const queryClient = useQueryClient();
  const pubkey = user?.pubkey;
  const apiUrl = API_CONFIG.funnelcake.baseUrl;
  // A signer that asks for approval is not asked a second time for a check the person just declined.
  const promptsOnUse = user?.method === 'extension' || user?.method === 'bunker';

  const query = useQuery<'clear' | 'enforced'>({
    queryKey: ['account-enforcement', pubkey],
    enabled: (options.enabled ?? true) && !!pubkey && !!signer,
    staleTime: FRESH_MS,
    // Offline is a failed check, at once. The default would hold the check
    // until the network returns, and a zap waiting on it would then go out
    // long after it was asked for.
    networkMode: 'always',
    // A signer that prompts is asked when the person does something, not each time they come back to the tab.
    refetchOnWindowFocus: !promptsOnUse,
    // Not on mount: components come and go as a feed scrolls, and each would sign a request.
    refetchOnMount: false,
    retry: promptsOnUse ? 0 : 1,
    // After a failed check, try again each minute without being asked, so an
    // outage ends for the person when it ends. Never for a signer that prompts.
    refetchInterval: (current) => (!promptsOnUse && current.state.status === 'error' ? FRESH_MS : false),
    queryFn: async ({ signal }) => {
      const answer = await fetchAccountEnforcement(apiUrl, pubkey!, signer!, signal);
      if (answer === 'enforced') confirmedRestricted.add(pubkey!);
      else confirmedRestricted.delete(pubkey!);
      return answer;
    },
  });

  // A failed check drops an earlier "clear": the account may have been restricted since.
  const resolve = useCallback((data: 'clear' | 'enforced' | undefined, failed: boolean): AccountEnforcement => {
    if (!pubkey) return 'unknown';
    if (data !== undefined && !failed) return data;
    return confirmedRestricted.has(pubkey) ? 'enforced' : 'unknown';
  }, [pubkey]);

  const state = resolve(query.data, query.isError);
  const failed = query.isError;
  const { refetch } = query;

  const confirm = useCallback(async (): Promise<AccountEnforcement> => {
    if (!pubkey || !signer) return 'unknown';
    // Read from the cache, not from this render: a disabled instance is never
    // told its answer has gone stale.
    const cached = queryClient.getQueryState<'clear' | 'enforced'>(['account-enforcement', pubkey]);
    if (cached?.status === 'success' && Date.now() - cached.dataUpdatedAt < FRESH_MS) {
      return resolve(cached.data, false);
    }
    // Join a check already under way instead of starting a second, which would sign twice.
    const result = await refetch({ cancelRefetch: false });
    return resolve(result.data, result.isError);
  }, [pubkey, signer, queryClient, refetch, resolve]);

  return useMemo(() => ({ state, failed, confirm }), [state, failed, confirm]);
}
