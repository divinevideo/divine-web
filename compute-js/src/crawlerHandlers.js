// ABOUTME: Fastly Compute wrapper over crawlerHandlersCore.js for backwards compatibility.
// ABOUTME: Supplies the default Fastly KVStore and named backend adapter when no runtime is injected.

import { KVStore } from 'fastly:kv-store';
import {
  handleApexOgTags,
  handleAtUsernameOgWithRuntime,
  handleDiscoveryOgTags,
  handleHashtagOgTags,
  handleSearchOgTags,
  isVanishedProfile,
} from './crawlerHandlersCore.js';

export {
  handleApexOgTags,
  handleDiscoveryOgTags,
  handleHashtagOgTags,
  handleSearchOgTags,
  isVanishedProfile,
};

function createDefaultFastlyCrawlerRuntime() {
  return {
    async lookupUsername(username) {
      const namesStore = new KVStore('divine-names');
      const entry = await namesStore.get(`user:${username}`);
      if (!entry) return { status: 'not_found' };
      return { status: 'ok', user: JSON.parse(await entry.text()) };
    },
    fetchBackend(backend, url, init = {}) {
      return fetch(url, { ...init, backend });
    },
  };
}

export async function handleAtUsernameOg(username, url, runtime) {
  return handleAtUsernameOgWithRuntime(username, url, runtime || createDefaultFastlyCrawlerRuntime());
}
