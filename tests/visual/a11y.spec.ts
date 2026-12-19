import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const PUBKEY = 'a'.repeat(64);
const ROUTES = [
  '/',
  '/discovery',
  '/search',
  '/archive',
  '/merch',
  '/family',
  '/age-review',
  '/kids',
  '/download',
  '/exit/start',
  `/profile/${PUBKEY}`,
  `/profile/${PUBKEY}/lists`,
  `/people-lists/${PUBKEY}/friends`,
  `/list/${PUBKEY}/favorites`,
  '/__brand-preview',
];

// Both schemes, because a contrast bug can exist in one and not the other.
// The app's default theme is "system", so emulating the media preference is
// what actually drives it — see the guard inside the test.
const COLOR_SCHEMES = ['light', 'dark'] as const;

for (const scheme of COLOR_SCHEMES) {
  for (const route of ROUTES) {
    test(`a11y (${scheme}): ${route} has no WCAG 2.1 A/AA violations`, async ({ page }) => {
      test.setTimeout(60_000); // discovery + search do a fair bit of fetching
      await page.emulateMedia({ colorScheme: scheme });
      if (route === '/archive') {
        await page.route('**/api/stats', (statsRoute) => statsRoute.fulfill({
          json: { total_events: 150_000_000, total_videos: 125_500_000, vine_videos: 124_552_504 },
        }));
      }
      await page.goto(route, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('body')).toBeVisible();
      if (route === '/archive') {
        await expect(page.getByRole('heading', { name: '125 Million Vines, Restored' })).toBeVisible();
        await expect(page.getByText(/classic Vines currently indexed in the Divine archive/)).toBeVisible();
      }
      // Without this the dark run silently degrades into a second light run the
      // moment the default theme stops following the system preference, and the
      // suite would report dark-mode coverage it no longer has.
      await expect(page.locator('html')).toHaveClass(new RegExp(`(^|\\s)${scheme}(\\s|$)`));
      // The theme flip animates link colors, so axe could sample a transient
      // color between the light and dark palettes. Snap to the final state.
      await page.addStyleTag({
        content: '*, *::before, *::after { transition: none !important; animation: none !important; }',
      });
      const builder = new AxeBuilder({ page })
        .exclude('iframe[src*="youtube"]')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']);
      // Color-swatch chips on the brand-preview page are reference tiles, not
      // content; their visible label is decorative. Axe's color-contrast rule
      // doesn't meaningfully apply — skip it on those elements only.
      if (route === '/__brand-preview') {
        builder.exclude('[data-axe-skip="color-contrast"]');
      }
      const results = await builder.analyze();

      if (results.violations.length > 0) {
        for (const v of results.violations) {
          console.log(`[${v.impact?.toUpperCase() ?? '?'}] ${v.id}: ${v.description}`);
          for (const n of v.nodes.slice(0, 3)) {
            console.log(`   ${n.target.join(' > ')}`);
          }
        }
      }
      expect(results.violations).toEqual([]);
    });
  }
}
