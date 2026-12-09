import { describe, expect, it, vi } from 'vitest';
import type { TFunction } from 'i18next';
import { getCategoryMeta, getTranslatedCategoryLabel } from './categoryLabels';

describe('categoryLabels', () => {
  it('resolves known categories case-insensitively', () => {
    expect(getCategoryMeta('comedy').label).toBe('Comedy');
    expect(getCategoryMeta('TECHNOLOGY').label).toBe('Tech');
    expect(getCategoryMeta('interior-design').label).toBe('Interior Design');
  });

  it('formats unknown category slugs as title-cased fallback labels', () => {
    expect(getCategoryMeta('street_art').label).toBe('Street Art');
    expect(getCategoryMeta('stop-motion').label).toBe('Stop Motion');
  });

  it('passes lowercase key and default label to translation function', () => {
    const t = vi.fn((_key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? '') as unknown as TFunction<'common'>;
    expect(getTranslatedCategoryLabel('Gaming', t)).toBe('Gaming');
    expect(t).toHaveBeenCalledWith('categories.gaming', { defaultValue: 'Gaming' });
  });
});
