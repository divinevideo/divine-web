import { afterEach, describe, expect, it, vi } from 'vitest';

import { getDefaultCashuMints, getLightningAddressApiUrl } from './wallet';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('getLightningAddressApiUrl', () => {
  it('is off unless the variable is set', () => {
    vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'true');
    expect(getLightningAddressApiUrl()).toBeNull();
  });

  it('is off while the wallet is off', () => {
    vi.stubEnv('VITE_CASHU_LIGHTNING_ADDRESS_API', 'https://names.example');
    expect(getLightningAddressApiUrl()).toBeNull();
  });

  it('gives the origin of the configured server', () => {
    vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'true');
    vi.stubEnv('VITE_CASHU_LIGHTNING_ADDRESS_API', ' https://names.example/ ');
    expect(getLightningAddressApiUrl()).toBe('https://names.example');
  });

  it.each(['http://names.example', 'names.example', 'javascript:alert(1)'])('refuses %s', (value) => {
    vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'true');
    vi.stubEnv('VITE_CASHU_LIGHTNING_ADDRESS_API', value);
    expect(getLightningAddressApiUrl()).toBeNull();
  });

  it('accepts a local server over http in a development build only', () => {
    vi.stubEnv('VITE_CASHU_WALLET_ENABLED', 'true');
    vi.stubEnv('VITE_CASHU_LIGHTNING_ADDRESS_API', 'http://localhost:8792');
    vi.stubEnv('DEV', true);
    expect(getLightningAddressApiUrl()).toBe('http://localhost:8792');
    vi.stubEnv('DEV', false);
    expect(getLightningAddressApiUrl()).toBeNull();
  });
});

describe('getDefaultCashuMints', () => {
  it('returns an empty list when unset or empty string', () => {
    vi.stubEnv('VITE_CASHU_DEFAULT_MINTS', undefined);
    expect(getDefaultCashuMints()).toEqual([]);
    vi.stubEnv('VITE_CASHU_DEFAULT_MINTS', '');
    expect(getDefaultCashuMints()).toEqual([]);
  });

  it('splits and trims configured mint URLs', () => {
    vi.stubEnv('VITE_CASHU_DEFAULT_MINTS', ' https://mint1.example , , https://mint2.example ');
    expect(getDefaultCashuMints()).toEqual(['https://mint1.example', 'https://mint2.example']);
  });
});
