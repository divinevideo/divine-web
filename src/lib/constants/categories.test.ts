import { describe, expect, it } from 'vitest';
import { Tag } from '@phosphor-icons/react';
import { getCategoryConfig } from './categories';

describe('getCategoryConfig', () => {
  it('resolves known categories case-insensitively', () => {
    const config = getCategoryConfig('TECHNOLOGY');
    expect(config.label).toBe('Tech');
    expect(config.icon).not.toBe(Tag);
  });

  it('falls back to the tag icon for names that match inherited object keys', () => {
    const config = getCategoryConfig('constructor');
    expect(config).toEqual({ icon: Tag, label: 'Constructor', emoji: '\u{1F3F7}️' });
  });
});
