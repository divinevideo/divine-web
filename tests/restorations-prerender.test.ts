import { execFileSync } from 'node:child_process';

import { describe, expect, it } from 'vitest';

const RESTORATIONS_URL = 'https://divine.video/discovery/classics/restored';

function buildPrerenderSitemap(flag?: 'false' | ''): string {
  const env = { ...process.env };
  delete env.VITE_POPULAR_RESTORATIONS_ENABLED;
  if (flag !== undefined) env.VITE_POPULAR_RESTORATIONS_ENABLED = flag;

  return execFileSync(process.execPath, ['--input-type=module', '--eval', `
    import { withViteSsr } from './scripts/lib/viteSsr.mjs';

    const sitemap = await withViteSsr(process.cwd(), async (load) => {
      const { resolveAllPageSeoForBuild } = await load('/src/seo/pageSeo.ts');
      const { buildSitemap } = await load('/src/seo/pageFiles.ts');
      return buildSitemap(await resolveAllPageSeoForBuild());
    });
    process.stdout.write(sitemap);
  `], { env, encoding: 'utf8', timeout: 15_000 });
}

describe('production prerender defaults', () => {
  it('includes Popular restorations in the sitemap with no flag supplied', () => {
    expect(buildPrerenderSitemap()).toContain(`<loc>${RESTORATIONS_URL}</loc>`);
  });

  it('omits Popular restorations when the flag is explicitly false', () => {
    expect(buildPrerenderSitemap('false')).not.toContain(`<loc>${RESTORATIONS_URL}</loc>`);
  });

  // Actions exports a deleted or blank repository variable as an empty string,
  // and Vite lets that override .env.production.
  it('omits Popular restorations when the flag is set but empty', () => {
    expect(buildPrerenderSitemap('')).not.toContain(`<loc>${RESTORATIONS_URL}</loc>`);
  });
});
