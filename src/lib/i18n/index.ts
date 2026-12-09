import i18next, { type i18n as I18nInstance } from 'i18next';
import { initReactI18next } from 'react-i18next';
import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  applyDocumentLocale,
  normalizeLocale,
  resolveInitialLocale,
  type SupportedLocale,
} from './config';

type LocaleResourceSet = Record<string, Record<string, unknown>>;

const localePathPattern = /^\.\/locales\/([^/]+)\/([^/]+)\.json$/;

const englishModules = import.meta.glob('./locales/en/*.json', {
  eager: true,
  import: 'default',
}) as Record<string, unknown>;

const lazyLocaleModules = import.meta.glob(['./locales/*/*.json', '!./locales/en/*.json'], {
  import: 'default',
}) as Record<string, () => Promise<unknown>>;

function parseLocalePath(path: string): { locale: SupportedLocale; namespace: string } | null {
  const match = path.match(localePathPattern);
  if (!match) {
    return null;
  }

  const [, locale, namespace] = match;
  if (!SUPPORTED_LOCALES.includes(locale as SupportedLocale)) {
    return null;
  }

  return { locale: locale as SupportedLocale, namespace };
}

function collectLocaleResources(
  locale: SupportedLocale,
  modules: Record<string, unknown>,
): LocaleResourceSet {
  const resources: LocaleResourceSet = {};

  for (const [path, module] of Object.entries(modules)) {
    const parsed = parseLocalePath(path);
    if (!parsed || parsed.locale !== locale) {
      continue;
    }

    resources[parsed.namespace] = module as Record<string, unknown>;
  }

  return resources;
}

const englishResources = collectLocaleResources(DEFAULT_LOCALE, englishModules);
const namespaces = Object.keys(englishResources);
const localeResourcePromises = new Map<SupportedLocale, Promise<LocaleResourceSet>>();

async function loadLocaleResources(locale: SupportedLocale): Promise<LocaleResourceSet> {
  if (locale === DEFAULT_LOCALE) {
    return englishResources;
  }

  const existingPromise = localeResourcePromises.get(locale);
  if (existingPromise) {
    return existingPromise;
  }

  const promise = Promise.all(
    Object.entries(lazyLocaleModules)
      .filter(([path]) => parseLocalePath(path)?.locale === locale)
      .map(async ([path, load]) => {
        const parsed = parseLocalePath(path);
        const module = await load();
        return parsed ? ([parsed.namespace, module] as const) : null;
      }),
  ).then((entries) =>
    entries.reduce<LocaleResourceSet>((accumulator, entry) => {
      if (!entry) {
        return accumulator;
      }

      const [namespace, module] = entry;
      accumulator[namespace] = module as Record<string, unknown>;
      return accumulator;
    }, {}),
  ).catch((error: unknown) => {
    localeResourcePromises.delete(locale);
    throw error;
  });

  localeResourcePromises.set(locale, promise);
  return promise;
}

function addLocaleResourceBundles(
  instance: I18nInstance,
  locale: SupportedLocale,
  resources: LocaleResourceSet,
): void {
  for (const [namespace, catalog] of Object.entries(resources)) {
    if (!instance.hasResourceBundle(locale, namespace)) {
      instance.addResourceBundle(locale, namespace, catalog, true, true);
    }
  }
}

async function loadInitialLocale(locale: SupportedLocale): Promise<SupportedLocale> {
  try {
    await loadLocaleResources(locale);
    return locale;
  } catch {
    return DEFAULT_LOCALE;
  }
}

export interface InitializeI18nOptions {
  force?: boolean;
  languages?: readonly string[];
}

function bindDocumentLocale(instance: I18nInstance): void {
  const apply = (language: string) => {
    const normalized = normalizeLocale(language) ?? DEFAULT_LOCALE;
    applyDocumentLocale(normalized);
  };

  apply(instance.language);
  instance.on('languageChanged', apply);
}

function buildInitConfig(
  locale: SupportedLocale,
  resources: Partial<Record<SupportedLocale, LocaleResourceSet>>,
  initImmediate?: boolean,
) {
  return {
    defaultNS: 'common',
    fallbackLng: DEFAULT_LOCALE,
    ...(initImmediate === false ? { initImmediate: false } : {}),
    interpolation: {
      escapeValue: false,
    },
    lng: locale,
    ns: namespaces,
    resources,
    returnNull: false,
    supportedLngs: [...SUPPORTED_LOCALES],
  };
}

export async function createI18nInstance(
  options: InitializeI18nOptions = {},
): Promise<I18nInstance> {
  const detectedLanguages =
    options.languages ?? (typeof navigator === 'undefined' ? undefined : navigator.languages);
  const requestedLocale = resolveInitialLocale(detectedLanguages);
  const locale = await loadInitialLocale(requestedLocale);
  const instance = i18next.createInstance();
  const resources: Partial<Record<SupportedLocale, LocaleResourceSet>> = {
    [DEFAULT_LOCALE]: englishResources,
  };

  if (locale !== DEFAULT_LOCALE) {
    resources[locale] = await loadLocaleResources(locale);
  }

  await instance.use(initReactI18next).init(buildInitConfig(locale, resources));

  bindDocumentLocale(instance);

  return instance;
}

let singletonInstance: I18nInstance | null = null;
let singletonPromise: Promise<I18nInstance> | null = null;

/**
 * Synchronously initializes i18n when the resolved locale is the eagerly bundled
 * default English locale. Returns null for non-English locales so callers can
 * fall back to async lazy loading via `initializeI18n()`.
 */
export function initializeI18nSync(
  options: InitializeI18nOptions = {},
): I18nInstance | null {
  if (singletonInstance && !options.force) {
    return singletonInstance;
  }

  const detectedLanguages =
    options.languages ?? (typeof navigator === 'undefined' ? undefined : navigator.languages);
  const requestedLocale = resolveInitialLocale(detectedLanguages);
  if (requestedLocale !== DEFAULT_LOCALE) {
    return null;
  }

  const instance = i18next.createInstance();
  void instance.use(initReactI18next).init(
    buildInitConfig(DEFAULT_LOCALE, { [DEFAULT_LOCALE]: englishResources }, false),
  );
  bindDocumentLocale(instance);

  singletonInstance = instance;
  singletonPromise = Promise.resolve(instance);
  return instance;
}

export async function initializeI18n(
  options: InitializeI18nOptions = {},
): Promise<I18nInstance> {
  if (!singletonPromise || options.force) {
    singletonInstance = null;
    singletonPromise = createI18nInstance(options).then((instance) => {
      singletonInstance = instance;
      return instance;
    });
  }

  return singletonPromise;
}

export async function changeLanguage(locale: SupportedLocale): Promise<void> {
  const instance = await initializeI18n();
  try {
    const resources = await loadLocaleResources(locale);
    addLocaleResourceBundles(instance, locale, resources);
    await instance.changeLanguage(locale);
  } catch {
    await instance.changeLanguage(DEFAULT_LOCALE);
  }
}
