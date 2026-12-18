// ABOUTME: Component tests for VideoMetadataForm 64 KB combined metadata limit

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_VIDEO_METADATA_BYTES } from '@/lib/videoMetadataLimits';
import { VideoMetadataForm } from './VideoMetadataForm';

const mockUploadVideo = vi.fn();
const mockPublishVideo = vi.fn();
const mockCreateSeries = vi.fn();
const mockAppendEpisodes = vi.fn();
const mockToast = vi.fn();
const OWNER = 'a'.repeat(64);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({
    user: { pubkey: OWNER },
  }),
}));

vi.mock('@/hooks/useVideoLists', () => ({
  useVideoLists: () => ({
    data: [],
    isLoading: false,
  }),
}));

vi.mock('@/hooks/useSeriesMutations', () => ({
  useCreateSeries: () => ({
    mutateAsync: mockCreateSeries,
    isPending: false,
  }),
  useAppendEpisodesToSeries: () => ({
    mutateAsync: mockAppendEpisodes,
    isPending: false,
  }),
}));

vi.mock('@/hooks/useVideoUpload', () => ({
  useVideoUpload: () => ({
    uploadVideo: mockUploadVideo,
    uploadProgress: 0,
    isUploading: false,
  }),
}));

vi.mock('@/hooks/usePublishVideo', () => ({
  usePublishVideo: () => ({
    mutateAsync: mockPublishVideo,
    isPending: false,
  }),
}));

vi.mock('@/hooks/useToast', () => ({
  useToast: () => ({
    toast: mockToast,
  }),
}));

describe('VideoMetadataForm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(HTMLMediaElement.prototype, 'play', {
      configurable: true,
      value: vi.fn().mockResolvedValue(undefined),
    });
  });

  function renderForm() {
    return render(
      <VideoMetadataForm
        segments={[{ blob: new Blob(['video']), blobUrl: 'blob:test' }]}
        onCancel={vi.fn()}
        onPublished={vi.fn()}
      />,
    );
  }

  it('does not impose 100/500 character maxLength caps on title or description', () => {
    renderForm();

    const titleInput = screen.getByLabelText('videoMetadataForm.titleLabel') as HTMLInputElement;
    const descriptionInput = screen.getByLabelText(
      'videoMetadataForm.descriptionLabel',
    ) as HTMLTextAreaElement;

    expect(titleInput.hasAttribute('maxlength')).toBe(false);
    expect(descriptionInput.hasAttribute('maxlength')).toBe(false);

    const longTitle = 'T'.repeat(250);
    const longDescription = 'D'.repeat(2_500);
    fireEvent.change(titleInput, { target: { value: longTitle } });
    fireEvent.change(descriptionInput, { target: { value: longDescription } });

    expect(titleInput.value).toBe(longTitle);
    expect(descriptionInput.value).toBe(longDescription);
    expect(screen.queryByRole('alert')).toBeNull();

    const publishButton = screen.getByRole('button', {
      name: 'videoMetadataForm.publishButton',
    }) as HTMLButtonElement;
    expect(publishButton.disabled).toBe(false);
  });

  it('shows a warning and disables publishing when combined metadata exceeds 64 KB', () => {
    renderForm();

    const titleInput = screen.getByLabelText('videoMetadataForm.titleLabel');
    const descriptionInput = screen.getByLabelText('videoMetadataForm.descriptionLabel');
    const publishButton = screen.getByRole('button', {
      name: 'videoMetadataForm.publishButton',
    }) as HTMLButtonElement;

    fireEvent.change(titleInput, { target: { value: 'My loop' } });
    fireEvent.change(descriptionInput, {
      target: { value: 'x'.repeat(MAX_VIDEO_METADATA_BYTES) },
    });

    expect(screen.getByRole('alert').textContent).toContain(
      'videoMetadataForm.metadataLimitWarning',
    );
    expect(publishButton.disabled).toBe(true);

    // Trimming back within 64 KB clears the warning and re-enables publishing
    fireEvent.change(descriptionInput, {
      target: { value: 'x'.repeat(2_000) },
    });

    expect(screen.queryByRole('alert')).toBeNull();
    expect(publishButton.disabled).toBe(false);
  });

  it('publishes the trimmed description that the 64 KB budget measured', async () => {
    mockUploadVideo.mockResolvedValue({ url: 'https://example.com/v.mp4', duration: 6000 });
    mockPublishVideo.mockResolvedValue({});
    renderForm();

    fireEvent.change(screen.getByLabelText('videoMetadataForm.titleLabel'), {
      target: { value: 'My loop' },
    });
    fireEvent.change(screen.getByLabelText('videoMetadataForm.descriptionLabel'), {
      target: { value: '  hello world \n' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'videoMetadataForm.publishButton' }));

    await waitFor(() => expect(mockPublishVideo).toHaveBeenCalledTimes(1));
    expect(mockPublishVideo.mock.calls[0][0].content).toBe('hello world');
  });

  it('aborts video upload and publish when creating a new series fails on relays', async () => {
    mockCreateSeries.mockRejectedValueOnce(new Error('relay rejected'));
    renderForm();

    fireEvent.change(screen.getByLabelText('videoMetadataForm.titleLabel'), {
      target: { value: 'Episode 1' },
    });
    fireEvent.change(screen.getByLabelText('series.partOfSeriesLabel'), {
      target: { value: 'new' },
    });
    fireEvent.change(screen.getByPlaceholderText('series.newSeriesNamePlaceholder'), {
      target: { value: 'Midnight Kitchen' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'videoMetadataForm.publishButton' }));

    await waitFor(() => expect(mockCreateSeries).toHaveBeenCalledWith({ name: 'Midnight Kitchen' }));
    expect(mockUploadVideo).not.toHaveBeenCalled();
    expect(mockPublishVideo).not.toHaveBeenCalled();
    expect(mockAppendEpisodes).not.toHaveBeenCalled();
  });

  it('creates the new series, publishes the video with seriesCoordinate, and appends the episode', async () => {
    mockCreateSeries.mockResolvedValueOnce({
      id: 'series-1',
      name: 'Midnight Kitchen',
      pubkey: OWNER,
      createdAt: 100,
      members: [],
      memberCount: 0,
      videoCoordinates: [],
      public: true,
      sourceTags: [['d', 'series-1'], ['series', 'true']],
    });
    mockUploadVideo.mockResolvedValueOnce({ url: 'https://example.com/ep1.mp4', duration: 6000 });
    mockPublishVideo.mockResolvedValueOnce({});
    mockAppendEpisodes.mockResolvedValueOnce(null);

    renderForm();

    fireEvent.change(screen.getByLabelText('videoMetadataForm.titleLabel'), {
      target: { value: 'Episode 1' },
    });
    fireEvent.change(screen.getByLabelText('series.partOfSeriesLabel'), {
      target: { value: 'new' },
    });
    fireEvent.change(screen.getByPlaceholderText('series.newSeriesNamePlaceholder'), {
      target: { value: 'Midnight Kitchen' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'videoMetadataForm.publishButton' }));

    await waitFor(() => expect(mockAppendEpisodes).toHaveBeenCalledTimes(1));
    expect(mockPublishVideo).toHaveBeenCalledWith(expect.objectContaining({
      seriesCoordinate: `30005:${OWNER}:series-1`,
    }));
    expect(mockAppendEpisodes).toHaveBeenCalledWith({
      ownerPubkey: OWNER,
      listId: 'series-1',
      episodeCoordinates: [expect.stringMatching(new RegExp(`^34236:${OWNER}:`))],
      knownSeries: expect.objectContaining({ id: 'series-1', pubkey: OWNER }),
    });
  });

  it('retries only the series append without re-uploading or re-publishing when append fails after video publish', async () => {
    const createdSeries = {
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
    mockCreateSeries.mockResolvedValueOnce(createdSeries);
    mockUploadVideo.mockResolvedValueOnce({ url: 'https://example.com/ep1.mp4', duration: 6000 });
    mockPublishVideo.mockResolvedValueOnce({});
    mockAppendEpisodes
      .mockRejectedValueOnce(new Error('temporary relay error'))
      .mockResolvedValueOnce(createdSeries);

    const onPublished = vi.fn();
    render(
      <VideoMetadataForm
        segments={[{ blob: new Blob(['a']), blobUrl: 'blob:1' }]}
        onCancel={vi.fn()}
        onPublished={onPublished}
      />,
    );

    fireEvent.change(screen.getByLabelText('videoMetadataForm.titleLabel'), {
      target: { value: 'Episode 1' },
    });
    fireEvent.change(screen.getByLabelText('series.partOfSeriesLabel'), {
      target: { value: 'new' },
    });
    fireEvent.change(screen.getByPlaceholderText('series.newSeriesNamePlaceholder'), {
      target: { value: 'Midnight Kitchen' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'videoMetadataForm.publishButton' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'series.retryAttachButton' })).toBeInTheDocument());
    expect(onPublished).not.toHaveBeenCalled();

    // Retry attaching must NOT re-upload or re-publish the video.
    fireEvent.click(screen.getByRole('button', { name: 'series.retryAttachButton' }));
    await waitFor(() => expect(onPublished).toHaveBeenCalledTimes(1));

    expect(mockCreateSeries).toHaveBeenCalledTimes(1);
    expect(mockUploadVideo).toHaveBeenCalledTimes(1);
    expect(mockPublishVideo).toHaveBeenCalledTimes(1);
    expect(mockAppendEpisodes).toHaveBeenCalledTimes(2);
    expect(mockAppendEpisodes.mock.calls[1]?.[0]).toEqual(mockAppendEpisodes.mock.calls[0]?.[0]);
  });
});
