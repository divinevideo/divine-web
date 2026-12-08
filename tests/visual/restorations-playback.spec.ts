import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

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

for (const width of [390, 1280]) {
  test(`restorations scroll playback at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    const pages: URL[] = [];
    await page.routeWebSocket(/^wss:\/\//, ws => ws.close());
    await page.route(/^https?:\/\/(?!localhost[:/])/, route => {
      const url = new URL(route.request().url());
      if (url.hostname === 'media.divine.video') {
        return route.fulfill({ path: MEDIA_PATH, contentType: 'video/mp4', headers: { 'access-control-allow-origin': '*' } });
      }
      if (url.hostname === 'api.divine.video' && url.pathname === '/api/videos/recent-restorations') {
        pages.push(url);
        const offset = Number(url.searchParams.get('offset') ?? 0);
        return route.fulfill({ json: { batch: BATCH, data: VIDEOS.slice(offset, offset + 24), next_offset: offset === 0 ? 24 : null } });
      }
      return route.fulfill({ json: {} });
    });
    await page.goto('/discovery/classics/restored');
    const clip = page.getByRole('link', { name: 'Synthetic restoration 2', exact: true });
    await expect(clip).toHaveAttribute('href', /source=restorations&batch=1700002800&visit=/);
    await clip.click();
    await expect(page).toHaveURL(/\/video\/.*source=restorations/);
    await expect(page.getByText('Synthetic restoration 2', { exact: true })).toBeInViewport();
    await expect(page.getByText('Synthetic restoration 3', { exact: true })).toBeVisible();
    await page.mouse.move(width / 2, 450);
    const second = await page.getByText('Synthetic restoration 2', { exact: true }).boundingBox();
    const third = await page.getByText('Synthetic restoration 3', { exact: true }).boundingBox();
    await page.mouse.wheel(0, third!.y - second!.y);
    await expect(page.getByText('Synthetic restoration 3', { exact: true })).toBeInViewport();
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
