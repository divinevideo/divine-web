import { describe, expect, it } from 'vitest';

import { editionStart, parseEdition, selectEdition } from '@/lib/sixAtSix';
import type { ParsedVideoData } from '@/types/video';

const date = '2026-12-30';
const pick = (i: number) => ({ id: String(i).padStart(64, '0'), credit: 'Test artist', kind: 'original' });
const edition = { date, expiresAt: '2027-01-05T12:00:00Z', picks: [pick(1)], backups: [pick(2)] };
const then = { ...pick(3), kind: 'then' };
const now = { ...pick(4), kind: 'now' };
const classic = { ...pick(5), kind: 'anniversary', originalDate: '2014-12-30' };
const videos = [1, 2, 3, 4, 5].map(i => ({
  id: pick(i).id, pubkey: 'f'.repeat(63) + i, isVineMigrated: i === 3 || i === 5,
} as ParsedVideoData));

describe('Six at Six', () => {
  it('releases at 6pm local time and replaces the Friday edition with originals', () => {
    expect(editionStart(date)).toBe(new Date(2026, 11, 30, 18).getTime());
    const friday = '2027-01-01';
    expect(parseEdition({ ...edition, date: friday }, friday)?.friday).toBe(true);
    expect(parseEdition({ ...edition, date: friday, picks: [then, now] }, friday)).toBeNull();
  });

  it('rejects invalid dates, stale manifests, extra fields and invalid pick sets', () => {
    expect(editionStart('2026-02-30')).toBeNaN();
    expect(editionStart('../private')).toBeNaN();
    for (const change of [
      { date: '2026-12-31' }, { expiresAt: '2026-01-01T00:00:00Z' }, { personal: true },
      { picks: [] }, { picks: [then] }, { picks: [now, then] }, { picks: [then, pick(1), now] },
      { picks: [{ ...classic, originalDate: '2014-12-29' }] },
      { picks: [{ ...classic, originalDate: date }] }, { picks: [pick(2)] },
      { picks: [{ ...pick(1), credit: '' }] }, { backups: [then] },
      { picks: Array.from({ length: 7 }, (_, i) => pick(i + 3)) },
    ]) expect(parseEdition({ ...edition, ...change }, date)).toBeNull();
  });

  it('keeps pairs adjacent and fills withdrawn slots only from approved backups', () => {
    const manifest = parseEdition({ ...edition, picks: [then, now, classic, pick(1)] }, date)!;
    const ids = (available: ParsedVideoData[]) => selectEdition(manifest, available).map(item => item.video.id);
    expect(ids(videos)).toEqual([then.id, now.id, classic.id, pick(1).id]);
    expect(ids(videos.filter(v => v.id !== now.id))).toEqual([classic.id, pick(1).id, pick(2).id]);
    expect(ids([])).toEqual([]);
    expect(ids([videos[1]])).toEqual([pick(2).id]);
  });

  it('rejects mislabelled archive material and repeats by the same Friday creator', () => {
    const friday = '2027-01-01';
    const manifest = parseEdition({ ...edition, date: friday, picks: [pick(1), pick(2), pick(3)], backups: [] }, friday)!;
    expect(selectEdition(manifest, [videos[0], { ...videos[1], pubkey: videos[0].pubkey }, videos[2]])).toHaveLength(1);
  });
});
