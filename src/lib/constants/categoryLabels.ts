import type { TFunction } from 'i18next';

export interface CategoryMeta {
  label: string;
  emoji: string;
}

export const CATEGORY_META: Record<string, CategoryMeta> = {
  comedy: { label: 'Comedy', emoji: '\u{1F602}' },
  music: { label: 'Music', emoji: '\u{1F3B5}' },
  dance: { label: 'Dance', emoji: '\u{1F483}' },
  animals: { label: 'Animals', emoji: '\u{1F43E}' },
  pets: { label: 'Pets', emoji: '\u{1F431}' },
  sports: { label: 'Sports', emoji: '\u{1F3C6}' },
  food: { label: 'Food', emoji: '\u{1F355}' },
  cooking: { label: 'Cooking', emoji: '\u{1F468}\u200D\u{1F373}' },
  fashion: { label: 'Fashion', emoji: '\u{1F457}' },
  beauty: { label: 'Beauty', emoji: '\u2728' },
  gaming: { label: 'Gaming', emoji: '\u{1F3AE}' },
  nature: { label: 'Nature', emoji: '\u{1F33F}' },
  travel: { label: 'Travel', emoji: '\u2708\uFE0F' },
  art: { label: 'Art', emoji: '\u{1F3A8}' },
  fitness: { label: 'Fitness', emoji: '\u{1F4AA}' },
  technology: { label: 'Tech', emoji: '\u{1F4BB}' },
  education: { label: 'Education', emoji: '\u{1F4DA}' },
  diy: { label: 'DIY', emoji: '\u{1F527}' },
  news: { label: 'News', emoji: '\u{1F4F0}' },
  entertainment: { label: 'Entertainment', emoji: '\u{1F3AC}' },
  lifestyle: { label: 'Lifestyle', emoji: '\u{1F496}' },
  family: { label: 'Family', emoji: '\u{1F46A}' },
  vlog: { label: 'Vlog', emoji: '\u{1F4F9}' },
  vlogging: { label: 'Vlogging', emoji: '\u{1F4F9}' },
  home: { label: 'Home', emoji: '\u{1F3E0}' },
  people: { label: 'People', emoji: '\u{1F465}' },
  automotive: { label: 'Automotive', emoji: '\u{1F697}' },
  animation: { label: 'Animation', emoji: '\u{1F3AC}' },
  shopping: { label: 'Shopping', emoji: '\u{1F6CD}\uFE0F' },
  politics: { label: 'Politics', emoji: '\u{1F3DB}\uFE0F' },
  drama: { label: 'Drama', emoji: '\u{1F3AD}' },
  humor: { label: 'Humor', emoji: '\u{1F604}' },
  emotions: { label: 'Emotions', emoji: '\u2764\uFE0F' },
  finance: { label: 'Finance', emoji: '\u{1F4B0}' },
  grooming: { label: 'Grooming', emoji: '\u{1F488}' },
  urban: { label: 'Urban', emoji: '\u{1F3D9}\uFE0F' },
  model: { label: 'Model', emoji: '\u{1F4F8}' },
  selfie: { label: 'Selfie', emoji: '\u{1F933}' },
  plants: { label: 'Plants', emoji: '\u{1FAB4}' },
  cityscape: { label: 'Cityscape', emoji: '\u{1F306}' },
  'interior-design': { label: 'Interior Design', emoji: '\u{1F6CB}\uFE0F' },
  airplane: { label: 'Airplane', emoji: '\u2708\uFE0F' },
  'social-media': { label: 'Social Media', emoji: '\u{1F4F1}' },
  football: { label: 'Football', emoji: '\u26BD' },
  anime: { label: 'Anime', emoji: '\u{1F1EF}\u{1F1F5}' },
  beverage: { label: 'Beverage', emoji: '\u2615' },
  transportation: { label: 'Transportation', emoji: '\u{1F68C}' },
  cryptocurrency: { label: 'Crypto', emoji: '\u{20BF}' },
  laundry: { label: 'Laundry', emoji: '\u{1F9FA}' },
};

const DEFAULT_EMOJI = '\u{1F3F7}\uFE0F';

/**
 * Look a category name up in a table, exactly and then lowercased. Category
 * names come from the API, so only the table's own keys may match: a name such
 * as `constructor` must not resolve to an Object.prototype member.
 */
export function lookupCategory<T>(table: Record<string, T>, name: string): T | undefined {
  const hasOwn = (key: string) => Object.prototype.hasOwnProperty.call(table, key);
  if (hasOwn(name)) return table[name];
  const lowercased = name.toLowerCase();
  return hasOwn(lowercased) ? table[lowercased] : undefined;
}

export function getCategoryMeta(name: string): CategoryMeta {
  const existing = lookupCategory(CATEGORY_META, name);
  if (existing) return existing;

  const label = name
    .replace(/[-_]/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
  return { label, emoji: DEFAULT_EMOJI };
}

export function getTranslatedCategoryLabel(
  name: string,
  t: TFunction<'common'>,
): string {
  const meta = getCategoryMeta(name);
  return t(`categories.${name.toLowerCase()}`, { defaultValue: meta.label });
}
