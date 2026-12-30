import { z } from 'zod';

import type { ParsedVideoData } from '@/types/video';

const calendarDate = z.string().date();
const original = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  credit: z.string().trim().min(1).max(120),
  kind: z.literal('original'),
}).strict();

const manifest = z.object({
  date: calendarDate,
  expiresAt: z.string().datetime(),
  picks: z.array(z.discriminatedUnion('kind', [
    original,
    original.extend({ kind: z.literal('anniversary'), originalDate: calendarDate }),
    original.extend({ kind: z.literal('then') }),
    original.extend({ kind: z.literal('now') }),
  ])).min(1).max(6),
  backups: z.array(original).max(6),
}).strict();

export function editionStart(date: string) {
  return calendarDate.safeParse(date).success ? Date.parse(date + 'T18:00:00') : NaN;
}

export function parseEdition(input: unknown, date: string) {
  const parsed = manifest.safeParse(input);
  if (!parsed.success || parsed.data.date !== date) return null;
  const { picks, backups, expiresAt } = parsed.data;
  const start = editionStart(date);
  if (!(Date.parse(expiresAt) > start)) return null;
  const friday = new Date(start).getDay() === 5;
  const ids = new Set([...picks, ...backups].map(item => item.id));
  if (ids.size !== picks.length + backups.length) return null;

  for (const [index, item] of picks.entries()) {
    if (friday && item.kind !== 'original') return null;
    if (item.kind === 'then' && picks[index + 1]?.kind !== 'now') return null;
    if (item.kind === 'now' && picks[index - 1]?.kind !== 'then') return null;
    if (item.kind === 'anniversary'
      && (item.originalDate >= date || item.originalDate.slice(5) !== date.slice(5))) return null;
  }
  return { ...parsed.data, friday };
}

export type Edition = NonNullable<ReturnType<typeof parseEdition>>;

export function selectEdition(edition: Edition, eligible: ParsedVideoData[]) {
  const available = new Map(eligible.map(video => [video.id, video]));
  const selected: { pick: Edition['picks'][number]; video: ParsedVideoData }[] = [];
  const authors = new Set<string>();
  for (const [index, pick] of [...edition.picks, ...edition.backups].entries()) {
    if (selected.length === edition.picks.length) break;
    const video = available.get(pick.id);
    if (pick.kind === 'then' || pick.kind === 'now') {
      if (pick.kind === 'now') continue;
      const next = edition.picks[index + 1];
      const remake = available.get(next.id);
      if (video?.isVineMigrated && remake && !remake.isVineMigrated) {
        selected.push({ pick, video }, { pick: next, video: remake });
      }
      continue;
    }
    if (!video || Boolean(video.isVineMigrated) !== (pick.kind === 'anniversary')) continue;
    if (edition.friday && authors.has(video.pubkey)) continue;
    selected.push({ pick, video });
    authors.add(video.pubkey);
  }
  return selected;
}
