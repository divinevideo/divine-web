import { KVStore } from 'fastly:kv-store';

const DEFAULT_CONTENT_STORE = 'divine-web-content';
const DEFAULT_PUBLISH_ID = 'default';
const DEFAULT_COLLECTION = 'live';

function normalizeStaticPath(pathname) {
  return pathname.startsWith('/') ? pathname : `/${pathname}`;
}

export function hasViteEntryScript(html) {
  return /\/assets\/index-[^"']+\.js/.test(html);
}

export function extractStaticAssetsFromHtml(html) {
  const source = String(html);
  const scriptSources = [...source.matchAll(/<script\b[^>]*\bsrc=(["'])([^"']+\.js)\1[^>]*>/gi)]
    .map(match => match[2]);
  const mainJs = scriptSources.find(src => /\/assets\/index-[^/"']+\.js$/.test(src)) || null;
  if (!mainJs) return null;

  const cssSources = [...source.matchAll(/<link\b[^>]*\bhref=(["'])([^"']+\.css)\1[^>]*>/gi)]
    .map(match => match[2]);

  const modulePreloads = [];
  const seenPreloads = new Set([mainJs]);
  for (const match of source.matchAll(/<link\b[^>]*>/gi)) {
    const tag = match[0];
    if (!/\brel=(["'])modulepreload\1/i.test(tag)) continue;
    const hrefMatch = tag.match(/\bhref=(["'])([^"']+\.js)\1/i);
    const href = hrefMatch?.[2];
    if (href && !seenPreloads.has(href)) {
      seenPreloads.add(href);
      modulePreloads.push(href);
    }
  }

  return {
    mainJs,
    mainCss: cssSources[0] || '',
    modulePreloads,
  };
}

export async function readPublishedStaticIndex(options = {}) {
  const {
    store = new KVStore(DEFAULT_CONTENT_STORE),
    publishId = DEFAULT_PUBLISH_ID,
    collection = DEFAULT_COLLECTION,
  } = options;
  const indexEntry = await store.get(`${publishId}_index_${collection}`);
  if (!indexEntry) {
    throw new Error(`Content index not found: ${publishId}_index_${collection}`);
  }
  return JSON.parse(await indexEntry.text());
}

export async function readPublishedStaticFile(pathname, options = {}) {
  const { store = new KVStore(DEFAULT_CONTENT_STORE), publishId = DEFAULT_PUBLISH_ID, index } = options;
  const normalizedPathname = normalizeStaticPath(pathname);
  const kvIndex = index ?? await readPublishedStaticIndex({ ...options, store });
  const asset = kvIndex[normalizedPathname];
  if (!asset?.key) {
    throw new Error(`${normalizedPathname} not in content index`);
  }

  const [algorithm, hash] = asset.key.split(':');
  if (algorithm !== 'sha256' || !hash) {
    throw new Error(`Unsupported content key for ${normalizedPathname}: ${asset.key}`);
  }

  const contentKey = `${publishId}_files_sha256_${hash}`;
  const contentEntry = await store.get(contentKey);
  if (!contentEntry) {
    throw new Error(`Content not found: ${contentKey}`);
  }

  return {
    body: await contentEntry.text(),
    asset,
    contentKey,
    sha256: hash,
  };
}
