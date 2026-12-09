// ABOUTME: Static mapping of category names to Phosphor icons; labels and emoji live in categoryLabels.ts
// ABOUTME: Kept apart so pages that only need labels don't load the icon set

import { SmileyWink as Laugh, MusicNote as Music, Confetti as PartyPopper, PawPrint, Cat, Trophy, ForkKnife as UtensilsCrossed, ChefHat, TShirt as Shirt, Sparkle as Sparkles, GameController as Gamepad2, TreeEvergreen as TreePine, AirplaneTilt as Plane, Palette, Barbell as Dumbbell, Cpu, GraduationCap, Wrench, Newspaper, FilmSlate as Clapperboard, Heart, Baby, VideoCamera as Video, House as Home, Users, Car, FilmStrip as Film, ShoppingBag, Bank as Landmark, SmileyMelting as Drama, Smiley as Smile, CurrencyDollar as DollarSign, Scissors, Buildings as Building2, Plant as Sprout, MapPin, Couch as Sofa, ShareNetwork as Share2, Record as CircleDot, Television as Tv, Coffee, Bus, CurrencyBtc as Bitcoin, Tag } from '@phosphor-icons/react';
import type { Icon as LucideIcon } from '@phosphor-icons/react';
import { getCategoryMeta, getTranslatedCategoryLabel, lookupCategory } from '@/lib/constants/categoryLabels';

export { getTranslatedCategoryLabel };

export interface CategoryConfig {
  icon: LucideIcon;
  label: string;
  emoji: string;
}

const CATEGORY_ICONS: Record<string, LucideIcon> = {
  // Core categories (from original plan)
  comedy: Laugh,
  music: Music,
  dance: PartyPopper,
  animals: PawPrint,
  pets: Cat,
  sports: Trophy,
  food: UtensilsCrossed,
  cooking: ChefHat,
  fashion: Shirt,
  beauty: Sparkles,
  gaming: Gamepad2,
  nature: TreePine,
  travel: Plane,
  art: Palette,
  fitness: Dumbbell,
  technology: Cpu,
  education: GraduationCap,
  diy: Wrench,
  news: Newspaper,
  entertainment: Clapperboard,

  // Additional categories from staging API
  lifestyle: Heart,
  family: Baby,
  vlog: Video,
  vlogging: Video,
  home: Home,
  people: Users,
  automotive: Car,
  animation: Film,
  shopping: ShoppingBag,
  politics: Landmark,
  drama: Drama,
  humor: Smile,
  emotions: Heart,
  finance: DollarSign,
  grooming: Scissors,
  urban: Building2,
  model: Sparkles,
  selfie: Smile,
  plants: Sprout,
  cityscape: MapPin,
  'interior-design': Sofa,
  airplane: Plane,
  'social-media': Share2,
  football: CircleDot,
  anime: Tv,
  beverage: Coffee,
  transportation: Bus,
  cryptocurrency: Bitcoin,
  laundry: Home,
};

/**
 * Get category config by name (case-insensitive lookup).
 * Always returns a config — a tag icon and a title-cased label for unknown categories.
 */
export function getCategoryConfig(name: string): CategoryConfig {
  return { icon: lookupCategory(CATEGORY_ICONS, name) ?? Tag, ...getCategoryMeta(name) };
}
