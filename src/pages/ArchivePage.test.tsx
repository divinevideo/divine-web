import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PlatformStats } from '@/hooks/usePlatformStats';
import { ArchivePage } from './ArchivePage';

const mockStats = vi.hoisted(() => ({
  current: undefined as PlatformStats | undefined,
}));

vi.mock('@/hooks/usePlatformStats', () => ({
  usePlatformStats: () => ({ data: mockStats.current }),
}));

vi.mock('@/components/ZendeskWidget', () => ({
  ZendeskWidget: () => null,
}));

vi.mock('@/components/MarketingLayout', () => ({
  MarketingLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

describe('ArchivePage', () => {
  beforeEach(() => {
    mockStats.current = undefined;
  });

  it('presents the completed 125 million Vine archive restoration and links to Classics', () => {
    render(
      <MemoryRouter>
        <ArchivePage />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: '125 Million Vines, Restored' })).toBeVisible();
    expect(screen.getByText(/125 million classic Vines/i)).toBeVisible();
    expect(screen.getByRole('link', { name: /Watch Classic Vines/i })).toHaveAttribute('href', '/discovery/classics');
    expect(screen.getByRole('link', { name: /Our Authenticity Mission/i })).toHaveAttribute('href', '/authenticity');
    expect(screen.getByRole('link', { name: /Support/i })).toHaveAttribute('href', '/support');
    expect(screen.getByRole('link', { name: /DMCA/i })).toHaveAttribute('href', '/dmca');
  });

  it('credits ArchiveTeam and the Internet Archive for part of Vine without presenting them as the source of the restored set', () => {
    render(
      <MemoryRouter>
        <ArchivePage />
      </MemoryRouter>,
    );

    expect(screen.getByText(/raced to save part of Vine before the shutdown/i)).toBeVisible();
    expect(screen.getByText(/With thanks to ArchiveTeam and the Internet Archive/i)).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Bringing Vine Back' })).toBeVisible();
    expect(screen.queryByText(/importing the preserved Vine archive/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/wherever the archive captured them/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/imported those preserved archives/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Preserved by ArchiveTeam and the Internet Archive/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/could only preserve what was reachable/i)).not.toBeInTheDocument();
  });

  it('attributes Jack Dorsey’s quote and links to the Divine launch release', () => {
    render(
      <MemoryRouter>
        <ArchivePage />
      </MemoryRouter>,
    );

    expect(screen.getByText(/By bringing back Vine on a decentralized network, they are finally correcting every mistake\./)).toBeVisible();
    expect(screen.getByText(/Jack Dorsey/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Divine’s launch release' })).toHaveAttribute(
      'href',
      'https://about.divine.video/blog/divine-launches-in-app-stores/',
    );
  });

  it('shows the live indexed archive total when platform stats are positive and hides zero', () => {
    mockStats.current = { total_events: 0, total_videos: 0, vine_videos: 124552504 };
    const { rerender } = render(
      <MemoryRouter>
        <ArchivePage />
      </MemoryRouter>,
    );

    expect(
      screen.getByText(`${(124552504).toLocaleString()} classic Vines currently indexed in the Divine archive`),
    ).toBeVisible();

    mockStats.current = { total_events: 0, total_videos: 0, vine_videos: 0 };
    rerender(
      <MemoryRouter>
        <ArchivePage />
      </MemoryRouter>,
    );

    expect(screen.queryByText(/currently indexed in the Divine archive/i)).not.toBeInTheDocument();
  });
});
