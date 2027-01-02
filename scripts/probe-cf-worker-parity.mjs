#!/usr/bin/env node
// ABOUTME: Read-only parity probe comparing a Cloudflare Worker deployment against live Fastly divine-web + divine-router.
// ABOUTME: Uses X-Original-Host against a workers.dev preview URL (or --direct for custom domains) without mutating anything.

const DEFAULT_USER = 'rabble';
const UNKNOWN_USER = 'definitely-not-a-real-user-parity-check';

function parseArgs(argv) {
  const opts = {
    target: '',
    user: DEFAULT_USER,
    direct: false,
    timeoutMs: 10000,
    json: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--direct') {
      opts.direct = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg.startsWith('--target=')) {
      opts.target = arg.slice('--target='.length);
    } else if (arg === '--target' && argv[i + 1]) {
      opts.target = argv[++i];
    } else if (arg.startsWith('--worker-url=')) {
      opts.target = arg.slice('--worker-url='.length);
    } else if (arg === '--worker-url' && argv[i + 1]) {
      opts.target = argv[++i];
    } else if (arg.startsWith('--user=')) {
      opts.user = arg.slice('--user='.length);
    } else if (arg === '--user' && argv[i + 1]) {
      opts.user = argv[++i];
    } else if (arg.startsWith('--timeout=')) {
      opts.timeoutMs = Number.parseInt(arg.slice('--timeout='.length), 10) || 10000;
    } else if (!arg.startsWith('-') && !opts.target) {
      opts.target = arg;
    }
  }

  return opts;
}

export function buildParityCases(user = DEFAULT_USER) {
  const googlebot = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
  const twitterbot = 'Twitterbot/1.0';
  const browser = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36';

  return [
    { name: 'apex / (browser)', host: 'divine.video', path: '/', ua: browser },
    { name: 'apex / (Googlebot)', host: 'divine.video', path: '/', ua: googlebot },
    { name: 'apex / (Twitterbot)', host: 'divine.video', path: '/', ua: twitterbot },
    { name: 'apex /discovery/hot (Googlebot)', host: 'divine.video', path: '/discovery/hot', ua: googlebot },
    { name: 'apex /discovery/hot (Twitterbot)', host: 'divine.video', path: '/discovery/hot', ua: twitterbot },
    { name: 'creator subdomain /', host: `${user}.divine.video`, path: '/', ua: browser },
    { name: 'creator subdomain NIP-05', host: `${user}.divine.video`, path: '/.well-known/nostr.json?name=_', ua: browser },
    { name: 'creator subdomain atproto-did', host: `${user}.divine.video`, path: '/.well-known/atproto-did', ua: browser },
    { name: 'unknown subdomain /', host: `${UNKNOWN_USER}.divine.video`, path: '/', ua: browser, expectStatus: 404, expectNoStore: true },
    { name: 'unknown subdomain NIP-05', host: `${UNKNOWN_USER}.divine.video`, path: '/.well-known/nostr.json?name=_', ua: browser, expectNoStore: true },
    { name: 'retired invite.divine.video', host: 'invite.divine.video', path: '/', ua: browser, expectStatus: 410 },
    { name: 'www.divine.video redirect', host: 'www.divine.video', path: '/discovery?src=probe', ua: browser, expectStatus: 301 },
    { name: 'www.divine.video AASA (no redirect)', host: 'www.divine.video', path: '/.well-known/apple-app-site-association', ua: browser, expectStatus: 200 },
    { name: 'dvines.org /', host: 'dvines.org', path: '/', ua: browser, expectStatus: 200 },
    { name: 'dvines.org NIP-05 (200 no redirect)', host: 'dvines.org', path: `/.well-known/nostr.json?name=${encodeURIComponent(user)}`, ua: browser, expectStatus: 200 },
    { name: 'creator dvines.org NIP-05', host: `${user}.dvines.org`, path: '/.well-known/nostr.json?name=_', ua: browser, expectStatus: 200 },
    { name: 'dvine.video /', host: 'dvine.video', path: '/', ua: browser, expectStatus: 200 },
    { name: 'www.dvine.video redirect', host: 'www.dvine.video', path: '/?ref=probe', ua: browser, expectStatus: 301 },
    { name: 'apex NIP-05', host: 'divine.video', path: `/.well-known/nostr.json?name=${encodeURIComponent(user)}`, ua: browser, expectStatus: 200 },
    { name: 'apex WebFinger', host: 'divine.video', path: `/.well-known/webfinger?resource=acct:${encodeURIComponent(user)}@divine.video`, ua: browser, expectStatus: 200 },
    { name: 'apex lnurlp valid', host: 'divine.video', path: `/.well-known/lnurlp/${encodeURIComponent(user)}`, ua: browser },
    { name: 'apex lnurlp traversal blocked', host: 'divine.video', path: '/.well-known/lnurlp/..%2fetc', ua: browser, expectStatus: 404, expectNoStore: true },
    { name: 'apex AASA', host: 'divine.video', path: '/.well-known/apple-app-site-association', ua: browser, expectStatus: 200 },
    { name: 'apex assetlinks', host: 'divine.video', path: '/.well-known/assetlinks.json', ua: browser, expectStatus: 200 },
    { name: '/embed widget (no 308 loop)', host: 'divine.video', path: '/embed', ua: browser, expectStatus: 200, expectBodyIncludes: 'embed-viewer.js' },
    { name: '/embed/ widget (no 308 loop)', host: 'divine.video', path: '/embed/', ua: browser, expectStatus: 200, expectBodyIncludes: 'embed-viewer.js' },
    { name: '/api/auth/time', host: 'divine.video', path: '/api/auth/time', ua: browser, expectStatus: 204, expectNoStore: true },
    { name: '/about redirect', host: 'divine.video', path: '/about', ua: browser, expectStatus: 301 },
    { name: '/press redirect', host: 'divine.video', path: '/press', ua: browser, expectStatus: 301 },
    { name: '/news redirect', host: 'divine.video', path: '/news', ua: browser, expectStatus: 301 },
    { name: '/discord redirect', host: 'divine.video', path: '/discord', ua: browser, expectStatus: 302 },
    { name: '/faq prerendered page', host: 'divine.video', path: '/faq', ua: browser, expectStatus: 200 },
    { name: '/account-portability -> /exit', host: 'divine.video', path: '/account-portability?from=probe', ua: browser, expectStatus: 301 },
    { name: '/feed/latest RSS', host: 'divine.video', path: '/feed/latest', ua: browser, expectStatus: 200 },
  ];
}

async function probeEndpoint(url, headers, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: controller.signal,
    });
    const text = await resp.text();
    return {
      ok: true,
      status: resp.status,
      location: resp.headers.get('location') || '',
      contentType: (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase(),
      cacheControl: resp.headers.get('cache-control') || '',
      vary: resp.headers.get('vary') || '',
      divineTime: resp.headers.get('x-divine-time') || '',
      csp: resp.headers.get('content-security-policy') || '',
      bodyText: text,
      bodyPreview: text.slice(0, 512),
    };
  } catch (err) {
    return {
      ok: false,
      error: err?.message || String(err),
      status: 0,
      location: '',
      contentType: '',
      cacheControl: '',
      vary: '',
      divineTime: '',
      csp: '',
      bodyText: '',
      bodyPreview: '',
    };
  } finally {
    clearTimeout(timer);
  }
}

function compareCase(testCase, fastly, cf) {
  const issues = [];

  if (!cf.ok) {
    issues.push(`CF error: ${cf.error}`);
  }
  if (!fastly.ok) {
    issues.push(`Fastly error: ${fastly.error}`);
  }
  if (cf.ok && fastly.ok) {
    if (testCase.expectStatus !== undefined && cf.status !== testCase.expectStatus) {
      issues.push(`CF status ${cf.status} != expected ${testCase.expectStatus}`);
    } else if (testCase.expectStatus === undefined && cf.status !== fastly.status) {
      issues.push(`status mismatch: CF=${cf.status} Fastly=${fastly.status}`);
    }

    if (fastly.location && cf.location !== fastly.location) {
      issues.push(`location mismatch: CF="${cf.location}" Fastly="${fastly.location}"`);
    }

    if (cf.status === 200 && fastly.status === 200 && fastly.contentType && cf.contentType !== fastly.contentType) {
      issues.push(`content-type mismatch: CF="${cf.contentType}" Fastly="${fastly.contentType}"`);
    }

    if (testCase.expectNoStore && !cf.cacheControl.toLowerCase().includes('no-store')) {
      issues.push(`missing no-store on CF Cache-Control="${cf.cacheControl}"`);
    }

    if (testCase.expectBodyIncludes && !cf.bodyText.includes(testCase.expectBodyIncludes)) {
      issues.push(`CF body missing "${testCase.expectBodyIncludes}"`);
    }

    if (cf.status === 200 && cf.contentType === 'text/html') {
      const lowerHead = cf.bodyPreview.trimStart().toLowerCase();
      if (!lowerHead.includes('<!doctype html') && !lowerHead.includes('<html')) {
        issues.push('CF 200 text/html body does not look like valid uncompressed HTML');
      }
    }

    if (testCase.path === '/api/auth/time' && !cf.divineTime) {
      issues.push('CF missing X-Divine-Time header');
    }

    if (!cf.vary.toLowerCase().includes('host')) {
      issues.push(`CF missing Host in Vary="${cf.vary}"`);
    }
  }

  return issues;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.target) {
    console.error('Usage: node scripts/probe-cf-worker-parity.mjs --target=https://<worker>.workers.dev [--user=rabble] [--direct] [--json]');
    process.exit(2);
  }

  const targetOrigin = opts.target.replace(/\/+$/, '');
  const cases = buildParityCases(opts.user);
  const results = [];
  let failures = 0;

  for (const testCase of cases) {
    const fastlyUrl = `https://${testCase.host}${testCase.path}`;
    const cfUrl = opts.direct
      ? `https://${testCase.host}${testCase.path}`
      : `${targetOrigin}${testCase.path}`;
    const cfHeaders = {
      'User-Agent': testCase.ua,
      ...(opts.direct ? {} : { 'X-Original-Host': testCase.host, 'X-Forwarded-Host': testCase.host }),
    };

    const [fastly, cf] = await Promise.all([
      probeEndpoint(fastlyUrl, { 'User-Agent': testCase.ua }, opts.timeoutMs),
      probeEndpoint(cfUrl, cfHeaders, opts.timeoutMs),
    ]);

    const issues = compareCase(testCase, fastly, cf);
    const passed = issues.length === 0;
    if (!passed) failures++;

    results.push({
      name: testCase.name,
      host: testCase.host,
      path: testCase.path,
      passed,
      fastly: { status: fastly.status, location: fastly.location, contentType: fastly.contentType },
      cf: { status: cf.status, location: cf.location, contentType: cf.contentType, cacheControl: cf.cacheControl, vary: cf.vary },
      issues,
    });
  }

  if (opts.json) {
    console.log(JSON.stringify({ target: targetOrigin, total: results.length, failures, results }, null, 2));
  } else {
    console.log(`Cloudflare Worker Parity Probe -> ${targetOrigin}\n`);
    for (const row of results) {
      const badge = row.passed ? 'PASS' : 'FAIL';
      console.log(
        `[${badge}] ${row.name} (${row.host}${row.path}) | Fastly=${row.fastly.status} (${row.fastly.contentType || row.fastly.location}) | CF=${row.cf.status} (${row.cf.contentType || row.cf.location})`,
      );
      for (const issue of row.issues) {
        console.log(`       -> ${issue}`);
      }
    }
    console.log(`\nSummary: ${results.length - failures}/${results.length} passed, ${failures} failed.`);
  }

  process.exit(failures > 0 ? 1 : 0);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
