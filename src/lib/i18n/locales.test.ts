import { describe, expect, it } from 'vitest';
import { SUPPORTED_LOCALES, type SupportedLocale } from './config';

type LocaleResourceSet = Record<string, Record<string, unknown>>;

const localeModules = import.meta.glob('./locales/*/*.json', {
  eager: true,
  import: 'default',
}) as Record<string, unknown>;

const resources: Record<SupportedLocale, LocaleResourceSet> = SUPPORTED_LOCALES.reduce(
  (accumulator, locale) => {
    accumulator[locale] = {};
    return accumulator;
  },
  {} as Record<SupportedLocale, LocaleResourceSet>,
);

for (const [path, module] of Object.entries(localeModules)) {
  const match = path.match(/^\.\/locales\/([^/]+)\/([^/]+)\.json$/);
  if (!match) {
    continue;
  }

  const [, locale, namespace] = match;
  if (!SUPPORTED_LOCALES.includes(locale as SupportedLocale)) {
    continue;
  }

  resources[locale as SupportedLocale][namespace] = module as Record<string, unknown>;
}

const PLURAL_SUFFIXES = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);
const LOCALES_REQUIRING_FULL_PLURAL_COVERAGE = new Set(['ar']);
const BARE_LOOP_TOKEN = /\bloop(?:s|ing|ed|ers?)?\b/i;
const LOOP_GLOSSARY = {
  ms: 'gelung',
  ur: 'لوپ',
  vi: 'vòng lặp',
  zh: '循环',
};

function flattenKeys(value: unknown, prefix = ''): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return prefix ? [prefix] : [];
  }

  return Object.entries(value).flatMap(([key, nested]) => {
    const nextPrefix = prefix ? `${prefix}.${key}` : key;
    return flattenKeys(nested, nextPrefix);
  });
}

function extractPlaceholders(value: unknown): string[] {
  if (typeof value === 'string') {
    return [...value.matchAll(/\{\{[^}]+\}\}/g)].map((match) => match[0]).sort();
  }

  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.values(value).flatMap(extractPlaceholders);
  }

  return [];
}

function getByPath(catalog: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (node, segment) =>
        node && typeof node === 'object'
          ? (node as Record<string, unknown>)[segment]
          : undefined,
      catalog,
    );
}

function findLoopGlossaryViolations(
  englishCatalog: unknown,
  localeCatalog: unknown,
  glossaryTerm: string,
): string[] {
  return flattenKeys(localeCatalog)
    .filter((key) => {
      const englishValue = getByPath(englishCatalog, key);
      const localeValue = getByPath(localeCatalog, key);
      const requiresGlossaryTerm =
        typeof englishValue === 'string' && BARE_LOOP_TOKEN.test(englishValue);

      if (typeof localeValue !== 'string') {
        return requiresGlossaryTerm;
      }

      return (
        BARE_LOOP_TOKEN.test(localeValue) ||
        (requiresGlossaryTerm &&
          !localeValue.toLocaleLowerCase().includes(glossaryTerm.toLocaleLowerCase()))
      );
    })
    .sort();
}

function getPluralCategoryMap(keys: string[]): Map<string, Set<string>> {
  const categoriesByBase = new Map<string, Set<string>>();

  for (const key of keys) {
    const match = key.match(/^(.*)_([^_.]+)$/);
    if (!match || !PLURAL_SUFFIXES.has(match[2])) {
      continue;
    }

    const [, base, category] = match;
    const categories = categoriesByBase.get(base) ?? new Set<string>();
    categories.add(category);
    categoriesByBase.set(base, categories);
  }

  return categoriesByBase;
}

// Arabic plural categories embed the numeral grammatically (singular and dual
// forms carry no numeral, e.g. "فيديو واحد" / "فيديوهان"), so {{count}} is
// intentionally absent from these forms.
const PLACEHOLDER_PARITY_EXCEPTIONS = new Set([
  'ar.common:categoriesPage.videoCount_one',
  'ar.common:categoriesPage.videoCount_two',
  'ar.common:categoriesPage.videoCount_zero',
  'ar.common:videoStickers.pollVoteCount_one',
]);

/**
 * Whole-sentence keys that cannot legitimately be identical to English. Short
 * labels are excluded on purpose: "Reposts", "Likes" and "Notifications" are
 * genuinely the same word in several locales, so a blanket comparison would
 * only produce noise. Key parity alone does not catch a locale that shipped
 * the English string as a placeholder.
 */
const MUST_BE_TRANSLATED_PREFIXES = [
  'notificationsPage.message.',
  'notificationsPage.video.',
  'notificationsPage.empty.',
  'notificationsPage.a11y.',
  // Full sentences that sit directly under `notificationsPage`, so no prefix
  // above reaches them. Named individually rather than widening to
  // `notificationsPage.` — that would pull in tabs.* and the short labels the
  // docstring above excludes on purpose.
  'notificationsPage.errorTitle',
  'notificationsPage.errorFallback',
  'discovery.sponsoredBy',
  // Featured-navigation fallback copy. Same reasoning: full sentences, named
  // individually rather than widening to `videoPage.` so the short labels that
  // sit alongside them are not dragged in.
  'videoPage.featuredTabWrappedDescription',
  'videoPage.featuredNavigationEndedDescription',
  // Moderation safety copy must not ship English placeholders. These strings
  // explain public follow-list changes, block/unblock outcomes, and destructive
  // cross-device p-tag removal. Count-title bases are included so plural
  // category gaps cannot fall back to English for locales like pl and ro.
  'profileHeader.blockDialogDescription',
  'profileHeader.unblockDialogDescription',
  'profileHeader.blockedDescription',
  'profileHeader.unblockedDescription',
  'profileHeader.blockFailedDescription',
  'moderationSettings.blockedUsersTitle',
  'moderationSettings.blockedUsersDescription',
  'moderationSettings.mutedUsersTitle',
  'moderationSettings.mutedUsersDescription',
  'moderationSettings.mutedHashtagsTitle',
  'moderationSettings.mutedKeywordsTitle',
  'moderationSettings.mutedHereTitle',
  'moderationSettings.mutedHereDescription',
  'moderationSettings.mutedElsewhereTitle',
  'moderationSettings.mutedElsewhereDescription',
  'moderationSettings.reportHistoryDescription',
  'moderationSettings.noWebMutedUsers',
  'moderationSettings.noUnknownMutedUsers',
  'moderationSettings.confirmUnmuteDescription',
  'moderationSettings.confirmWebUnmuteDescription',
  'moderationSettings.noBlockedUsers',
  'moderationSettings.toastUnblockedDescription',
  'moderationSettings.toastUnblockFailed',
  'ageVerificationOverlay.checkingAgeStatus',
  'ageVerificationOverlay.unavailableForAccount',
  'ageVerificationOverlay.confirmationFailed',
  'ageVerificationOverlay.hideVideos',
  'moderationSettings.ageRestrictedPreferenceTitle',
  'moderationSettings.ageRestrictedPreferenceDescription',
  'moderationSettings.showAgeRestrictedVideos',
  'moderationSettings.hideAgeRestrictedVideos',
  // Account-linking proof copy. #712 swapped the server-invite instruction
  // for the message-link one and added the username label and the bad-link
  // toast, all in English for every locale. The instruction and the toast
  // quote a menu item in Discord's own client and the label separates the
  // handle from the display name, so an English fallback is a wrong
  // instruction, not merely an untranslated one. The first entry ends in a
  // dot so it covers every platform's proof instruction, not only Discord's.
  // discordUsernamePlaceholder is deliberately absent: six locales
  // intentionally keep the English sample because their script cannot form a
  // valid handle or, for Filipino, the surrounding copy already uses the
  // English word "username".
  'linkedAccountsSettings.proofInstructions.',
  'linkedAccountsSettings.discordUsernameLabel',
  'linkedAccountsSettings.toastInvalidDiscordLink',
  'linkedAccountsSettings.toastSignInNotCleared',
];

describe('i18n locale resources', () => {
  it('matches every english loop form without catching words that merely contain one', () => {
    // The token now decides whether *any* string in a glossary locale is a
    // violation, not only the ones whose english source mentions loops, so an
    // over-broad pattern would fail translations that never said "loop".
    const matches = ['loop', 'loops', 'looping', 'looped', 'looper', 'loopers', 'Loop'];
    const nonMatches = ['loophole', 'bloopers', 'loopy', 'developer', 'interloper', 'sloop'];

    expect(
      matches.filter((value) => !BARE_LOOP_TOKEN.test(value)),
      'BARE_LOOP_TOKEN must match every bare english loop form',
    ).toEqual([]);

    expect(
      nonMatches.filter((value) => BARE_LOOP_TOKEN.test(value)),
      'BARE_LOOP_TOKEN must not match words that only contain "loop"',
    ).toEqual([]);
  });

  it('finds bare english loop text even when the english source uses another word', () => {
    const violations = findLoopGlossaryViolations(
      { leaderboard: { plays: 'plays' } },
      { leaderboard: { plays: '12 loops' } },
      'gelung',
    );

    expect(violations).toEqual(['leaderboard.plays']);
  });

  it('keeps every locale aligned with the english namespaces', () => {
    for (const [namespace, englishCatalog] of Object.entries(resources.en)) {
      const englishKeys = flattenKeys(englishCatalog).sort();

      for (const [locale, namespaces] of Object.entries(resources)) {
        const localeCatalog = namespaces[namespace as keyof typeof namespaces];
        const localeKeys = new Set(flattenKeys(localeCatalog));
        const missingKeys = englishKeys.filter((key) => !localeKeys.has(key));

        expect(
          missingKeys,
          `${locale}.${namespace} is missing keys:\n${missingKeys.join('\n')}`,
        ).toEqual([]);
      }
    }
  });

  it('keeps the retired Nostr homepage copy out of every locale', () => {
    // Index writes these over the edge-rendered homepage title after hydration,
    // so a stale translation brings the old messaging back for that language.
    for (const [locale, namespaces] of Object.entries(resources)) {
      const indexPage = (namespaces.common as { indexPage?: Record<string, string> }).indexPage ?? {};

      for (const key of ['seoTitle', 'seoDescription']) {
        expect(indexPage[key], `${locale}.common.indexPage.${key}`).not.toMatch(/Nostr|Divine Web/);
      }
    }
  });

  it('keeps the Vine badge tooltip from naming the Internet Archive as every video\'s source', () => {
    for (const [locale, namespaces] of Object.entries(resources)) {
      const vineBadge = (namespaces.common as { vineBadge?: Record<string, string> }).vineBadge ?? {};

      expect(vineBadge.tooltip, `${locale}.common.vineBadge.tooltip`).toBeTruthy();
      expect(vineBadge.tooltip, `${locale}.common.vineBadge.tooltip`).not.toMatch(/Internet Archive/i);
    }
  });

  it('preserves interpolation placeholders across every locale', () => {
    for (const [namespace, englishCatalog] of Object.entries(resources.en)) {
      const englishKeys = flattenKeys(englishCatalog).sort();

      for (const key of englishKeys) {
        const expected = extractPlaceholders(getByPath(englishCatalog, key));
        if (expected.length === 0) {
          continue;
        }

        for (const [locale, namespaces] of Object.entries(resources)) {
          if (PLACEHOLDER_PARITY_EXCEPTIONS.has(`${locale}.${namespace}:${key}`)) {
            continue;
          }

          const localeCatalog = namespaces[namespace as keyof typeof namespaces];
          const actual = extractPlaceholders(getByPath(localeCatalog, key));

          expect(
            actual,
            `${locale}.${namespace}:${key} must keep placeholders ${expected.join(' ')}`,
          ).toEqual(expected);
        }
      }
    }
  });

  it('does not ship english placeholders for whole-sentence keys', () => {
    for (const [namespace, englishCatalog] of Object.entries(resources.en)) {
      const englishKeys = flattenKeys(englishCatalog)
        .filter((key) => MUST_BE_TRANSLATED_PREFIXES.some((prefix) => key.startsWith(prefix)))
        .sort();

      for (const [locale, namespaces] of Object.entries(resources)) {
        if (locale === 'en') {
          continue;
        }

        const localeCatalog = namespaces[namespace as keyof typeof namespaces];
        const untranslated = englishKeys.filter(
          (key) => getByPath(localeCatalog, key) === getByPath(englishCatalog, key),
        );

        expect(
          untranslated,
          `${locale}.${namespace} still holds the english string for:\n${untranslated.join('\n')}`,
        ).toEqual([]);
      }
    }
  });

  it('keeps documented loop glossary terms localized', () => {
    for (const [namespace, englishCatalog] of Object.entries(resources.en)) {
      for (const [locale, glossaryTerm] of Object.entries(LOOP_GLOSSARY)) {
        const namespaces = resources[locale as keyof typeof resources];
        const localeCatalog = namespaces[namespace as keyof typeof namespaces];
        const violations = findLoopGlossaryViolations(
          englishCatalog,
          localeCatalog,
          glossaryTerm,
        );

        expect(
          violations,
          `${locale}.${namespace} must use "${glossaryTerm}" instead of bare english loop text for:\n${violations.join('\n')}`,
        ).toEqual([]);
      }
    }
  });

  it('has an episode-count form for every count a series can reach', () => {
    // `series.episodeCount` is a short label, so it sits outside the whole-sentence
    // prefixes above (id rightly matches english, and es/fr/it/pt only select
    // "many" past a million). pl and ro select few/many for everyday counts,
    // though, and fall back to english without those forms.
    for (const [locale, namespaces] of Object.entries(resources)) {
      const rules = new Intl.PluralRules(locale);
      const series = getByPath(namespaces.common, 'series') as Record<string, unknown> | undefined;
      const missing = new Set<string>();
      for (let count = 0; count <= 500; count += 1) {
        const key = `episodeCount_${rules.select(count)}`;
        if (typeof series?.[key] !== 'string') missing.add(`series.${key}`);
      }

      expect([...missing], `${locale}.common would fall back to english for:\n${[...missing].join('\n')}`).toEqual([]);
    }
  });

  it('covers every reachable plural category for whole-sentence keys', () => {
    // A missing category is not a missing key: i18next resolves the suffix from
    // Intl.PluralRules, finds nothing, and falls back to English. pl selects
    // "many" for 13 and ro selects "few", so _one/_other alone leaves both
    // rendering the english string for most counts.
    for (const [locale, namespaces] of Object.entries(resources)) {
      const requiredCategories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;

      for (const [namespace, catalog] of Object.entries(namespaces)) {
        const pluralBases = getPluralCategoryMap(
          flattenKeys(catalog).filter((key) =>
            MUST_BE_TRANSLATED_PREFIXES.some((prefix) => key.startsWith(prefix)),
          ),
        );

        const missingCategories = [...pluralBases.entries()].flatMap(([base, categories]) =>
          requiredCategories
            .filter((category) => !categories.has(category))
            .map((category) => `${base}_${category}`),
        );

        expect(
          missingCategories,
          `${locale}.${namespace} would fall back to english for:\n${missingCategories.join('\n')}`,
        ).toEqual([]);
      }
    }
  });

  it('covers every Intl plural category for locales with full plural forms', () => {
    for (const [locale, namespaces] of Object.entries(resources)) {
      if (!LOCALES_REQUIRING_FULL_PLURAL_COVERAGE.has(locale)) {
        continue;
      }

      const requiredCategories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;

      for (const [namespace, catalog] of Object.entries(namespaces)) {
        const pluralBases = getPluralCategoryMap(flattenKeys(catalog));
        const missingCategories = [...pluralBases.entries()].flatMap(([base, categories]) =>
          requiredCategories
            .filter((category) => !categories.has(category))
            .map((category) => `${base}_${category}`),
        );

        expect(
          missingCategories,
          `${locale}.${namespace} is missing plural categories:\n${missingCategories.join('\n')}`,
        ).toEqual([]);
      }
    }
  });
});
