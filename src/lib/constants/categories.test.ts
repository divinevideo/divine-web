import { describe, expect, it } from 'vitest';
import { Tag } from '@phosphor-icons/react';
import { getCategoryConfig } from './categories';
import { CATEGORY_META } from './categoryLabels';

describe('getCategoryConfig', () => {
  it('resolves known categories case-insensitively', () => {
    const config = getCategoryConfig('TECHNOLOGY');
    expect(config.label).toBe('Tech');
    expect(config.icon).not.toBe(Tag);
  });

  it('has an icon for every labelled category', () => {
    const missing = Object.keys(CATEGORY_META).filter((name) => getCategoryConfig(name).icon === Tag);
    expect(missing).toEqual([]);
  });

  it('takes the label and emoji from the label table', () => {
    for (const [name, meta] of Object.entries(CATEGORY_META)) {
      const { label, emoji } = getCategoryConfig(name);
      expect({ label, emoji }).toEqual(meta);
    }
  });

  it('falls back to the tag icon for names that match inherited object keys', () => {
    const config = getCategoryConfig('constructor');
    expect(config).toEqual({ icon: Tag, label: 'Constructor', emoji: '\u{1F3F7}️' });
  });
});
