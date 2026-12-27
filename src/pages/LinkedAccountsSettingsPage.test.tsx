// ABOUTME: Regression tests for the Discord and YouTube link-up flows on the Linked Accounts page
// ABOUTME: Pins that the typed handle, not the pasted URL or video id, lands in the NIP-39 identity slot

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { nip19 } from 'nostr-tools';
import { MemoryRouter } from 'react-router-dom';
import LinkedAccountsSettingsPage from './LinkedAccountsSettingsPage';

const { mockAdd, mockRemove, mockToast, state } = vi.hoisted(() => ({
  mockAdd: vi.fn().mockResolvedValue({ event: {}, signIn: null }),
  mockRemove: vi.fn(),
  mockToast: vi.fn(),
  state: {
    identities: [] as unknown[],
    metadata: undefined as { nip05: string } | undefined,
    nip05State: 'idle',
    pubkey: '0'.repeat(64),
    adding: false,
    removing: false,
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

// A login server other than production, so a typed-in address would show
vi.mock('@/lib/divineLoginOrigin', () => ({ DIVINE_LOGIN_ORIGIN: 'https://login.example' }));

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: { pubkey: state.pubkey }, metadata: state.metadata }),
}));

vi.mock('@/hooks/useNip05Validation', () => ({
  // Answers only for the signed-in key, as the real check does.
  useNip05Validation: (nip05: string | undefined, pubkey: string) => ({
    state: nip05 && pubkey === state.pubkey ? state.nip05State : 'idle',
  }),
}));

vi.mock('@/hooks/useToast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

vi.mock('@/hooks/usePublishIdentity', () => ({
  useAddIdentity: () => ({ mutateAsync: mockAdd, isPending: state.adding }),
  useRemoveIdentity: () => ({ mutateAsync: mockRemove, isPending: state.removing }),
}));

vi.mock('@/hooks/useExternalIdentities', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/hooks/useExternalIdentities')>();
  return {
    ...actual,
    useExternalIdentities: () => ({ data: state.identities, isLoading: false }),
    verifyIdentityClaim: vi.fn().mockResolvedValue({ verified: true }),
  };
});

const GIST_PLACEHOLDER = 'https://gist.github.com/you/abc123';
const MESSAGE_LINK =
  'https://discord.com/channels/1234567890123456789/9876543210987654321/1111222233334444555';

function renderPage() {
  return render(
    <MemoryRouter>
      <LinkedAccountsSettingsPage />
    </MemoryRouter>,
  );
}

async function selectDiscord(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByText('Discord'));
}

// Every test starts with no linked accounts unless it sets some.
beforeEach(() => {
  // jsdom has no scrollIntoView; Edit scrolls the form into view 100ms later.
  Element.prototype.scrollIntoView = vi.fn();
  state.identities = [];
  state.metadata = undefined;
  state.nip05State = 'idle';
  state.pubkey = '0'.repeat(64);
  state.adding = false;
  state.removing = false;
  mockAdd.mockClear();
  mockRemove.mockReset();
  mockToast.mockClear();
});

describe('LinkedAccountsSettingsPage Discord flow', () => {
  it('publishes the typed username, not the pasted link, as the identity', async () => {
    const user = userEvent.setup();
    renderPage();
    await selectDiscord(user);

    await user.type(
      screen.getByPlaceholderText('linkedAccountsSettings.discordUsernamePlaceholder'),
      'alice',
    );
    await user.type(
      screen.getByPlaceholderText('https://discord.com/channels/.../.../...'),
      MESSAGE_LINK,
    );
    await user.click(screen.getByRole('button', { name: /linkedAccountsSettings.linkAccountButton/i }));

    await waitFor(() => expect(mockAdd).toHaveBeenCalledTimes(1));
    expect(mockAdd).toHaveBeenCalledWith({
      platform: 'discord',
      identity: 'alice',
      proof: MESSAGE_LINK,
    });
  });

  it('will not publish a Discord link without a username', async () => {
    const user = userEvent.setup();
    renderPage();
    await selectDiscord(user);

    await user.type(
      screen.getByPlaceholderText('https://discord.com/channels/.../.../...'),
      MESSAGE_LINK,
    );

    // The old fallback put the whole message URL in the identity slot, which
    // published an unverifiable NIP-39 tag before verification even ran.
    expect(
      screen.getByRole('button', { name: /linkedAccountsSettings.linkAccountButton/i }),
    ).toBeDisabled();
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it('refuses a proof that is not a message link', async () => {
    const user = userEvent.setup();
    renderPage();
    await selectDiscord(user);

    await user.type(
      screen.getByPlaceholderText('linkedAccountsSettings.discordUsernamePlaceholder'),
      'alice',
    );
    await user.type(
      screen.getByPlaceholderText('https://discord.com/channels/.../.../...'),
      'https://discord.gg/AbCdEf',
    );
    await user.click(screen.getByRole('button', { name: /linkedAccountsSettings.linkAccountButton/i }));

    expect(mockAdd).not.toHaveBeenCalled();
  });
});

const VIDEO_LINK = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
const CHANNEL_ID = 'UC_x5XG1OV2P6uZZ5FSM9Ttw';

async function selectYouTube(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByText('YouTube'));
}

function channelField() {
  return screen.getByPlaceholderText('linkedAccountsSettings.youtubeChannelPlaceholder');
}

function linkButton() {
  return screen.getByRole('button', { name: /linkedAccountsSettings.linkAccountButton/i });
}

describe('LinkedAccountsSettingsPage YouTube flow', () => {
  function existingYouTube(identity: string, proof: string) {
    state.identities = [{
      platform: 'youtube',
      identity,
      proof,
      profileUrl: '',
      proofUrl: '',
    }];
  }

  async function editFirst(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByTitle('linkedAccountsSettings.editTooltip'));
  }

  it('asks for the channel again when editing an entry that saved the video id as the channel', async () => {
    // The old fallback published the video id in both slots.
    existingYouTube('dQw4w9WgXcQ', 'dQw4w9WgXcQ');
    const user = userEvent.setup();
    renderPage();
    await editFirst(user);

    expect(channelField()).toHaveValue('');
    expect(screen.getByRole('button', { name: /linkedAccountsSettings.updateAccountButton/i })).toBeDisabled();
  });

  it('shows an older entry in the spelling it will be saved in when editing', async () => {
    existingYouTube(`channel/${CHANNEL_ID}`, 'dQw4w9WgXcQ');
    const user = userEvent.setup();
    renderPage();
    await editFirst(user);

    expect(channelField()).toHaveValue(CHANNEL_ID);
  });

  it('replaces the edited entry when an update changes its channel', async () => {
    existingYouTube('dQw4w9WgXcQ', 'dQw4w9WgXcQ');
    const user = userEvent.setup();
    renderPage();
    await editFirst(user);

    await user.type(channelField(), 'alice');
    await user.click(screen.getByRole('button', { name: /linkedAccountsSettings.updateAccountButton/i }));

    await waitFor(() => expect(mockAdd).toHaveBeenCalledTimes(1));
    expect(mockAdd).toHaveBeenCalledWith({
      platform: 'youtube',
      identity: '@alice',
      proof: 'dQw4w9WgXcQ',
      replaces: { platform: 'youtube', identity: 'dQw4w9WgXcQ' },
    });
  });

  it('warns when the replaced account\'s sign-in record could not be cleared, and keeps the update', async () => {
    existingYouTube('dQw4w9WgXcQ', 'dQw4w9WgXcQ');
    mockAdd.mockResolvedValueOnce({ event: {}, signIn: { revoked: false, code: 'unlink_claim_listed' } });
    const user = userEvent.setup();
    renderPage();
    await editFirst(user);

    await user.type(channelField(), 'alice');
    await user.click(screen.getByRole('button', { name: /linkedAccountsSettings.updateAccountButton/i }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith({
      title: 'linkedAccountsSettings.toastUpdatedTitle',
      description: 'linkedAccountsSettings.toastSignInNotCleared',
    }));
    expect(mockToast).toHaveBeenCalledTimes(1);
  });

  it('confirms the update as usual when the replaced account\'s sign-in record was cleared', async () => {
    existingYouTube('dQw4w9WgXcQ', 'dQw4w9WgXcQ');
    mockAdd.mockResolvedValueOnce({ event: {}, signIn: { revoked: true } });
    const user = userEvent.setup();
    renderPage();
    await editFirst(user);

    await user.type(channelField(), 'alice');
    await user.click(screen.getByRole('button', { name: /linkedAccountsSettings.updateAccountButton/i }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({
      title: 'linkedAccountsSettings.toastVerifiedTitle',
    })));
  });

  it('publishes what the channel field shows, even after a channel link was pasted', async () => {
    const user = userEvent.setup();
    renderPage();
    await selectYouTube(user);

    const proofField = screen.getByPlaceholderText(VIDEO_LINK);
    await user.type(proofField, 'https://www.youtube.com/@alice');
    expect(channelField()).toHaveValue('@alice');
    await user.clear(channelField());
    await user.type(channelField(), '@bob');
    await user.click(linkButton());

    await waitFor(() => expect(mockAdd).toHaveBeenCalledTimes(1));
    expect(mockAdd).toHaveBeenCalledWith(expect.objectContaining({ identity: '@bob' }));
  });

  it('publishes the typed handle with its @, not the video id', async () => {
    const user = userEvent.setup();
    renderPage();
    await selectYouTube(user);

    await user.type(channelField(), 'alice');
    await user.type(screen.getByPlaceholderText(VIDEO_LINK), VIDEO_LINK);
    await user.click(linkButton());

    await waitFor(() => expect(mockAdd).toHaveBeenCalledTimes(1));
    expect(mockAdd).toHaveBeenCalledWith({
      platform: 'youtube',
      identity: '@alice',
      proof: 'dQw4w9WgXcQ',
    });
  });

  it('publishes a typed channel id as it is', async () => {
    const user = userEvent.setup();
    renderPage();
    await selectYouTube(user);

    await user.type(channelField(), CHANNEL_ID);
    await user.type(screen.getByPlaceholderText(VIDEO_LINK), VIDEO_LINK);
    await user.click(linkButton());

    await waitFor(() => expect(mockAdd).toHaveBeenCalledTimes(1));
    expect(mockAdd).toHaveBeenCalledWith({
      platform: 'youtube',
      identity: CHANNEL_ID,
      proof: 'dQw4w9WgXcQ',
    });
  });

  it('will not publish a video link without a channel', async () => {
    const user = userEvent.setup();
    renderPage();
    await selectYouTube(user);

    await user.type(screen.getByPlaceholderText(VIDEO_LINK), VIDEO_LINK);

    // The old fallback published the video id as the channel, a NIP-39 tag
    // the verifier could never match.
    expect(linkButton()).toBeDisabled();
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it('refuses a channel the verifier does not accept', async () => {
    const user = userEvent.setup();
    renderPage();
    await selectYouTube(user);

    await user.type(channelField(), 'https://www.youtube.com/c/alice');
    await user.type(screen.getByPlaceholderText(VIDEO_LINK), VIDEO_LINK);
    await user.click(linkButton());

    expect(mockAdd).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({
      description: 'linkedAccountsSettings.toastInvalidYouTubeChannel',
    }));
  });

  it('fills the channel from a pasted channel link, tidied', async () => {
    const user = userEvent.setup();
    renderPage();
    await selectYouTube(user);

    await user.type(screen.getByPlaceholderText(VIDEO_LINK), `https://www.youtube.com/channel/${CHANNEL_ID}`);

    expect(channelField()).toHaveValue(CHANNEL_ID);
  });
});

describe('LinkedAccountsSettingsPage accounts named by their proof link', () => {

  it('publishes the account a pasted link names', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.type(screen.getByPlaceholderText(GIST_PLACEHOLDER), 'https://gist.github.com/alice/0a1b2c');
    await user.click(linkButton());

    await waitFor(() => expect(mockAdd).toHaveBeenCalledWith({ platform: 'github', identity: 'alice', proof: '0a1b2c' }));
  });

  it('asks for a link instead of publishing a bare proof id as the account', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.type(screen.getByPlaceholderText(GIST_PLACEHOLDER), '0a1b2c');
    await user.click(linkButton());

    expect(mockAdd).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({
      description: 'linkedAccountsSettings.toastCannotDetermineUsername',
    }));
  });

  it('takes the Telegram channel from a message path', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByText('Telegram'));

    await user.type(screen.getByPlaceholderText('https://t.me/channelname/123'), 'alicechannel/42');
    await user.click(linkButton());

    await waitFor(() => expect(mockAdd).toHaveBeenCalledWith({
      platform: 'telegram', identity: 'alicechannel', proof: 'alicechannel/42',
    }));
  });

  describe('editing a Telegram account proven by a post in a group', () => {
    const saved = { platform: 'telegram', identity: 'alice', proof: 'somegroup/42', profileUrl: '', proofUrl: '' };
    const replaces = { platform: 'telegram', identity: 'alice' };

    async function startEdit(user: ReturnType<typeof userEvent.setup>) {
      state.identities = [saved];
      renderPage();
      await user.click(screen.getByTitle('linkedAccountsSettings.editTooltip'));
      return screen.getByPlaceholderText('https://t.me/channelname/123');
    }
    const update = () => screen.getByRole('button', { name: /linkedAccountsSettings.updateAccountButton/i });

    it('keeps the account when nothing changed', async () => {
      const user = userEvent.setup();
      await startEdit(user);
      await user.click(update());

      await waitFor(() => expect(mockAdd).toHaveBeenCalledWith({
        platform: 'telegram', identity: 'alice', proof: 'somegroup/42', replaces,
      }));
    });

    it('keeps the account when a new message path is typed', async () => {
      const user = userEvent.setup();
      const proofField = await startEdit(user);
      await user.clear(proofField);
      await user.type(proofField, 'othergroup/7');
      expect(screen.getByText('alice', { selector: '.text-green-600 span' })).toBeInTheDocument();
      await user.click(update());

      await waitFor(() => expect(mockAdd).toHaveBeenCalledWith({
        platform: 'telegram', identity: 'alice', proof: 'othergroup/7', replaces,
      }));
    });

    it('keeps the account when a t.me message link is pasted', async () => {
      const user = userEvent.setup();
      const proofField = await startEdit(user);
      await user.clear(proofField);
      await user.type(proofField, 'https://t.me/othergroup/7');
      expect(screen.getByText('alice', { selector: '.text-green-600 span' })).toBeInTheDocument();
      await user.click(update());

      await waitFor(() => expect(mockAdd).toHaveBeenCalledWith({
        platform: 'telegram', identity: 'alice', proof: 'othergroup/7', replaces,
      }));
    });

    it('keeps the account when a t.me link names only a channel', async () => {
      const user = userEvent.setup();
      const proofField = await startEdit(user);
      await user.clear(proofField);
      await user.type(proofField, 'https://t.me/somegroup');
      await user.click(update());

      await waitFor(() => expect(mockAdd).toHaveBeenCalledWith({
        platform: 'telegram', identity: 'alice', proof: 'somegroup', replaces,
      }));
    });
  });

  it.each([
    ['Twitter / X', 'postOnTwitter'],
    ['Bluesky', 'postOnBluesky'],
  ])('keeps the %s composer and preview in sync with or without an invitation', async (label, action) => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByText(label));
    const npub = nip19.npubEncode('0'.repeat(64));
    const proof = 'My Divine public key is ' + npub;
    const post = "I'm on Divine, bringing back six-second loops made by real people.\n\n"
      + 'https://divine.video/profile/' + npub + '\n\n' + proof;
    const composer = () => new URL(
      screen.getByRole<HTMLAnchorElement>('link', { name: 'linkedAccountsSettings.' + action }).href,
    ).searchParams.get('text');

    expect(post.length).toBeLessThanOrEqual(280);
    expect(screen.getByText(/I'm on Divine/).textContent).toBe(post);
    expect(composer()).toBe(post);
    await user.click(screen.getByRole('checkbox', { name: 'linkedAccountsSettings.includeInvite' }));
    expect(screen.getByText(proof)).toBeInTheDocument();
    expect(composer()).toBe(proof);
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it('does not take the "i" in an x.com/i/status link for an account', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByText('Twitter / X'));

    await user.type(screen.getByPlaceholderText('https://x.com/you/status/123456789'), 'https://x.com/i/status/123');
    await user.click(linkButton());

    expect(mockAdd).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({
      description: 'linkedAccountsSettings.toastCannotDetermineUsername',
    }));
  });

  it('offers no edit for a platform Divine cannot check, only removal', () => {
    state.identities = [{ platform: 'reddit', identity: 'alice', proof: 'abc', profileUrl: '', proofUrl: '' }];
    renderPage();

    expect(screen.queryByTitle('linkedAccountsSettings.editTooltip')).not.toBeInTheDocument();
    expect(screen.getByTitle('linkedAccountsSettings.removeTooltip')).toBeInTheDocument();
  });

  it('keeps the saved account when an edit changes only the proof id', async () => {
    const user = userEvent.setup();
    state.identities = [{ platform: 'github', identity: 'alice', proof: 'old', profileUrl: '', proofUrl: '' }];
    renderPage();

    await user.click(screen.getByTitle('linkedAccountsSettings.editTooltip'));
    const proofField = screen.getByPlaceholderText(GIST_PLACEHOLDER);
    await user.clear(proofField);
    await user.type(proofField, '0a1b2c');
    await user.click(screen.getByRole('button', { name: /linkedAccountsSettings.updateAccountButton/i }));

    await waitFor(() => expect(mockAdd).toHaveBeenCalledWith({
      platform: 'github', identity: 'alice', proof: '0a1b2c', replaces: { platform: 'github', identity: 'alice' },
    }));
  });

  it('says the proof did not check out instead of reporting a failed publish', async () => {
    const user = userEvent.setup();
    state.identities = [{ platform: 'github', identity: 'alice', proof: 'old', profileUrl: '', proofUrl: '' }];
    renderPage();

    await user.click(screen.getByTitle('linkedAccountsSettings.editTooltip'));
    const proofField = screen.getByPlaceholderText(GIST_PLACEHOLDER);
    await user.clear(proofField);
    // The post's text pasted in place of its link; the verifier refuses the apostrophe
    await user.type(proofField, "I'm on divine.video, find me at: https://divine.video");
    await user.click(screen.getByRole('button', { name: /linkedAccountsSettings.updateAccountButton/i }));

    expect(mockAdd).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({
      description: 'linkedAccountsSettings.toastProofRejected',
    }));
  });

  it('asks for the post link when the saved account is malformed', async () => {
    const user = userEvent.setup();
    // An older page saved proof text as the account (#825)
    const malformed = 'Verifying that I control this key';
    state.identities = [{ platform: 'bluesky', identity: malformed, proof: '', profileUrl: '', proofUrl: '' }];
    renderPage();

    await user.click(screen.getByTitle('linkedAccountsSettings.editTooltip'));
    expect(screen.queryByText(malformed, { selector: '.text-green-600 span' })).not.toBeInTheDocument();
    await user.type(screen.getByPlaceholderText('https://bsky.app/profile/you/post/abc123'), '3kabc');
    await user.click(screen.getByRole('button', { name: /linkedAccountsSettings.updateAccountButton/i }));

    expect(mockAdd).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({
      description: 'linkedAccountsSettings.toastCannotDetermineUsername',
    }));
  });
});

const BLUESKY_ROW = {
  platform: 'bluesky',
  identity: 'alice.bsky.social',
  proof: 'oauth',
  profileUrl: '',
  proofUrl: '',
};

describe('LinkedAccountsSettingsPage proof post', () => {
  const npub = nip19.npubEncode('0'.repeat(64));
  const statement = `My Divine public key is ${npub}`;
  const invitation = () => screen.getByRole('checkbox', { name: 'linkedAccountsSettings.includeInvite' });
  const preview = () => screen.getByText(/My Divine public key is/);

  it('copies the text on show, and stops saying "Copied" once that text changes', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole('button', { name: 'linkedAccountsSettings.copy' }));
    expect(await navigator.clipboard.readText()).toBe(preview().textContent);
    expect(await navigator.clipboard.readText()).toContain("I'm on Divine");
    expect(screen.getByRole('button', { name: 'linkedAccountsSettings.copied' })).toBeInTheDocument();

    // The clipboard still holds the invitation the person just left out.
    await user.click(invitation());
    await user.click(screen.getByRole('button', { name: 'linkedAccountsSettings.copy' }));
    expect(await navigator.clipboard.readText()).toBe(statement);
  });

  it('says "Copied" for two seconds after the latest copy', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
      renderPage();

      await user.click(screen.getByRole('button', { name: 'linkedAccountsSettings.copy' }));
      await pass(1500);
      await user.click(invitation());
      await user.click(screen.getByRole('button', { name: 'linkedAccountsSettings.copy' }));

      // The first copy's two seconds end here, and must not cut the second short.
      await pass(1000);
      expect(screen.getByRole('button', { name: 'linkedAccountsSettings.copied' })).toBeInTheDocument();
      await pass(1500);
      expect(screen.getByRole('button', { name: 'linkedAccountsSettings.copy' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the focus on Copy when the text changes under it', () => {
    state.metadata = { nip05: '_@alice.divine.video' };
    state.nip05State = 'loading';
    const { rerender } = renderPage();
    const copy = screen.getByRole('button', { name: 'linkedAccountsSettings.copy' });
    copy.focus();

    state.nip05State = 'valid';
    rerender(<MemoryRouter><LinkedAccountsSettingsPage /></MemoryRouter>);
    expect(preview().textContent).toContain('https://alice.divine.video');
    expect(copy).toHaveFocus();
  });

  it('keeps the English post left to right on right-to-left pages', () => {
    renderPage();
    expect(preview()).toHaveAttribute('dir', 'ltr');
  });

  it("links the creator's confirmed Divine address in the preview and the composer", async () => {
    state.metadata = { nip05: '_@alice.divine.video' };
    state.nip05State = 'valid';
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByText('Bluesky'));

    const composer = screen.getByRole<HTMLAnchorElement>('link', { name: 'linkedAccountsSettings.postOnBluesky' });
    expect(preview().textContent).toContain(`\n\nhttps://alice.divine.video\n\n${statement}`);
    expect(new URL(composer.href).searchParams.get('text')).toBe(preview().textContent);
  });

  it('keeps a confirmed Divine address once the check goes stale, until the name is refused', () => {
    state.metadata = { nip05: '_@alice.divine.video' };
    state.nip05State = 'valid';
    const { rerender } = renderPage();
    const answer = (nip05State: string) => {
      state.nip05State = nip05State;
      rerender(<MemoryRouter><LinkedAccountsSettingsPage /></MemoryRouter>);
    };

    // A lookup stops counting as valid after five minutes, and nothing repeats it.
    answer('idle');
    expect(preview().textContent).toContain('https://alice.divine.video');

    answer('invalid');
    expect(preview().textContent).not.toContain('alice');
    answer('idle');
    expect(preview().textContent).not.toContain('alice');
  });

  it('does not carry a confirmation over to another name', () => {
    state.metadata = { nip05: '_@alice.divine.video' };
    state.nip05State = 'valid';
    const { rerender } = renderPage();

    state.metadata = { nip05: '_@bob.divine.video' };
    state.nip05State = 'loading';
    rerender(<MemoryRouter><LinkedAccountsSettingsPage /></MemoryRouter>);
    expect(preview().textContent).toContain(`https://divine.video/profile/${npub}`);
  });

  it('does not carry a confirmation over to another account claiming the same name', () => {
    state.metadata = { nip05: '_@alice.divine.video' };
    state.nip05State = 'valid';
    const { rerender } = renderPage();

    state.pubkey = 'f'.repeat(64);
    state.nip05State = 'idle';
    rerender(<MemoryRouter><LinkedAccountsSettingsPage /></MemoryRouter>);
    expect(preview().textContent).toContain(`https://divine.video/profile/${nip19.npubEncode(state.pubkey)}`);
  });

  // The name may have been released, or belong to someone else by now.
  it.each(['loading', 'invalid', 'idle'])('links the profile by its key while the Divine address is %s', (nip05State) => {
    state.metadata = { nip05: '_@alice.divine.video' };
    state.nip05State = nip05State;
    renderPage();

    expect(preview().textContent).toContain(`\n\nhttps://divine.video/profile/${npub}\n\n${statement}`);
    expect(preview().textContent).not.toContain('alice');
  });
});

it('asks for a proof link instead of offering the sign-in marker as one', async () => {
  const user = userEvent.setup();
  state.identities = [BLUESKY_ROW];
  renderPage();

  await user.click(screen.getByTitle('linkedAccountsSettings.editTooltip'));

  expect(screen.getByPlaceholderText('https://bsky.app/profile/you/post/abc123')).toHaveValue('');
  expect(screen.getByRole('button', { name: /linkedAccountsSettings.updateAccountButton/i })).toBeDisabled();
});

it.each(['adding', 'removing'] as const)('holds every other change while %s, since each replaces the whole list', async (change) => {
  const user = userEvent.setup();
  state.identities = [BLUESKY_ROW, { ...BLUESKY_ROW, platform: 'github', identity: 'alice', proof: 'abc' }];
  state[change] = true;
  renderPage();

  await user.type(screen.getByPlaceholderText(GIST_PLACEHOLDER), 'https://gist.github.com/bob/0a1b2c');

  for (const button of screen.getAllByTitle('linkedAccountsSettings.removeTooltip')) expect(button).toBeDisabled();
  expect(screen.getByRole('button', { name: /linkedAccountsSettings.(linkAccountButton|publishing)/i })).toBeDisabled();
});

describe('LinkedAccountsSettingsPage unlinking', () => {
  it('warns when the sign-in record could not be cleared, and keeps the removal', async () => {
    const user = userEvent.setup();
    state.identities = [BLUESKY_ROW];
    mockRemove.mockResolvedValueOnce({ event: {}, signIn: { revoked: false, code: 'unlink_claim_listed' } });
    renderPage();

    await user.click(screen.getByTitle('linkedAccountsSettings.removeTooltip'));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith({
      title: 'linkedAccountsSettings.toastRemovedTitle',
      description: 'linkedAccountsSettings.toastSignInNotCleared',
    }));
    expect(mockToast).not.toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' }));
    expect(mockRemove).toHaveBeenCalledWith({ platform: 'bluesky', identity: 'alice.bsky.social' });
  });

  it.each([
    ['the record was cleared', { revoked: true }],
    ['the platform has no sign-in', null],
  ])('confirms a plain unlink when %s', async (_label, signIn) => {
    const user = userEvent.setup();
    state.identities = [BLUESKY_ROW];
    mockRemove.mockResolvedValueOnce({ event: {}, signIn });
    renderPage();

    await user.click(screen.getByTitle('linkedAccountsSettings.removeTooltip'));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith({
      title: 'linkedAccountsSettings.toastRemovedTitle',
      description: 'linkedAccountsSettings.toastAccountUnlinked',
    }));
  });
});

describe('Connected accounts', () => {
  it('opens each service separately without modifying a profile or offering Instagram proof posts', () => {
    renderPage();
    for (const [action, url] of [
      ['crosspost', 'https://crossposter.divine.video/'],
      ['confirm', 'https://verifier.divine.video/'],
      ['login', 'https://login.example/settings/security'],
    ]) {
      expect(screen.getByText(`linkedAccountsSettings.${action}Title`).closest('a')?.href).toBe(url);
    }
    expect(screen.queryByText('Instagram')).toBeNull();
    expect(mockAdd).not.toHaveBeenCalled();
    expect(mockRemove).not.toHaveBeenCalled();
  });

  it('lets an Instagram account be unlinked but not edited, since it has no proof post', async () => {
    const user = userEvent.setup();
    state.identities = [{ platform: 'instagram', identity: 'example', proof: 'oauth', profileUrl: '', proofUrl: '' }];
    mockRemove.mockResolvedValueOnce({ event: {}, signIn: { revoked: true } });
    renderPage();

    expect(screen.getByText('Instagram')).toBeInTheDocument();
    expect(screen.queryByTitle('linkedAccountsSettings.editTooltip')).not.toBeInTheDocument();
    await user.click(screen.getByTitle('linkedAccountsSettings.removeTooltip'));

    expect(mockRemove).toHaveBeenCalledWith({ platform: 'instagram', identity: 'example' });
  });
});
