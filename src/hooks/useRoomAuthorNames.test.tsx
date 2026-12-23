import { type PropsWithChildren } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import { describe, expect, it, vi } from 'vitest';
import { CommunityRelay } from '@/lib/chat/communityRelay';
import { messageRumor } from '@/lib/chat/protocol';
import { useRoomAuthorNames } from './useRoomAuthorNames';

vi.mock('./useBatchedAuthors', () => ({ useBatchedAuthors: () => ({ data: undefined }) }));

const key = generateSecretKey();
const author = getPublicKey(key);
const coordinate = 'a'.repeat(64);
const account = 'b'.repeat(64);
const roomUrl = 'wss://room.example';
const signer = { signEvent: async (template: Parameters<typeof finalizeEvent>[0]) => finalizeEvent(template, key) };
const messages = [messageRumor({ author, channelId: coordinate, epoch: 0, body: 'Hello', createdAt: 10, ms: 0 })];
const profile = finalizeEvent({ kind: 0, created_at: 10, tags: [], content: '{"name":"Room name"}' }, key);

function harness() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: PropsWithChildren) =>
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  return { queryClient, wrapper };
}

describe('room author names', () => {
  it('does not display an earlier account’s room profile on account switch', async () => {
    const { wrapper } = harness();
    const relay = new CommunityRelay(roomUrl, signer);
    const query = vi.spyOn(relay, 'query').mockResolvedValueOnce([profile]).mockResolvedValueOnce([]);
    const relays = [relay];
    const { result, rerender } = renderHook(
      ({ viewer }) => useRoomAuthorNames(viewer, messages, relays),
      { initialProps: { viewer: account }, wrapper },
    );
    await waitFor(() => expect(result.current(author)).toBe('Room name'));

    rerender({ viewer: 'c'.repeat(64) });
    expect(result.current(author)).not.toBe('Room name');
    await waitFor(() => expect(query).toHaveBeenCalledTimes(2));
    expect(result.current(author)).not.toBe('Room name');
  });

  it('tries the same author again after reconnecting from a failed lookup', async () => {
    const { queryClient, wrapper } = harness();
    const initial = new CommunityRelay(roomUrl, signer);
    vi.spyOn(initial, 'query').mockRejectedValueOnce(new Error('Relay unavailable'));
    const { result, rerender } = renderHook(
      ({ relays }: { relays: CommunityRelay[] | undefined }) => useRoomAuthorNames(account, messages, relays),
      { initialProps: { relays: [initial] }, wrapper },
    );
    await waitFor(() => expect(queryClient.getQueryState(['room-author-profiles', account, roomUrl, [author]])?.status).toBe('error'));

    rerender({ relays: undefined });
    const reconnected = new CommunityRelay(roomUrl, signer);
    vi.spyOn(reconnected, 'query').mockResolvedValueOnce([profile]);
    rerender({ relays: [reconnected] });
    await waitFor(() => expect(result.current(author)).toBe('Room name'));
  });

  it('keeps an app profile visible while an expanded room lookup is pending', async () => {
    const { queryClient, wrapper } = harness();
    queryClient.setQueryData(['author', author], { metadata: { name: 'App name' } });
    const relay = new CommunityRelay(roomUrl, signer);
    const query = vi.spyOn(relay, 'query').mockResolvedValueOnce([])
      .mockImplementationOnce(() => new Promise(() => {}));
    const relays = [relay];
    const { result, rerender } = renderHook(
      ({ history }) => useRoomAuthorNames(account, history, relays),
      { initialProps: { history: messages }, wrapper },
    );
    await waitFor(() => expect(query).toHaveBeenCalledTimes(1));
    expect(result.current(author)).toBe('App name');

    rerender({ history: [...messages, messageRumor({
      author: 'd'.repeat(64), channelId: coordinate, epoch: 0, body: 'Hi', createdAt: 11, ms: 0,
    })] });
    await waitFor(() => expect(query).toHaveBeenCalledTimes(2));
    expect(result.current(author)).toBe('App name');
  });
});
