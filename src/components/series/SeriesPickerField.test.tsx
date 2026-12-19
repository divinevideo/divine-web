// ABOUTME: Component tests for publish-flow SeriesPickerField selecting existing or new series

import { I18nextProvider } from 'react-i18next';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { initializeI18nSync } from '@/lib/i18n';
import { SeriesPickerField, type SeriesSelection } from './SeriesPickerField';

const OWNER = 'a'.repeat(64);

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: { pubkey: OWNER } }),
}));

vi.mock('@/hooks/useVideoLists', () => ({
  useVideoLists: () => ({
    data: [
      {
        id: 'midnight-kitchen',
        name: 'Midnight Kitchen',
        pubkey: OWNER,
        createdAt: 100,
        members: [],
        memberCount: 0,
        videoCoordinates: [],
        public: true,
        sourceTags: [['d', 'midnight-kitchen'], ['series', 'true']],
      },
      {
        id: 'ordinary',
        name: 'Ordinary List',
        pubkey: OWNER,
        createdAt: 90,
        members: [],
        memberCount: 0,
        videoCoordinates: [],
        public: true,
        sourceTags: [['d', 'ordinary']],
      },
    ],
    isLoading: false,
  }),
}));

const i18n = initializeI18nSync({ languages: ['en'] })!;

describe('SeriesPickerField', () => {
  it('lists only creator series plus New series option and emits selections', () => {
    const onChange = vi.fn();
    const initial: SeriesSelection = { mode: 'none' };

    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <SeriesPickerField value={initial} onChange={onChange} />
      </I18nextProvider>,
    );

    const select = screen.getByLabelText(/Part of a series/i);
    expect(screen.getByRole('option', { name: 'Midnight Kitchen' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Ordinary List' })).not.toBeInTheDocument();

    fireEvent.change(select, { target: { value: 'existing:midnight-kitchen' } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ mode: 'existing' }));

    fireEvent.change(select, { target: { value: 'new' } });
    expect(onChange).toHaveBeenCalledWith({ mode: 'new', name: '' });

    rerender(
      <I18nextProvider i18n={i18n}>
        <SeriesPickerField value={{ mode: 'new', name: '' }} onChange={onChange} />
      </I18nextProvider>,
    );

    fireEvent.change(screen.getByPlaceholderText(/New series name/i), { target: { value: 'Skate Diaries' } });
    expect(onChange).toHaveBeenLastCalledWith({ mode: 'new', name: 'Skate Diaries' });
  });
});
