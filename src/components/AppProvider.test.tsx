// ABOUTME: Tests for AppProvider configuration updates and live config reads
import { describe, it, expect, beforeEach } from 'vitest';
import { render, act } from '@testing-library/react';
import React, { useState } from 'react';
import { AppProvider } from './AppProvider';
import { useAppContext } from '@/hooks/useAppContext';
import type { AppConfig } from '@/contexts/AppContext';

const DEFAULT_CONFIG: AppConfig = {
  theme: 'light',
  relayUrl: 'wss://relay.divine.video',
  relayUrls: ['wss://relay.divine.video'],
  customRelayUrls: [],
  disabledPresetUrls: [],
};

describe('AppProvider', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('returns live relay settings via getConfig even after the consumer component unmounts', () => {
    let capturedGetConfig: (() => AppConfig) | undefined;
    let triggerUpdate!: (updater: (c: AppConfig) => AppConfig) => void;
    let unmountConsumer!: () => void;

    function Consumer() {
      const { getConfig } = useAppContext();
      capturedGetConfig = getConfig;
      return null;
    }

    function Controller() {
      const { updateConfig } = useAppContext();
      const [showConsumer, setShowConsumer] = useState(true);
      triggerUpdate = updateConfig;
      unmountConsumer = () => setShowConsumer(false);
      return showConsumer ? <Consumer /> : null;
    }

    render(
      <AppProvider storageKey="test:app-config" defaultConfig={DEFAULT_CONFIG}>
        <Controller />
      </AppProvider>,
    );

    expect(capturedGetConfig?.().disabledPresetUrls).toEqual([]);

    act(() => {
      unmountConsumer();
    });

    act(() => {
      triggerUpdate((current) => ({
        ...current,
        disabledPresetUrls: ['wss://relay.divine.video'],
      }));
    });

    expect(capturedGetConfig?.().disabledPresetUrls).toEqual(['wss://relay.divine.video']);
  });
});
