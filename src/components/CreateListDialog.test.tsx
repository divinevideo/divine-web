import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CreateListDialog } from './CreateListDialog';

const mockCreateList = vi.fn();
const mockNavigate = vi.fn();

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
}));

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => open ? <div>{children}</div> : null,
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  DialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}));

vi.mock('@/hooks/useVideoLists', () => ({
  useCreateVideoList: () => ({ mutateAsync: mockCreateList, isPending: false }),
}));

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: { pubkey: 'a'.repeat(64) } }),
}));

vi.mock('@/hooks/useAppContext', () => ({
  useAppContext: () => ({
    config: {
      relayUrl: 'wss://relay.divine.video',
      relayUrls: ['wss://relay.divine.video'],
    },
  }),
}));

vi.mock('@/hooks/useToast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

describe('CreateListDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCreateList.mockResolvedValue(undefined);
  });

  it('does not offer collaborators', () => {
    render(<CreateListDialog open onClose={vi.fn()} />);

    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(screen.queryByText(/collaborative/i)).not.toBeInTheDocument();
  });

  it('creates a list without collaborators', async () => {
    render(<CreateListDialog open onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText('createListDialog.nameLabel'), {
      target: { value: 'Summer loops' },
    });
    fireEvent.click(screen.getByRole('button', { name: /createListDialog\.createButton/ }));

    await waitFor(() => expect(mockCreateList).toHaveBeenCalledTimes(1));
    const [created] = mockCreateList.mock.calls[0];
    expect(created.name).toBe('Summer loops');
    expect(created.isCollaborative).toBeFalsy();
    expect(created.allowedCollaborators).toBeUndefined();
  });
});
