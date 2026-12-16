import { fileURLToPath } from 'node:url';
import { expect, test, type Page, type Route } from '@playwright/test';

const BATCH = 1_700_002_800;
const MEDIA_PATH = fileURLToPath(new URL('./fixtures/loop-with-audio.mp4', import.meta.url));
const VIDEOS = Array.from({ length: 26 }, (_, index) => ({
  id: String(index + 1).padStart(64, '0'), pubkey: 'b'.repeat(64), kind: 34236,
  d_tag: `restoration-${index}`, created_at: 1_400_000_000 + index,
  title: `Synthetic restoration ${index + 1}`, content: '', platform: 'vine',
  video_url: `https://media.divine.video/restoration-${index}.mp4`,
  thumbnail_url: `https://media.divine.video/restoration-${index}.mp4`,
  loops: 1000 / (index + 1), dimensions: '480x480', author_name: 'Synthetic Viner',
  tags: [['d', `restoration-${index}`]],
}));

async function serveRestorations(page: Page, respond: (route: Route, url: URL) => Promise<void>) {
  await page.routeWebSocket(/^wss:\/\//, ws => ws.close());
  await page.route(/^https?:\/\/(?!localhost[:/])/, route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'media.divine.video') {
      return route.fulfill({ path: MEDIA_PATH, contentType: 'video/mp4', headers: { 'access-control-allow-origin': '*' } });
    }
    if (url.hostname === 'api.divine.video' && url.pathname === '/api/videos/recent-restorations') {
      return respond(route, url);
    }
    return route.fulfill({ json: {} });
  });
}

for (const width of [390, 1280]) {
  test(`restorations scroll playback at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    const pages: URL[] = [];
    await serveRestorations(page, (route, url) => {
      pages.push(url);
      const offset = Number(url.searchParams.get('offset') ?? 0);
      return route.fulfill({ json: { batch: BATCH, data: VIDEOS.slice(offset, offset + 24), next_offset: offset === 0 ? 24 : null } });
    });
    await page.goto('/discovery/classics/restored');
    const clip = page.getByRole('link', { name: 'Synthetic restoration 2', exact: true });
    await expect(clip).toHaveAttribute('href', /source=restorations&batch=1700002800&visit=/);
    await clip.click();
    await expect(page).toHaveURL(/\/video\/.*source=restorations/);
    await expect(page.getByText('Synthetic restoration 2', { exact: true })).toBeInViewport();
    await expect(page.getByText('Synthetic restoration 3', { exact: true })).toBeVisible();
    const cards = page.locator('main .brand-card');
    const openedPlayer = cards.filter({ has: page.getByText('Synthetic restoration 2', { exact: true }) }).locator('video');
    const nextPlayer = cards.filter({ has: page.getByText('Synthetic restoration 3', { exact: true }) }).locator('video');
    await expect(openedPlayer).toHaveJSProperty('paused', false);
    await page.mouse.move(width / 2, 450);
    const second = await page.getByText('Synthetic restoration 2', { exact: true }).boundingBox();
    const third = await page.getByText('Synthetic restoration 3', { exact: true }).boundingBox();
    await page.mouse.wheel(0, third!.y - second!.y);
    await expect(page.getByText('Synthetic restoration 3', { exact: true })).toBeInViewport();
    await expect(nextPlayer).toHaveJSProperty('paused', false);
    await expect(openedPlayer).toHaveJSProperty('paused', true);
    const lastClip = page.getByText('Synthetic restoration 26', { exact: true });
    for (let step = 0; step < 45 && !(await lastClip.count()); step++) {
      await page.mouse.wheel(0, 1600);
      await page.waitForTimeout(250);
    }
    await expect.poll(() => pages.some(url => url.searchParams.get('offset') === '24')).toBe(true);
    expect(pages.find(url => url.searchParams.get('offset') === '24')?.searchParams.get('batch')).toBe(String(BATCH));
    await page.getByText('Synthetic restoration 26', { exact: true }).scrollIntoViewIfNeeded();
    await expect(page.getByText('Synthetic restoration 26', { exact: true })).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath(`restorations-playback-${width}.png`), fullPage: false });
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Popular restorations' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Synthetic restoration 26', exact: true })).toHaveCount(1);
    expect(pages).toHaveLength(2);
  });
}

test('scrolling continues after a pagination retry returns an empty page', async ({ page }) => {
  let failed = false;
  await serveRestorations(page, (route, url) => {
    const offset = Number(url.searchParams.get('offset') ?? 0);
    if (offset === 24 && !failed) {
      failed = true;
      return route.fulfill({ status: 429 });
    }
    const data = offset === 0 ? VIDEOS.slice(0, 4) : offset === 24 ? [] : VIDEOS.slice(24);
    return route.fulfill({ json: { batch: BATCH, data, next_offset: offset < 48 ? offset + 24 : null } });
  });

  await page.goto(`/video/${VIDEOS[0].id}?source=restorations&batch=${BATCH}`);
  await expect(page.getByText('Synthetic restoration 4', { exact: true })).toBeVisible();
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
  const retry = page.getByRole('button', { name: 'Try again' });
  await retry.click();
  await expect(retry).toHaveCount(0);

  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
  await expect(page.getByText('Synthetic restoration 26', { exact: true })).toBeVisible();
});
