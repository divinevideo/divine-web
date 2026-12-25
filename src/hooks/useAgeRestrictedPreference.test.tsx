import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ParsedVideoData } from '@/types/video';
import * as verification from './useAdultVerification';
import { useAgeRestrictedPreference, usePlayerAgeGate } from './useAgeRestrictedPreference';

describe('useAgeRestrictedPreference', () => {
  beforeEach(() => localStorage.clear());

  it('keeps storage listeners registered across unrelated rerenders', () => {
    const { rerender } = renderHook(() => useAgeRestrictedPreference());
    const removeListener = vi.spyOn(window, 'removeEventListener');
    rerender();
    expect(removeListener).not.toHaveBeenCalled();
    removeListener.mockRestore();
  });

  it('saves the hide choice and shares it with other mounted views', async () => {
    const first = renderHook(() => useAgeRestrictedPreference());
    const second = renderHook(() => useAgeRestrictedPreference());

    act(() => first.result.current.setHideAgeRestricted(true));
    await waitFor(() => expect(second.result.current.hideAgeRestricted).toBe(true));

    first.unmount();
    second.unmount();
    const reopened = renderHook(() => useAgeRestrictedPreference());
    expect(reopened.result.current.hideAgeRestricted).toBe(true);

    act(() => reopened.result.current.setHideAgeRestricted(false));
    expect(reopened.result.current.hideAgeRestricted).toBe(false);
  });

  it('remembers an age-restricted video discovered through a media rejection', () => {
    const { result, unmount } = renderHook(() => useAgeRestrictedPreference());
    act(() => {
      result.current.markAgeRestricted('video-discovered');
      result.current.setHideAgeRestricted(true);
    });

    expect(result.current.shouldHideVideo({ id: 'video-discovered' })).toBe(true);
    expect(result.current.shouldHideVideo({ id: 'video-public' })).toBe(false);
    unmount();

    const reopened = renderHook(() => useAgeRestrictedPreference());
    expect(reopened.result.current.shouldHideVideo({ id: 'video-discovered' })).toBe(true);
  });

  it('keeps discoveries made by two media players in the same render cycle', () => {
    const first = renderHook(() => useAgeRestrictedPreference());
    const second = renderHook(() => useAgeRestrictedPreference());

    act(() => {
      first.result.current.markAgeRestricted('video-a');
      second.result.current.markAgeRestricted('video-b');
    });

    expect(first.result.current.shouldHideVideo({ id: 'video-a' })).toBe(false);
    act(() => first.result.current.setHideAgeRestricted(true));
    expect(first.result.current.shouldHideVideo({ id: 'video-a' })).toBe(true);
    expect(first.result.current.shouldHideVideo({ id: 'video-b' })).toBe(true);
  });

  it.each([21, 22])('checks old kind %i gates individually and remembers both results', async kind => {
    const original = {
      id: 'first', pubkey: 'a'.repeat(64), kind, vineId: 'same-tag', videoUrl: 'https://media.divine.video/first.mp4',
    } as ParsedVideoData;
    const other = { ...original, id: 'other', videoUrl: 'https://media.divine.video/other.mp4' };
    localStorage.setItem('discovered-age-restricted-video-ids', JSON.stringify([original.pubkey + ':' + kind + ':same-tag']));
    const probe = vi.spyOn(verification, 'checkMediaAuth').mockImplementation(async url => url === original.videoUrl
      ? { authorized: false, status: 403 } : { authorized: true, status: 200 });
    try {
      const { result } = renderHook(() => useAgeRestrictedPreference());
      act(() => result.current.setHideAgeRestricted(true));
      expect(result.current.shouldHideVideo(original)).toBe(true);
      const player = renderHook(() => usePlayerAgeGate(original));
      expect(player.result.current.discoveredAgeGate).toBe(true);
      await waitFor(() => expect(JSON.parse(localStorage.getItem('discovered-age-restricted-video-ids') ?? '[]')).toContain(original.id));
      expect(result.current.shouldHideVideo(other)).toBe(true);
      const publicPlayer = renderHook(() => usePlayerAgeGate(other));
      await waitFor(() => expect(publicPlayer.result.current.discoveredAgeGate).toBe(false));
      expect(result.current.shouldHideVideo(other)).toBe(false);
      expect(result.current.shouldHideVideo(original)).toBe(true);
      act(() => result.current.markAgeRestricted(other));
      expect(publicPlayer.result.current.discoveredAgeGate).toBe(true);
    } finally {
      probe.mockRestore();
    }
  });

  it.each([200, 403])('treats a redirected %i from another origin as inconclusive', async status => {
    const video = {
      id: 'redirect-' + status, pubkey: 'a'.repeat(64), kind: 22, vineId: 'shared',
      videoUrl: 'https://media.divine.video/redirect-' + status + '.mp4',
    } as ParsedVideoData;
    const key = 'discovered-age-restricted-video-ids';
    const legacy = JSON.stringify([video.pubkey + ':22:shared']);
    localStorage.setItem(key, legacy);
    const response = Object.defineProperties(new Response(null, { status }), {
      url: { value: 'https://media.example/redirected.mp4' }, redirected: { value: true },
    });
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);
    try {
      const player = renderHook(() => usePlayerAgeGate(video));
      await act(async () => { await verification.checkMediaAuth(video.videoUrl); });
      expect(localStorage.getItem(key)).toEqual(legacy);
      expect(player.result.current.discoveredAgeGate).toBe(true);
      expect(await verification.checkMediaAuth(video.videoUrl)).toMatchObject({ status: 0 });
    } finally {
      request.mockRestore();
    }
  });

  it.each(['explicit', 'derived'])('keeps the old gate when a public %s manifest can still have restricted segments', async mode => {
    const video = {
      id: 'first', pubkey: 'a'.repeat(64), kind: 22, vineId: 'shared',
      videoUrl: mode === 'explicit' ? 'https://media.divine.video/master.m3u8?v=2'
        : 'https://media.divine.video/' + 'b'.repeat(64) + '.mp4',
    } as ParsedVideoData;
    const key = 'discovered-age-restricted-video-ids';
    localStorage.setItem(key, JSON.stringify([video.pubkey + ':22:shared']));
    const probe = vi.spyOn(verification, 'checkMediaAuth').mockResolvedValue({ authorized: true, status: 200 });
    try {
      const player = renderHook(() => usePlayerAgeGate(video));
      await act(async () => { await Promise.all(probe.mock.results.map(call => call.value)); });
      expect(probe.mock.calls[0]?.[0]).toBe(video.videoUrl);
      expect(player.result.current.discoveredAgeGate).toBe(true);
      expect(JSON.parse(localStorage.getItem(key)!)).not.toContain('checked:' + video.id);
      const { result } = renderHook(() => useAgeRestrictedPreference());
      act(() => result.current.markAgeRestricted(video));
      expect(JSON.parse(localStorage.getItem(key)!)).toContain(video.id);
    } finally {
      probe.mockRestore();
    }
  });

  it('keeps new regular event discoveries independent of shared tags', () => {
    const original = { id: 'first', pubkey: 'a'.repeat(64), kind: 22, vineId: 'same-tag' };
    const { result } = renderHook(() => useAgeRestrictedPreference());
    act(() => {
      result.current.setHideAgeRestricted(true);
      result.current.markAgeRestricted(original);
    });
    expect(result.current.shouldHideVideo(original)).toBe(true);
    expect(result.current.shouldHideVideo({ ...original, id: 'other' })).toBe(false);
  });

  it('remembers an addressable video across republished event IDs', () => {
    const { result } = renderHook(() => useAgeRestrictedPreference());
    const original = { id: 'old-event', pubkey: 'a'.repeat(64), kind: 34236, vineId: 'stable-tag' };
    act(() => {
      result.current.markAgeRestricted(original);
      result.current.setHideAgeRestricted(true);
    });
    expect(result.current.shouldHideVideo({ ...original, id: 'replacement-event' })).toBe(true);
  });

  it('does not subscribe readers to discoveries or change their predicate while hiding is off', () => {
    const render = vi.fn();
    const { result } = renderHook(() => { render(); return useAgeRestrictedPreference(); });
    const predicate = result.current.shouldHideVideo;
    const count = render.mock.calls.length;
    act(() => result.current.markAgeRestricted('new-discovery'));
    expect(render).toHaveBeenCalledTimes(count);
    expect(result.current.shouldHideVideo).toBe(predicate);
  });
});
