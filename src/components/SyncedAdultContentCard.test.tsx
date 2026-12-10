import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { initializeI18n } from '@/lib/i18n';
import { SyncedAdultContentCard } from './SyncedAdultContentCard';
import type { SyncedAdultPreferencesState } from '@/hooks/useSyncedAdultPreferences';

const mockToast = vi.fn();
const mockSetAdultVerified = vi.fn(async () => {});
const mockSetCategoryPreference = vi.fn(async () => {});
const mockRetry = vi.fn();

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
      isError: false,
      canSync: true,
      isProtectedMinor: false,
      isMinorUnknown: false,
      retry: mockRetry,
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

  it('allows changing Nudity and ignores clicking the already-selected option', async () => {
    mockState.isAdultVerified = true;
    mockState.nudity = 'hide';
    render(<SyncedAdultContentCard />);

    const nudityGroup = screen.getByRole('group', { name: 'Nudity' });
    const buttons = nudityGroup.querySelectorAll('button');
    fireEvent.click(buttons[2]); // already 'hide'
    expect(mockSetCategoryPreference).not.toHaveBeenCalled();

    fireEvent.click(buttons[1]); // 'warn'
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

  it('shows a retry state when minor status is unknown or preferences fail to load', () => {
    mockState.isMinorUnknown = true;
    const { rerender } = render(<SyncedAdultContentCard />);

    expect(
      screen.getByText('Could not confirm your account status. Please try again.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(mockRetry).toHaveBeenCalledTimes(1);

    mockState.isMinorUnknown = false;
    mockState.isError = true;
    rerender(<SyncedAdultContentCard />);

    expect(
      screen.getByText(
        'Could not load your synced preferences. Try again before changing settings.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });
});
