import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { useLocalStorage } from './useLocalStorage';

describe('useLocalStorage', () => {
  let warn: MockInstance<typeof console.warn>;

  beforeEach(() => {
    localStorage.clear();
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it('removes the storage key instead of writing literal "undefined" when value serializes to undefined', () => {
    const { result } = renderHook(() =>
      useLocalStorage<string | undefined>('test_optional_key', 'fallback'),
    );

    act(() => {
      result.current[1]('saved');
    });
    expect(localStorage.getItem('test_optional_key')).toBe('"saved"');

    act(() => {
      result.current[1](undefined);
    });
    expect(result.current[0]).toBe('fallback');
    expect(localStorage.getItem('test_optional_key')).toBeNull();
  });

  it('self-heals an existing literal "undefined" entry on mount without warning or throwing', () => {
    localStorage.setItem('test_poisoned_key', 'undefined');

    const { result } = renderHook(() =>
      useLocalStorage<string | null>('test_poisoned_key', null),
    );

    expect(result.current[0]).toBeNull();
    expect(localStorage.getItem('test_poisoned_key')).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it('uses the default for an empty saved value without warning', () => {
    localStorage.setItem('test_empty_key', '');

    const { result } = renderHook(() => useLocalStorage('test_empty_key', 'fallback'));

    expect(result.current[0]).toBe('fallback');
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['literal "undefined"', 'undefined'],
    ['an empty value', ''],
  ])('falls back to defaultValue when another tab writes %s', (_name, newValue) => {
    const { result } = renderHook(() =>
      useLocalStorage<string | null>('test_sync_key', 'fallback'),
    );

    act(() => {
      result.current[1]('active');
    });
    expect(result.current[0]).toBe('active');

    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'test_sync_key', newValue }));
    });

    expect(result.current[0]).toBe('fallback');
    expect(warn).not.toHaveBeenCalled();
  });
});
