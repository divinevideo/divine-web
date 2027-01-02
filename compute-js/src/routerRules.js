// ABOUTME: Pure routing, host classification, and identity helpers ported from divine-router.
// ABOUTME: Shared by the Cloudflare Worker migration so divine-web can retire both Fastly services.

import { uncacheableHostResponse } from './hostCachePolicy.js';
import { isSearchCrawler } from './searchCrawler.js';

export const OWNED_APEX_DOMAINS = ['divine.video', 'dvines.org', 'dvine.video'];
export const CANONICAL_WEBFINGER_DOMAIN = 'divine.video';
export const CANONICAL_LNURLP_HOST = 'divine.video';

export const RETIRED_SYSTEM_SUBDOMAINS = new Set(['stream', 'invite']);

// System subdomains that must never be treated as creator usernames.
export const SYSTEM_SUBDOMAINS = new Set([
  'www',
  'api',
  'api2',
  'relay2',
  'cdn',
  'admin',
  'support',
  'relay',
  'analytics',
  'blossom',
  'funnel',
  'stream',
  'media',
  'gateway',
  'names',
  'login',
  'pds',
  'feed',
  'labeler',
  'invite',
]);

// Mirrors SOCIAL_CRAWLER_PATTERNS in divine-router/src/main.rs.
export const SOCIAL_CRAWLER_PATTERNS = [
  'facebookexternalhit',
  'twitterbot',
  'linkedinbot',
  'slackbot',
  'discordbot',
  'telegrambot',
  'whatsapp',
  'signal',
  'embedly',
  'quora link preview',
  'showyoubot',
  'outbrain',
  'pinterestbot',
  'pinterest/0.',
  'vkshare',
  'w3c_validator',
  'facebot',
  'ia_archiver',
];

// Mirrors BLOCKED_SCRAPER_USER_AGENTS in divine-router/src/main.rs.
export const BLOCKED_SCRAPER_USER_AGENTS = [
  'gptbot',
  'claudebot',
  'anthropic-ai',
  'bytespider',
  'amazonbot',
  'meta-externalagent',
  'facebookbot',
  'googleother',
  'googleother-image',
  'googleother-video',
  'ccbot',
  'petalbot',
  'semrushbot',
  'ahrefsbot',
  'mj12bot',
  'dotbot',
  'dataforseobot',
  'blexbot',
  'diffbot',
  'applebot-extended',
  'scrapy',
  'imagesiftbot',
  'youbot',
  'cohere-ai',
  'cohere-training-data-crawler',
  'ai2bot',
  'ai2bot-dolma',
  'timpibot',
  'omgilibot',
  'webzio-extended',
  'deepseekbot',
  'pangubot',
];

const BLOCKED_SCRAPER_SET = new Set(BLOCKED_SCRAPER_USER_AGENTS);

// Mirrors ASSISTANT_GUIDE_ONLY_USER_AGENTS in divine-router/src/main.rs.
export const ASSISTANT_GUIDE_ONLY_USER_AGENTS = [
  'chatgpt-user',
  'oai-searchbot',
  'claude-web',
  'claude-user',
  'claude-searchbot',
  'meta-externalfetcher',
  'perplexitybot',
];

const ASSISTANT_GUIDE_ONLY_SET = new Set(ASSISTANT_GUIDE_ONLY_USER_AGENTS);

// Mirrors STATIC_PUBLIC_INFO_PATHS in divine-router/src/main.rs.
export const STATIC_PUBLIC_INFO_PATHS = new Set([
  '/safety',
  '/terms',
  '/privacy',
  '/dmca',
  '/delete-account',
  '/about',
  '/press',
  '/news',
  '/media-resources',
  '/news/vine-revisited',
  '/faq',
  '/services',
  '/support',
  '/authenticity',
  '/human-created',
  '/proofmode',
  '/open-source',
  '/kids',
  '/age-review',
  '/download',
  '/exit',
  '/account-portability',
  '/get-embed',
  '/merch',
  '/supporters',
  '/family',
  '/family/talking-to-your-teen',
  '/family/media-plan',
  '/family/when-something-goes-wrong',
  '/family/safety-tools',
]);

function userAgentMatchesAnyToken(userAgent, tokenSet) {
  const segments = String(userAgent || '').split(/[^a-zA-Z0-9_-]+/);
  for (const seg of segments) {
    if (seg && tokenSet.has(seg.toLowerCase())) {
      return true;
    }
  }
  return false;
}

export function isBlockedScraperUserAgent(userAgent) {
  const ua = String(userAgent || '');
  if (!ua) return false;
  if (ua.toLowerCase().includes('reflectionbot')) return true;
  return userAgentMatchesAnyToken(ua, BLOCKED_SCRAPER_SET);
}

export function isAssistantGuideOnlyUserAgent(userAgent) {
  const ua = String(userAgent || '');
  if (!ua) return false;
  return userAgentMatchesAnyToken(ua, ASSISTANT_GUIDE_ONLY_SET);
}

function isOwnedWebHost(hostname) {
  const normalized = normalizeHostname(hostname);
  const bare = normalized.startsWith('www.') ? normalized.slice(4) : normalized;
  return isOwnedApexDomain(bare);
}

function isStaticPublicInfoPath(pathname) {
  const trimmed = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  return STATIC_PUBLIC_INFO_PATHS.has(trimmed);
}

export function isScraperExemptPath(host, pathname) {
  if (String(pathname || '').split('/').includes('..')) {
    return false;
  }
  const hostname = normalizeHostname(host);
  const hostClass = classifyHost(hostname);
  return pathname.startsWith('/.well-known/')
    || (pathname === '/robots.txt' && hostClass.kind !== 'Username')
    || (isOwnedApexDomain(hostname) && isActivityPubPath(pathname))
    || (isOwnedWebHost(hostname) && isStaticPublicInfoPath(pathname));
}

export function shouldBlockScraperForHost(host, method, pathname, userAgent) {
  const upperMethod = String(method || 'GET').toUpperCase();
  if (upperMethod === 'OPTIONS' || isScraperExemptPath(host, pathname)) {
    return false;
  }
  if (!userAgent) return false;
  if (isBlockedScraperUserAgent(userAgent)) {
    return true;
  }
  if (isAssistantGuideOnlyUserAgent(userAgent)) {
    const isAssistantGuideReq = pathname === '/llms.txt' && (upperMethod === 'GET' || upperMethod === 'HEAD');
    const hostClass = classifyHost(host);
    return !isAssistantGuideReq || hostClass.kind === 'Username';
  }
  return false;
}

export function blockedScraperResponse() {
  return uncacheableHostResponse('Forbidden\n', 403, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Vary': 'User-Agent',
  });
}

/**
 * Lowercase hostname, strip numeric :port and trailing DNS root dot.
 */
export function normalizeHostname(host = '') {
  const raw = String(host).trim();
  if (!raw) return '';
  const colonIdx = raw.lastIndexOf(':');
  const withoutPort = colonIdx !== -1 && /^\d+$/.test(raw.slice(colonIdx + 1))
    ? raw.slice(0, colonIdx)
    : raw;
  return withoutPort.replace(/\.+$/, '').toLowerCase();
}

export function isOwnedApexDomain(hostname) {
  const normalized = normalizeHostname(hostname);
  return OWNED_APEX_DOMAINS.includes(normalized);
}

/**
 * Classify a host across divine.video, dvines.org, and dvine.video.
 */
export function classifyHost(host) {
  const hostname = normalizeHostname(host);
  for (const apex of OWNED_APEX_DOMAINS) {
    if (hostname === apex) {
      return { kind: 'Apex', apexDomain: apex };
    }
    if (hostname.endsWith(`.${apex}`)) {
      const prefix = hostname.slice(0, -(apex.length + 1));
      if (!prefix || prefix.includes('.')) {
        return { kind: 'MultiLevel', apexDomain: apex };
      }
      if (SYSTEM_SUBDOMAINS.has(prefix)) {
        return { kind: 'System', subdomain: prefix, apexDomain: apex };
      }
      return { kind: 'Username', username: prefix, apexDomain: apex };
    }
  }
  return { kind: 'Apex', apexDomain: null };
}

export function isRetiredSystemSubdomain(subdomain) {
  return RETIRED_SYSTEM_SUBDOMAINS.has(String(subdomain || '').toLowerCase());
}

export function retiredSystemResponse() {
  return uncacheableHostResponse('Gone\n', 410, {
    'Content-Type': 'text/plain; charset=utf-8',
  });
}

export function isShortLinkPath(pathname) {
  return pathname === '/l'
    || pathname.startsWith('/l/')
    || pathname === '/api/links'
    || pathname.startsWith('/api/links/');
}

export function isShortLinkRoute(host, pathname, allowPreviewHost = false) {
  const hostname = normalizeHostname(host);
  const hostAllowed = hostname === 'divine.video'
    || hostname === 'www.divine.video'
    || (allowPreviewHost && !isOwnedHost(hostname));
  return hostAllowed && isShortLinkPath(pathname);
}

export function isOwnedHost(host) {
  const hostname = normalizeHostname(host);
  return OWNED_APEX_DOMAINS.some((apex) => hostname === apex || hostname.endsWith(`.${apex}`));
}

/**
 * Percent-decode raw path bytes without throwing on malformed escapes,
 * matching percent_decode_path in divine-router/src/main.rs.
 */
export function percentDecodePath(raw) {
  const bytes = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '%' && i + 2 < raw.length) {
      const hex = raw.slice(i + 1, i + 3);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        bytes.push(Number.parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    const code = raw.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else {
      const encoded = new TextEncoder().encode(raw[i]);
      for (const b of encoded) bytes.push(b);
    }
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(bytes));
}

/**
 * Single-segment traversal guard for LUD-16 Lightning address lookups
 * matching divine-router PR #52 (is_lnurlp_path).
 */
export function isLnurlpPath(pathname) {
  const prefix = '/.well-known/lnurlp/';
  if (!pathname.startsWith(prefix)) return false;
  const rawName = pathname.slice(prefix.length);
  if (!rawName || rawName.includes('/')) return false;

  const decoded = percentDecodePath(rawName);
  if (!decoded || decoded === '.' || decoded === '..') return false;
  if (decoded.includes('/') || decoded.includes('\\')) return false;

  for (let i = 0; i < decoded.length; i++) {
    const code = decoded.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

export function isLnurlpRoute(host, method, pathname) {
  const hostname = normalizeHostname(host);
  const upperMethod = String(method || 'GET').toUpperCase();
  return hostname === CANONICAL_LNURLP_HOST
    && (upperMethod === 'GET' || upperMethod === 'HEAD')
    && isLnurlpPath(pathname);
}

export function isActivityPubPath(pathname) {
  return pathname === '/ap'
    || pathname.startsWith('/ap/')
    || pathname === '/.well-known/nodeinfo'
    || pathname === '/nodeinfo'
    || pathname.startsWith('/nodeinfo/');
}

/**
 * Parse RFC 7033 WebFinger ?resource= parameter.
 * On apex hosts, accepts acct:<user>@<owned-apex> or <user>.
 * On a creator subdomain, also accepts acct:<user>@<subdomain>.<owned-apex>
 * and acct:_@<subdomain>.<owned-apex>, scoping lookups to that subdomain user.
 */
export function parseWebFingerResource(resource, subdomainContext = null) {
  const raw = String(resource || '');
  const acct = raw.startsWith('acct:') ? raw.slice('acct:'.length) : raw;
  const atIdx = acct.indexOf('@');
  const user = (atIdx === -1 ? acct : acct.slice(0, atIdx)).toLowerCase();

  if (!user) {
    return { kind: 'BadRequest' };
  }

  if (atIdx !== -1) {
    const host = normalizeHostname(acct.slice(atIdx + 1));
    if (subdomainContext) {
      const subLower = subdomainContext.toLowerCase();
      const isSubdomainHost = OWNED_APEX_DOMAINS.some((apex) => host === `${subLower}.${apex}`);
      if (isSubdomainHost) {
        if (user === '_' || user === subLower) {
          return { kind: 'Lookup', user: subLower };
        }
        return { kind: 'NotFound' };
      }
      if (!isOwnedApexDomain(host) || user !== subLower) {
        return { kind: 'NotFound' };
      }
      return { kind: 'Lookup', user: subLower };
    }

    if (!isOwnedApexDomain(host)) {
      return { kind: 'NotFound' };
    }
  } else if (subdomainContext) {
    const subLower = subdomainContext.toLowerCase();
    if (user !== '_' && user !== subLower) {
      return { kind: 'NotFound' };
    }
    return { kind: 'Lookup', user: subLower };
  }

  return { kind: 'Lookup', user };
}

export function buildWebFingerJrd(user) {
  const normalized = user.toLowerCase();
  const actor = `https://${CANONICAL_WEBFINGER_DOMAIN}/ap/users/${normalized}`;
  const profile = `https://${normalized}.${CANONICAL_WEBFINGER_DOMAIN}`;

  return {
    subject: `acct:${normalized}@${CANONICAL_WEBFINGER_DOMAIN}`,
    aliases: [profile, actor],
    links: [
      { rel: 'http://webfinger.net/rel/profile-page', type: 'text/html', href: profile },
      { rel: 'self', type: 'application/activity+json', href: actor },
    ],
  };
}

export function webFingerBadRequestResponse() {
  return uncacheableHostResponse('{"error":"missing or malformed resource"}', 400, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
  });
}

export function webFingerNotFoundResponse() {
  return uncacheableHostResponse('{"error":"not found"}', 404, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
  });
}

export function buildAtprotoDidResponse(userData) {
  if (
    userData
    && userData.status === 'active'
    && userData.atproto_state === 'ready'
    && typeof userData.atproto_did === 'string'
    && userData.atproto_did.length > 0
  ) {
    return new Response(userData.atproto_did, {
      status: 200,
      headers: {
        'Content-Type': 'text/plain',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
      },
    });
  }

  return uncacheableHostResponse('', 404, {
    'Content-Type': 'text/plain',
  });
}

export function usernameLookupUnavailableResponse() {
  return uncacheableHostResponse('Service Unavailable', 503, {
    'Content-Type': 'text/plain; charset=utf-8',
  });
}

export function classifyClientClass(userAgent) {
  if (!userAgent) return 'browser';
  const normalized = String(userAgent).toLowerCase();
  if (isSearchCrawler(normalized)) return 'search';
  if (SOCIAL_CRAWLER_PATTERNS.some((pattern) => normalized.includes(pattern))) return 'social';
  return 'browser';
}
