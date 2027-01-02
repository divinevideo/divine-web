// ABOUTME: Fastly Compute static content reader backed by compute-js-static-publish KV Store.
// ABOUTME: Re-exports pure static asset helpers from staticAssets.js for backwards compatibility.

import { KVStore } from 'fastly:kv-store';
export {
  extractStaticAssetsFromHtml,
  getStaticAssetCacheKey,
  hasViteEntryScript,
} from './staticAssets.js';

const DEFAULT_CONTENT_STORE = 'divine-web-content';
const DEFAULT_PUBLISH_ID = 'default';
const DEFAULT_COLLECTION = 'live';

function normalizeStaticPath(pathname) {
  return pathname.startsWith('/') ? pathname : `/${pathname}`;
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
