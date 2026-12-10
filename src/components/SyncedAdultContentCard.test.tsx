import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { initializeI18n } from '@/lib/i18n';
import { SyncedAdultContentCard } from './SyncedAdultContentCard';
import type { SyncedAdultPreferencesState } from '@/hooks/useSyncedAdultPreferences';

const mockToast = vi.fn();
const mockSetAdultVerified = vi.fn(async () => {});
const mockSetCategoryPreference = vi.fn(async () => {});

let mockState: SyncedAdultPreferencesState;

vi.mock('@/hooks/useToast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

vi.mock('@/hooks/useSyncedAdultPreferences', () => ({
  useSyncedAdultPreferences: () => mockState,
}));

describe('SyncedAdultContentCard', () => {
  beforeEach(async () => {
    await initializeI18n({ force: true, languages: ['en-US'] });
    vi.clearAllMocks();
    mockState = {
      isAdultVerified: false,
      nudity: 'hide',
      sexual: 'hide',
      isLoading: false,
      isSaving: false,
      canSync: true,
      isProtectedMinor: false,
      isMinorCheckPending: false,
      setAdultVerified: mockSetAdultVerified,
      setCategoryPreference: mockSetCategoryPreference,
    };
  });

  it('disables category filter buttons until 18+ confirmation is enabled', () => {
    render(<SyncedAdultContentCard />);

    const nudityGroup = screen.getByRole('group', { name: 'Nudity' });
    for (const button of nudityGroup.querySelectorAll('button')) {
      expect(button).toBeDisabled();
    }

    fireEvent.click(screen.getByRole('switch'));
    expect(mockSetAdultVerified).toHaveBeenCalledWith(true);
  });

  it('allows changing Nudity and Sexual Content preferences when 18+ verified', async () => {
    mockState.isAdultVerified = true;
    render(<SyncedAdultContentCard />);

    const nudityGroup = screen.getByRole('group', { name: 'Nudity' });
    const warnBtn = nudityGroup.querySelectorAll('button')[1];
    expect(warnBtn).not.toBeDisabled();

    fireEvent.click(warnBtn);
    await waitFor(() => {
      expect(mockSetCategoryPreference).toHaveBeenCalledWith('nudity', 'warn');
    });
  });

  it('locks controls completely for protected minor accounts', () => {
    mockState.isProtectedMinor = true;
    render(<SyncedAdultContentCard />);

    expect(
      screen.getByText('Adult content settings are locked for your account.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });
});
