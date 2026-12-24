// ABOUTME: Tests for useInteractionSource
// ABOUTME: A relay turned off in settings is closed, so it must not decide whether a video is liked

import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

import { useInteractionSource } from './useInteractionSource';

const MAIN = 'wss://main.example';
const SECOND = 'wss://second.example';
const CUSTOM = 'wss://custom.example';
const config = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
const nostr = vi.hoisted(() => ({}));

vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr }) }));
const PRESETS = vi.hoisted(() => ['wss://main.example', 'wss://preset-a.example', 'wss://preset-b.example']);
vi.mock('@/hooks/useAppContext', () => ({
  useAppContext: () => ({ config: config.value, presetRelays: PRESETS.map((url) => ({ url, name: url })) }),
}));

describe('useInteractionSource', () => {
  it.each([
    ['asks the main relay first', [], MAIN, [SECOND, CUSTOM], [PRESETS[1], PRESETS[2]]],
    ['asks the next enabled relay when the main one is off', [MAIN], SECOND, [CUSTOM], [PRESETS[1], PRESETS[2]]],
    ['leaves out a built-in relay that is off', [PRESETS[1]], MAIN, [SECOND, CUSTOM], [PRESETS[2]]],
    ['asks a built-in relay when every configured one is off', [MAIN, SECOND, CUSTOM], PRESETS[1], [PRESETS[2]], []],
    ['has no destination when every relay is off', [SECOND, CUSTOM, ...PRESETS], null, [], []],
  ])('%s', (_name, disabledPresetUrls, mainRelayUrl, otherRelayUrls, builtInRelayUrls) => {
    config.value = { relayUrl: MAIN, relayUrls: [MAIN, SECOND], customRelayUrls: [CUSTOM], disabledPresetUrls };
    const { result } = renderHook(() => useInteractionSource());
    expect(result.current).toMatchObject({ mainRelayUrl, otherRelayUrls, builtInRelayUrls });
  });

  it.each([3, 4, 5])('limits extra lookups to remaining write slots with %i custom relays', count => {
    const customRelayUrls = Array.from({ length: count }, (_, i) => `wss://custom-${i}.example`);
    config.value = { relayUrl: MAIN, relayUrls: [MAIN], customRelayUrls };
    const { result } = renderHook(() => useInteractionSource());
    expect(result.current.builtInRelayUrls).toEqual(count === 3 ? [PRESETS[1]] : []);
  });

  it('uses fallback read relays after disabling an equivalent primary URL', () => {
    config.value = {
      relayUrl: MAIN,
      relayUrls: [MAIN],
      customRelayUrls: [`${MAIN}/`],
      disabledPresetUrls: [MAIN],
    };
    const { result } = renderHook(() => useInteractionSource());
    expect(result.current).toMatchObject({
      mainRelayUrl: PRESETS[1],
      otherRelayUrls: [PRESETS[2]],
      builtInRelayUrls: [],
    });
  });

  it('asks a built-in relay with the default settings and the main relay off', () => {
    config.value = { relayUrl: MAIN, relayUrls: [MAIN], disabledPresetUrls: [MAIN] };
    const { result } = renderHook(() => useInteractionSource());
    expect(result.current).toMatchObject({ mainRelayUrl: PRESETS[1], otherRelayUrls: [PRESETS[2]] });
  });
});
