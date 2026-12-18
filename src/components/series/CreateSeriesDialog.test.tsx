// ABOUTME: Component tests for CreateSeriesDialog relay-confirmed creation and failure retention

import { I18nextProvider } from 'react-i18next';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeI18nSync } from '@/lib/i18n';
import { CreateSeriesDialog } from './CreateSeriesDialog';

const mockCreateSeries = vi.fn();
const mockToast = vi.fn();

vi.mock('@/hooks/useSeriesMutations', () => ({
  useCreateSeries: () => ({
    mutateAsync: mockCreateSeries,
    isPending: false,
  }),
}));

vi.mock('@/hooks/useToast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

const i18n = initializeI18nSync({ languages: ['en'] })!;
const OWNER = 'a'.repeat(64);

describe('CreateSeriesDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('creates a series after relay confirmation and notifies onCreated', async () => {
    const created = {
      id: 'series-1',
      name: 'Midnight Kitchen',
      pubkey: OWNER,
      createdAt: 100,
      members: [],
      memberCount: 0,
      videoCoordinates: [],
      public: true,
      sourceTags: [['d', 'series-1'], ['series', 'true']],
    };
    mockCreateSeries.mockResolvedValueOnce(created);
    const onCreated = vi.fn();
    const onClose = vi.fn();

    render(
      <I18nextProvider i18n={i18n}>
        <CreateSeriesDialog open onClose={onClose} onCreated={onCreated} />
      </I18nextProvider>,
    );

    fireEvent.change(screen.getByLabelText(/Series name/i), { target: { value: 'Midnight Kitchen' } });
    fireEvent.click(screen.getByRole('button', { name: /Create series/i }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps the dialog open when relay creation fails', async () => {
    mockCreateSeries.mockRejectedValueOnce(new Error('relay rejected'));
    const onClose = vi.fn();

    render(
      <I18nextProvider i18n={i18n}>
        <CreateSeriesDialog open onClose={onClose} />
      </I18nextProvider>,
    );

    fireEvent.change(screen.getByLabelText(/Series name/i), { target: { value: 'Midnight Kitchen' } });
    fireEvent.click(screen.getByRole('button', { name: /Create series/i }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' })));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('Midnight Kitchen')).toBeInTheDocument();
  });
});
