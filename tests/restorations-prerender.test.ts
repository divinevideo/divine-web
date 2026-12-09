import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

// The child resolves ./scripts and its Vite root from its cwd, so pin it here
// rather than inherit whichever directory vitest was started from.
const REPO_ROOT = resolve(__dirname, '..');
const RESTORATIONS_URL = 'https://divine.video/discovery/classics/restored';
// The child blocks synchronously, so the test needs more time than the child
// or vitest's 5s default fails it before the child's own limit applies.
const CHILD_TIMEOUT_MS = 15_000;
const TEST_TIMEOUT_MS = CHILD_TIMEOUT_MS + 5_000;
// A developer's gitignored .env.production.local outranks .env.production, so
// the committed default is only observable when that file leaves the flag alone.
const LOCAL_ENV_FILE = resolve(REPO_ROOT, '.env.production.local');
const LOCAL_FLAG_OVERRIDE = existsSync(LOCAL_ENV_FILE)
  && /^\s*(?:export\s+)?VITE_POPULAR_RESTORATIONS_ENABLED\s*=/m.test(readFileSync(LOCAL_ENV_FILE, 'utf8'));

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
  `], { cwd: REPO_ROOT, env, encoding: 'utf8', timeout: CHILD_TIMEOUT_MS });
}

describe('production prerender defaults', () => {
  it.skipIf(LOCAL_FLAG_OVERRIDE)('includes Popular restorations in the sitemap with no flag supplied', () => {
    expect(buildPrerenderSitemap()).toContain(`<loc>${RESTORATIONS_URL}</loc>`);
  }, TEST_TIMEOUT_MS);

  it('omits Popular restorations when the flag is explicitly false', () => {
    expect(buildPrerenderSitemap('false')).not.toContain(`<loc>${RESTORATIONS_URL}</loc>`);
  }, TEST_TIMEOUT_MS);

  // Actions exports a deleted or blank repository variable as an empty string,
  // and Vite lets that override .env.production.
  it('omits Popular restorations when the flag is set but empty', () => {
    expect(buildPrerenderSitemap('')).not.toContain(`<loc>${RESTORATIONS_URL}</loc>`);
  }, TEST_TIMEOUT_MS);
});
