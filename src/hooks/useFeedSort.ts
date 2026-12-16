import { useSearchParams } from 'react-router-dom';

import type { SortModeDefinition } from '@/lib/constants/sortModes';
import type { SortMode } from '@/types/nostr';

export function useFeedSort(modes: SortModeDefinition[], defaultSort?: SortMode) {
  const [params, setParams] = useSearchParams();
  const requestedSort = params.get('sort');
  const explicitMode = modes.find(mode => (mode.value ?? 'recent') === requestedSort);

  const setSort = (value: SortMode | undefined) => {
    setParams(previous => {
      const next = new URLSearchParams(previous);
      if (value === defaultSort) next.delete('sort');
      else next.set('sort', value ?? 'recent');
      return next;
    }, { replace: true });
  };

  return [explicitMode ? explicitMode.value : defaultSort, setSort] as const;
}
