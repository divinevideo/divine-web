import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { VideoList } from '@/hooks/useVideoLists';
import { EditListDialog } from './EditListDialog';

const mockUpdateList = vi.fn();

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => open ? <div>{children}</div> : null,
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  DialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}));

vi.mock('@/hooks/useVideoLists', () => ({
  useCreateVideoList: () => ({ mutateAsync: mockUpdateList, isPending: false }),
}));

vi.mock('@/hooks/useToast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

const OWNER = 'a'.repeat(64);
const COLLABORATOR = 'b'.repeat(64);

function buildList(overrides: Partial<VideoList> = {}): VideoList {
  return {
    id: 'summer-loops',
    name: 'Summer loops',
    description: 'The best of the season',
    pubkey: OWNER,
    createdAt: 1,
    members: [],
    memberCount: 0,
    videoCoordinates: [],
    public: true,
    sourceTags: [],
    ...overrides,
  };
}

describe('EditListDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUpdateList.mockResolvedValue(undefined);
  });

  it('offers no way to make a list collaborative, even one that already is', () => {
    render(
      <EditListDialog
        open
        onClose={vi.fn()}
        list={buildList({ isCollaborative: true, allowedCollaborators: [COLLABORATOR] })}
      />,
    );

    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(screen.queryByText(/collaborative/i)).not.toBeInTheDocument();
  });

  it('keeps the collaborators of a list it renames', async () => {
    render(
      <EditListDialog
        open
        onClose={vi.fn()}
        list={buildList({ isCollaborative: true, allowedCollaborators: [COLLABORATOR] })}
      />,
    );

    fireEvent.change(screen.getByLabelText('editListDialog.nameLabel'), {
      target: { value: 'Summer loops Two' },
    });
    fireEvent.click(screen.getByRole('button', { name: /editListDialog\.saveButton/ }));

    await waitFor(() => expect(mockUpdateList).toHaveBeenCalledTimes(1));
    expect(mockUpdateList).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Summer loops Two',
      isCollaborative: true,
      allowedCollaborators: [COLLABORATOR],
    }));
  });

  it('hides the image editor for a series with a chosen cover and drops a stale image on save', async () => {
    const cover = `34236:${OWNER}:episode`;
    const image = 'https://example.com/old.jpg';
    const list = buildList({
      image,
      thumbnailEventId: cover,
      members: [{ type: 'a', value: cover }],
      videoCoordinates: [cover],
      sourceTags: [['series', 'true'], ['thumbnail', cover]],
    });
    render(<EditListDialog open onClose={vi.fn()} list={list} />);

    expect(screen.queryByLabelText('editListDialog.imageLabel')).not.toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /editListDialog\.saveButton/ }));
    await waitFor(() => expect(mockUpdateList).toHaveBeenCalledWith(expect.objectContaining({
      image: undefined,
      thumbnailEventId: cover,
    })));
  });

  it('keeps the image editor when a series has no valid chosen cover', () => {
    render(<EditListDialog open onClose={vi.fn()} list={buildList({
      sourceTags: [['series', 'true']],
      thumbnailEventId: `34236:${OWNER}:removed`,
    })} />);
    expect(screen.getByLabelText('editListDialog.imageLabel')).toBeInTheDocument();
  });

  it('keeps the image editor for a series whose first episode only stands in as its cover', async () => {
    const first = `34236:${OWNER}:episode-1`;
    render(<EditListDialog open onClose={vi.fn()} list={buildList({
      members: [{ type: 'a', value: first }],
      videoCoordinates: [first],
      sourceTags: [['series', 'true']],
    })} />);

    const image = 'https://example.com/new.jpg';
    fireEvent.change(screen.getByLabelText('editListDialog.imageLabel'), { target: { value: image } });
    fireEvent.click(screen.getByRole('button', { name: /editListDialog\.saveButton/ }));
    await waitFor(() => expect(mockUpdateList).toHaveBeenCalledWith(expect.objectContaining({ image })));
  });

  it('adds no collaborators to a list that has none', async () => {
    render(<EditListDialog open onClose={vi.fn()} list={buildList()} />);

    fireEvent.click(screen.getByRole('button', { name: /editListDialog\.saveButton/ }));

    await waitFor(() => expect(mockUpdateList).toHaveBeenCalledTimes(1));
    const [saved] = mockUpdateList.mock.calls[0];
    expect(saved.isCollaborative).toBeFalsy();
    expect(saved.allowedCollaborators).toBeUndefined();
  });

  it('offers no way to remove collaborators from a list that has none', () => {
    render(<EditListDialog open onClose={vi.fn()} list={buildList()} />);

    expect(screen.queryByText('editListDialog.collaboratorsLabel')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'editListDialog.removeCollaboratorsButton' }),
    ).not.toBeInTheDocument();
  });

  it('removes the collaborators of a list when the owner asks to', async () => {
    render(
      <EditListDialog
        open
        onClose={vi.fn()}
        list={buildList({ isCollaborative: true, allowedCollaborators: [COLLABORATOR] })}
      />,
    );

    expect(screen.getByText('editListDialog.collaboratorsHelp')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'editListDialog.removeCollaboratorsButton' }));
    expect(screen.getByText('editListDialog.collaboratorsRemovedHelp')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /editListDialog\.saveButton/ }));

    await waitFor(() => expect(mockUpdateList).toHaveBeenCalledTimes(1));
    expect(mockUpdateList).toHaveBeenCalledWith(expect.objectContaining({
      isCollaborative: false,
      allowedCollaborators: [],
    }));
  });

  it('keeps the collaborators when the owner changes their mind', async () => {
    render(
      <EditListDialog
        open
        onClose={vi.fn()}
        list={buildList({ isCollaborative: true, allowedCollaborators: [COLLABORATOR] })}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'editListDialog.removeCollaboratorsButton' }));
    fireEvent.click(screen.getByRole('button', { name: 'editListDialog.keepCollaboratorsButton' }));
    fireEvent.click(screen.getByRole('button', { name: /editListDialog\.saveButton/ }));

    await waitFor(() => expect(mockUpdateList).toHaveBeenCalledTimes(1));
    expect(mockUpdateList).toHaveBeenCalledWith(expect.objectContaining({
      isCollaborative: true,
      allowedCollaborators: [COLLABORATOR],
    }));
  });
});
