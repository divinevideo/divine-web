import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const PUBKEY = 'b'.repeat(64);
const VIDEOS = [1, 2].map(index => ({
  id: String(index).padStart(64, '0'), pubkey: PUBKEY, kind: 34236,
  d_tag: `classic-${index}`, created_at: 1_400_000_000 + index,
  title: `Synthetic classic ${index}`, content: '', platform: 'vine',
  video_url: `https://media.divine.video/classic-${index}.mp4`,
  loops: 1000 / index, dimensions: '480x480', author_name: 'Synthetic Viner',
  tags: [['d', `classic-${index}`]],
}));
const MEDIA_PATH = fileURLToPath(new URL('./fixtures/loop-with-audio.mp4', import.meta.url));

for (const width of [390, 1280]) {
  test(`unwatched classics at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.routeWebSocket(/^wss:\/\//, ws => ws.close());
    await page.route(/^https?:\/\/(?!localhost[:/])/, route => {
      const url = new URL(route.request().url());
      if (url.hostname === 'media.divine.video') {
        return route.fulfill({ path: MEDIA_PATH, contentType: 'video/mp4', headers: { 'access-control-allow-origin': '*' } });
      }
      if (url.hostname === 'api.divine.video' && url.pathname === '/api/videos') {
        return route.fulfill({ json: VIDEOS });
      }
      return route.fulfill({ status: 404, json: {} });
    });
    await page.addInitScript(({ pubkey }) => {
      localStorage.setItem('divine-watched-videos:anonymous', JSON.stringify([`${pubkey}:34236:classic-1`]));
    }, { pubkey: PUBKEY });
    await page.goto('/discovery/classics');
    const feed = page.getByTestId('video-feed-classics');
    const header = page.locator('header').filter({ has: page.getByRole('heading', { name: 'Discover', level: 1 }) });
    await expect(feed.getByText('Synthetic classic 1', { exact: true })).toBeVisible();
    const humanMade = header.getByRole('switch', { name: 'Human Made' });
    await expect(humanMade).toBeVisible();
    const toggle = header.getByRole('switch', { name: 'Unwatched videos only' });
    await expect(toggle).toHaveAccessibleDescription(/Watch history stays in this browser/);
    await page.evaluate(() => document.fonts.ready);
    const position = await toggle.boundingBox();
    await humanMade.click();
    await expect(humanMade).toBeChecked();
    await expect.poll(() => toggle.boundingBox()).toEqual(position);
    await expect(humanMade).toHaveAccessibleDescription(/ProofMode verification/);
    await humanMade.click();
    await expect(humanMade).not.toBeChecked();
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect(feed.getByText('Synthetic classic 1', { exact: true })).toHaveCount(0);
    await expect(feed.getByText('Synthetic classic 2', { exact: true })).toBeVisible();
    await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' });
    const accessibility = await new AxeBuilder({ page }).include('#unwatched-classics').withTags(['wcag2a', 'wcag2aa']).analyze();
    expect(accessibility.violations).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`unwatched-classics-${width}.png`), fullPage: true });
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('divine-watched-videos:anonymous') ?? '[]').length), { timeout: 15000 }).toBe(2);
    await expect(feed.getByText('Synthetic classic 2', { exact: true })).toBeVisible();
    await toggle.click();
    await toggle.click();
    await expect(feed.getByText('No unwatched classics in this batch')).toBeVisible();
  });
}

test('checked Discover switches move toward the left in Arabic', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.routeWebSocket(/^wss:\/\//, ws => ws.close());
  await page.route(/^https?:\/\/(?!localhost[:/])/, route => route.fulfill({ json: [] }));
  await page.addInitScript(() => localStorage.setItem('divine:locale', 'ar'));
  await page.goto('/discovery/classics');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

  for (const label of ['من صنع البشر', 'غير المشاهدة فقط']) {
    const toggle = page.getByRole('switch', { name: label, exact: true });
    // In RTL the label sits left of its switch; both pairs need the same gap.
    const gap = await toggle.evaluate(track => {
      const text = document.querySelector(`label[for="${track.id}"]`)!.getBoundingClientRect();
      return track.getBoundingClientRect().left - text.right;
    });
    expect(gap).toBe(8);
    await toggle.press('Space');
    await expect(toggle).toBeChecked();
    await expect.poll(() => toggle.evaluate(track => {
      const thumb = track.querySelector('[data-state="checked"]');
      if (!thumb) return false;
      const trackBounds = track.getBoundingClientRect();
      const thumbBounds = thumb.getBoundingClientRect();
      return thumbBounds.left >= trackBounds.left && thumbBounds.right <= trackBounds.right
        && thumbBounds.left + thumbBounds.right < trackBounds.left + trackBounds.right;
    })).toBe(true);
  }
});

test('Play all advances across a page containing only watched classics', async ({ page }) => {
  const watched = Array.from({ length: 23 }, (_, index) => ({
    ...VIDEOS[0], id: String(index + 100).padStart(64, '0'), d_tag: `watched-${index}`,
    title: `Watched classic ${index}`, tags: [['d', `watched-${index}`]],
  }));
  const feed = [VIDEOS[0], ...watched, VIDEOS[1]];
  const offsets: number[] = [];
  await page.routeWebSocket(/^wss:\/\//, ws => ws.close());
  await page.route(/^https?:\/\/(?!localhost[:/])/, route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'media.divine.video') {
      return route.fulfill({ path: MEDIA_PATH, contentType: 'video/mp4', headers: { 'access-control-allow-origin': '*' } });
    }
    if (url.hostname === 'api.divine.video' && url.pathname === '/api/videos') {
      const offset = Number(url.searchParams.get('offset') ?? 0);
      offsets.push(offset);
      return route.fulfill({ json: feed.slice(offset, offset + Number(url.searchParams.get('limit'))) });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await page.addInitScript(history => {
    localStorage.setItem('divine-watched-videos:anonymous', JSON.stringify(history));
  }, watched.map(video => `${video.pubkey}:34236:${video.d_tag}`));
  await page.goto('/discovery/classics');
  await expect(page.getByText('Synthetic classic 1', { exact: true })).toBeVisible();
  await page.getByRole('switch', { name: 'Unwatched videos only' }).click();
  await page.getByRole('button', { name: 'Play all' }).click();
  await expect.poll(() => offsets.includes(24), { timeout: 15000 }).toBe(true);
  await expect(page.getByText('Synthetic classic 2', { exact: true }).last()).toBeInViewport({ timeout: 15000 });
});
