import { beforeEach, describe, expect, it } from 'vitest';
import { LOCALE_STORAGE_KEY } from './config';
import { changeLanguage, createI18nInstance, initializeI18n, initializeI18nSync } from './index';

describe('i18n bootstrap', () => {
  beforeEach(() => {
    const storage = new Map<string, string>();

    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
        clear: () => storage.clear(),
      } satisfies Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'clear'>,
    });

    document.documentElement.lang = '';
    document.documentElement.dir = '';
  });

  it('uses the detected browser locale and updates document metadata', async () => {
    const i18n = await createI18nInstance({ languages: ['de-DE'] });

    expect(i18n.language).toBe('de');
    expect(document.documentElement.lang).toBe('de');
    expect(document.documentElement.dir).toBe('ltr');
  });

  it('prefers a stored manual override over browser languages', async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'tr');

    const i18n = await createI18nInstance({ languages: ['es-MX', 'en-US'] });

    expect(i18n.language).toBe('tr');
    expect(document.documentElement.lang).toBe('tr');
  });

  it('sets rtl direction for arabic', async () => {
    const i18n = await createI18nInstance({ languages: ['ar-SA'] });

    expect(i18n.language).toBe('ar');
    expect(document.documentElement.dir).toBe('rtl');
  });

  it('reuses the singleton through initializeI18n', async () => {
    const i18n = await initializeI18n({ languages: ['fr-FR'] });

    expect(i18n.language).toBe('fr');
    expect(document.documentElement.lang).toBe('fr');
  });

  it('initializes in vietnamese from a regional browser locale', async () => {
    const i18n = await createI18nInstance({ languages: ['vi-VN'] });

    expect(i18n.language).toBe('vi');
    expect(i18n.t('nav.home')).toBe('Trang chủ');
    expect(document.documentElement.dir).toBe('ltr');
  });

  it('initializes in urdu with rtl direction', async () => {
    const i18n = await createI18nInstance({ languages: ['ur-PK'] });

    expect(i18n.language).toBe('ur');
    expect(i18n.t('nav.search')).toBe('تلاش');
    expect(document.documentElement.dir).toBe('rtl');
  });

  it('initializes in simplified chinese from singapore', async () => {
    const i18n = await createI18nInstance({ languages: ['zh-SG'] });

    expect(i18n.language).toBe('zh');
    expect(i18n.t('nav.home')).toBe('首页');
    expect(document.documentElement.lang).toBe('zh-Hans');
  });

  it('falls back from traditional chinese regions until a catalog exists', async () => {
    const i18n = await createI18nInstance({ languages: ['zh-TW'] });

    expect(i18n.language).toBe('en');
    expect(document.documentElement.lang).toBe('en');
  });

  it('initializes in malay', async () => {
    const i18n = await createI18nInstance({ languages: ['ms-MY'] });

    expect(i18n.language).toBe('ms');
    expect(i18n.t('nav.home')).toBe('Utama');
  });

  it('loads a lazy locale when changing language after english bootstrap', async () => {
    const i18n = await initializeI18n({ force: true, languages: ['en-US'] });

    await changeLanguage('ja');

    expect(i18n.language).toBe('ja');
    expect(i18n.t('nav.home')).toBe('ホーム');
    expect(document.documentElement.lang).toBe('ja');
  });

  it('keeps lazy bundles available when switching away and back', async () => {
    const i18n = await initializeI18n({ force: true, languages: ['en-US'] });

    await changeLanguage('vi');
    await changeLanguage('en');
    await changeLanguage('vi');

    expect(i18n.language).toBe('vi');
    expect(i18n.t('nav.home')).toBe('Trang chủ');
  });

  it('synchronously initializes english via initializeI18nSync and reuses the singleton', async () => {
    const syncInstance = initializeI18nSync({ force: true, languages: ['en-US'] });

    expect(syncInstance).not.toBeNull();
    expect(syncInstance?.isInitialized).toBe(true);
    expect(syncInstance?.language).toBe('en');
    expect(syncInstance?.t('nav.home')).toBe('Home');
    expect(document.documentElement.lang).toBe('en');
    expect(document.documentElement.dir).toBe('ltr');

    const asyncInstance = await initializeI18n();
    expect(asyncInstance).toBe(syncInstance);

    await changeLanguage('ja');
    expect(syncInstance?.language).toBe('ja');
    expect(syncInstance?.t('nav.home')).toBe('ホーム');
  });

  it('returns null from initializeI18nSync for non-english locales', () => {
    const syncInstance = initializeI18nSync({ force: true, languages: ['de-DE'] });
    expect(syncInstance).toBeNull();
    expect(document.documentElement.lang).toBe('');
  });
});
