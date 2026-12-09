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

function extractHtmlAttribute(tag, attributeName) {
  const match = tag.match(new RegExp(`\\b${attributeName}=(["'])([^"']+)\\1`, 'i'));
  return match ? match[2] : null;
}

export function extractStaticAssetsFromHtml(html) {
  const source = String(html);
  const scriptTags = [...source.matchAll(/<script\b[^>]*>/gi)].map(match => match[0]);
  const scriptEntries = scriptTags
    .map(tag => ({
      src: extractHtmlAttribute(tag, 'src'),
      isModule: /\btype=(["'])module\1/i.test(tag),
    }))
    .filter(({ src }) => src && /\.js$/i.test(src));

  const mainJs = scriptEntries.find(({ src }) => /\/assets\/index-[^/"']+\.js$/.test(src))?.src || null;
  if (!mainJs) return null;

  const extraScripts = [...new Set(
    scriptEntries
      .filter(({ isModule, src }) => isModule && src !== mainJs)
      .map(({ src }) => src),
  )];

  const linkTags = [...source.matchAll(/<link\b[^>]*>/gi)].map(match => match[0]);
  const cssSources = linkTags
    .map(tag => extractHtmlAttribute(tag, 'href'))
    .filter(href => href && /\.css$/i.test(href));

  const modulePreloads = [...new Set(
    linkTags
      .filter(tag => /\brel=(["'])modulepreload\1/i.test(tag))
      .map(tag => extractHtmlAttribute(tag, 'href'))
      .filter(href => href && /\.js$/i.test(href) && href !== mainJs),
  )];

  return {
    mainJs,
    mainCss: cssSources[0] || '',
    modulePreloads,
    extraScripts,
  };
}

export function getStaticAssetCacheKey({ mainJs, mainCss = '', modulePreloads = [], extraScripts = [] }) {
  return JSON.stringify([mainJs, mainCss, modulePreloads, extraScripts]);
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
