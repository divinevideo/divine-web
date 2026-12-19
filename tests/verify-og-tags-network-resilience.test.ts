// ABOUTME: Pins verify-og-tags.sh to survive a transient network blip against the live edge
// ABOUTME: One dropped connection out of about 190 must not fail the deploy-gating OG parity audit

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = 'scripts/verify-og-tags.sh';

// Serve the real shell title so stale audit expectations cannot hide in this fixture.
const BRAND_TITLE = (() => {
  const shell = new DOMParser().parseFromString(readFileSync('index.html', 'utf8'), 'text/html');
  const title = shell.querySelector('meta[property="og:title"]')?.getAttribute('content');
  if (!title) throw new Error('Could not read og:title from index.html');
  return title;
})();

// Read from the script so the fixture cannot drift from the route table.
const SCRIPT_SOURCE = readFileSync(SCRIPT, 'utf8');

const SYNTHETIC_NPUB = (() => {
  const match = SCRIPT_SOURCE.match(/^SYNTHETIC_NPUB="([^"]+)"/m);

  if (!match) {
    throw new Error(`Could not read SYNTHETIC_NPUB from ${SCRIPT}`);
  }

  return match[1];
})();

const SINGLE_CRAWLER_CHECK_COUNT = (() => {
  const routesBlock = SCRIPT_SOURCE.match(/^ROUTES=\(\n([\s\S]*?)\n\)/m);
  const tableBlock = SCRIPT_SOURCE.match(/^TABLE_ROUTES=\(\n([\s\S]*?)\n\)/m);

  if (!routesBlock || !tableBlock) {
    throw new Error(`Could not read ROUTES / TABLE_ROUTES from ${SCRIPT}`);
  }

  const routeEntries = [...routesBlock[1].matchAll(/^\s*"([^"]+)"/gm)];
  const tableRoutes = [...tableBlock[1].matchAll(/"([^"]+)"/g)];
  return routeEntries.length + tableRoutes.length;
})();

/** Body that satisfies every assertion the script makes, for every route. */
function pageFor(baseUrl: string, requestPath: string, forceShellFallback = false): string {
  const title = forceShellFallback || requestPath === '/' || requestPath.includes(SYNTHETIC_NPUB)
    ? BRAND_TITLE
    : 'Test Route Title';

  return [
    '<!doctype html><html><head>',
    `<meta property="og:title" content="${title}">`,
    `<meta property="og:url" content="${baseUrl}${requestPath}">`,
    '<meta property="og:video" content="https://example.test/v.mp4">',
    '<meta name="twitter:card" content="player">',
    '<meta name="twitter:player" content="https://example.test/embed">',
    '</head><body><video src="https://example.test/v.mp4"></video></body></html>',
  ].join('');
}

type Fixture = {
  baseUrl: string;
  /** Number of connections dropped so far, keyed by path. */
  drops: Map<string, number>;
  server: Server;
};

/**
 * @param dropPlan path -> how many times to drop the connection before serving normally.
 *   Use Infinity for a route that never recovers.
 */
async function startFixture(
  dropPlan: Record<string, number> = {},
  staleHeaderPath?: string,
  transientStatusPath?: string,
  shellFallbackPath?: string,
): Promise<Fixture> {
  const drops = new Map<string, number>();

  const server = createServer((request, response) => {
    const requestPath = request.url ?? '/';
    const pathOnly = requestPath.split('?')[0];
    const budget = dropPlan[pathOnly] ?? 0;
    const dropped = drops.get(pathOnly) ?? 0;

    if (pathOnly === transientStatusPath && dropped === 0) {
      drops.set(pathOnly, 1);
      response.writeHead(503, { 'content-type': 'text/plain' });
      response.end('try again');
      return;
    }

    if (pathOnly === staleHeaderPath && dropped === 0) {
      drops.set(pathOnly, 1);
      response.writeHead(200, {
        'content-length': '10000',
        'content-security-policy': "frame-ancestors 'self' https:",
        'content-type': 'text/html; charset=utf-8',
        'x-robots-tag': 'noindex',
      });
      response.flushHeaders();
      response.write('<!doctype html>');
      setTimeout(() => response.socket?.destroy(), 10);
      return;
    }

    if (dropped < budget) {
      drops.set(pathOnly, dropped + 1);
      request.socket.destroy();
      return;
    }

    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const headers: Record<string, string> = {
      'content-type': 'text/html; charset=utf-8',
    };
    if (pathOnly !== staleHeaderPath) {
      headers['content-security-policy'] = "frame-ancestors 'self' https:";
      headers['x-robots-tag'] = 'noindex';
    }
    response.writeHead(200, headers);
    response.end(request.method === 'HEAD' ? '' : pageFor(baseUrl, requestPath, pathOnly === shellFallbackPath));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    drops,
    server,
  };
}

/**
 * Must stay async: the fixture server shares this process's event loop, so a
 * synchronous spawn would deadlock the audit's own requests.
 */
function runAudit(
  baseUrl: string,
  restorationsFlag: string | null = 'true', // null leaves the variable unset
): Promise<{ output: string; status: number | null }> {
  const env: NodeJS.ProcessEnv = { ...process.env, BASE_URL: baseUrl, UA_ONLY: 'slackbot' };
  delete env.VITE_POPULAR_RESTORATIONS_ENABLED;
  if (restorationsFlag !== null) env.VITE_POPULAR_RESTORATIONS_ENABLED = restorationsFlag;

  return new Promise((resolve) => {
    const child = spawn('bash', [SCRIPT], { env });

    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('close', (status) => resolve({ output, status }));
  });
}

describe('verify-og-tags.sh network resilience', () => {
  let fixture: Fixture | undefined;

  afterEach(async () => {
    if (fixture) {
      // curl leaves keep-alive sockets open; close() alone would wait them out.
      fixture.server.closeAllConnections();
      await new Promise<void>((resolve) => fixture!.server.close(() => resolve()));
      fixture = undefined;
    }
  });

  it('passes when every route responds', async () => {
    fixture = await startFixture();

    const { output, status } = await runAudit(fixture.baseUrl);

    expect(output).toContain('All checks passed.');
    expect(status).toBe(0);
  }, 60_000);

  it('skips the unpublished restorations preview', async () => {
    fixture = await startFixture({}, undefined, undefined, '/discovery/classics/restored');

    const { output, status } = await runAudit(fixture.baseUrl, 'false');

    expect(output).not.toContain('/discovery/classics/restored');
    expect(output).toContain('All checks passed.');
    expect(status).toBe(0);
  }, 60_000);

  it('skips the restorations page when the flag is set but empty, as the build does', async () => {
    fixture = await startFixture({}, undefined, undefined, '/discovery/classics/restored');

    const { output, status } = await runAudit(fixture.baseUrl, '');

    expect(output).not.toContain('/discovery/classics/restored');
    expect(status).toBe(0);
  }, 60_000);

  it('audits the restorations page when the flag is unset, as .env.production enables it', async () => {
    fixture = await startFixture({}, undefined, undefined, '/discovery/classics/restored');

    const { output, status } = await runAudit(fixture.baseUrl, null);

    expect(output).toContain('/discovery/classics/restored');
    expect(output).toContain('og:title is generic brand fallback (no per-route handler fired)');
    expect(status).toBe(1);
  }, 60_000);

  it('rejects a route that unexpectedly serves the current SPA shell title', async () => {
    fixture = await startFixture({}, undefined, undefined, '/category/dance');

    const { output, status } = await runAudit(fixture.baseUrl);

    expect(output).toContain('og:title is generic brand fallback (no per-route handler fired)');
    expect(output).toContain(`FAILED: 1 of ${SINGLE_CRAWLER_CHECK_COUNT} checks did not pass`);
    expect(status).toBe(1);
  }, 60_000);

  it('retries a route whose connection is dropped once', async () => {
    fixture = await startFixture({ '/discovery': 1 });

    const { output, status } = await runAudit(fixture.baseUrl);

    expect(fixture.drops.get('/discovery')).toBe(1);
    expect(output).toContain('recovered after a transient network error');
    expect(output).toContain('All checks passed.');
    expect(status).toBe(0);
  }, 60_000);

  it('reports a persistent connection drop as a network error, not HTTP 000000', async () => {
    fixture = await startFixture({ '/discovery': Number.POSITIVE_INFINITY });

    const { output, status } = await runAudit(fixture.baseUrl);

    expect(output).not.toContain('000000');
    expect(output).toMatch(/network error.*curl exit \d+/);
    expect(output).toContain(`FAILED: 1 of ${SINGLE_CRAWLER_CHECK_COUNT} checks did not pass`);
    expect(status).toBe(1);
  }, 60_000);

  it('does not accept headers from a discarded retry attempt', async () => {
    const embedPath = '/embed/3ca833a0027dd6240b2956dec98643032ff43ee75c0f0cde9d2096186b4b2605';
    fixture = await startFixture({}, embedPath);

    const { output, status } = await runAudit(fixture.baseUrl);

    expect(fixture.drops.get(embedPath)).toBe(1);
    expect(output).toContain('missing Content-Security-Policy: frame-ancestors header');
    expect(output).toContain('missing X-Robots-Tag: noindex header');
    expect(status).toBe(1);
  }, 60_000);

  it('reports a recovered HTTP retry', async () => {
    fixture = await startFixture({}, undefined, '/discovery');

    const { output, status } = await runAudit(fixture.baseUrl);

    expect(fixture.drops.get('/discovery')).toBe(1);
    expect(output).toContain('recovered after a transient HTTP error');
    expect(output).toContain('All checks passed.');
    expect(status).toBe(0);
  }, 60_000);
});
