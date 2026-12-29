import '@testing-library/jest-dom';
import { TextDecoder, TextEncoder as NodeTextEncoder } from 'node:util';
import { vi } from 'vitest';

// node:util's TextEncoder returns a Uint8Array from Node's realm, which
// @noble/hashes rejects on its `instanceof Uint8Array` check — that is what
// blocked every real-crypto round trip in this suite. Re-wrap the output in a
// same-realm Uint8Array so nostr-tools' signing and NIP-44 paths are testable.
class TextEncoder extends NodeTextEncoder {
  encode(input?: string) {
    return Uint8Array.from(super.encode(input));
  }
}

Object.defineProperty(global, 'TextEncoder', {
  writable: true,
  value: TextEncoder,
});

Object.defineProperty(global, 'TextDecoder', {
  writable: true,
  value: TextDecoder,
});

Object.defineProperty(window, 'TextEncoder', {
  writable: true,
  value: TextEncoder,
});

Object.defineProperty(window, 'TextDecoder', {
  writable: true,
  value: TextDecoder,
});

Object.defineProperty(window, 'Uint8Array', {
  writable: true,
  value: Uint8Array,
});

Object.defineProperty(window, 'ArrayBuffer', {
  writable: true,
  value: ArrayBuffer,
});

// Mock indexedDB
const mockIDBRequest = {
  result: null,
  error: null,
  onerror: null as ((event: Event) => void) | null,
  onsuccess: null as ((event: Event) => void) | null,
  onupgradeneeded: null as ((event: Event) => void) | null,
};

const mockIndexedDB = {
  open: vi.fn().mockImplementation(() => {
    setTimeout(() => {
      if (mockIDBRequest.onsuccess) {
        mockIDBRequest.onsuccess(new Event('success'));
      }
    }, 0);
    return mockIDBRequest;
  }),
  deleteDatabase: vi.fn().mockReturnValue(mockIDBRequest),
};

Object.defineProperty(global, 'indexedDB', {
  writable: true,
  value: mockIndexedDB,
});

// Mock window.matchMedia
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(), // deprecated
    removeListener: vi.fn(), // deprecated
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

// Mock window.scrollTo
Object.defineProperty(window, 'scrollTo', {
  writable: true,
  value: vi.fn(),
});

// Mock localStorage (jsdom requires a URL to expose localStorage; provide a
// minimal in-memory implementation so providers like NostrLoginProvider work
// in unit tests without a real browser origin). Like a browser's, it stores
// text only, so saving undefined leaves the text "undefined" behind.
const _localStorageMap = new Map<string, string>();
Object.defineProperty(window, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => _localStorageMap.get(key) ?? null,
    setItem: (key: string, value: string) => { _localStorageMap.set(key, String(value)); },
    removeItem: (key: string) => { _localStorageMap.delete(key); },
    clear: () => { _localStorageMap.clear(); },
    key: (index: number) => Array.from(_localStorageMap.keys())[index] ?? null,
    get length() { return _localStorageMap.size; },
  } satisfies Storage,
});

// Mock IntersectionObserver
global.IntersectionObserver = vi.fn().mockImplementation((_callback) => ({
  observe: vi.fn(),
  unobserve: vi.fn(),
  disconnect: vi.fn(),
  root: null,
  rootMargin: '',
  thresholds: [],
}));

// Mock ResizeObserver
global.ResizeObserver = vi.fn().mockImplementation((_callback) => ({
  observe: vi.fn(),
  unobserve: vi.fn(),
  disconnect: vi.fn(),
}));
