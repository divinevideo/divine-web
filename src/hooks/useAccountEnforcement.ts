// ABOUTME: Whether the signed-in account is under a suspension, ban or closure, for gates that must fail closed
// ABOUTME: A restriction confirmed once stays in force for the session until the server confirms it is lifted

import { useCallback, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';

import { API_CONFIG } from '@/config/api';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { fetchAccountEnforcement, type AccountEnforcement } from '@/lib/accountStatus';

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
  /** Check now if there is no fresh answer, and resolve with the state after that. */
  confirm: () => Promise<AccountEnforcement>;
}

/**
 * The enforcement state of the signed-in account.
 *
 * `enabled: false` makes no request: the check signs a request with the
 * account's key, which for an extension or remote signer raises an approval
 * prompt. Callers turn it on when the person has asked for something that
 * needs it. Instances share one answer per account.
 */
export function useAccountEnforcement(options: { enabled?: boolean } = {}): AccountEnforcementResult {
  const { user, signer } = useCurrentUser();
  const pubkey = user?.pubkey;
  const apiUrl = API_CONFIG.funnelcake.baseUrl;

  const query = useQuery({
    queryKey: ['account-enforcement', pubkey],
    enabled: (options.enabled ?? true) && !!pubkey && !!signer,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    retry: 1,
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
  const { refetch } = query;
  const fresh = query.isSuccess && !query.isStale;

  const confirm = useCallback(async (): Promise<AccountEnforcement> => {
    if (!pubkey || !signer) return 'unknown';
    if (fresh) return state;
    const result = await refetch();
    return resolve(result.data, result.isError);
  }, [pubkey, signer, fresh, state, refetch, resolve]);

  return useMemo(() => ({ state, confirm }), [state, confirm]);
}
