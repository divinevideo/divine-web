// ABOUTME: Fastly Compute entry point for divine-web static site.
// ABOUTME: Wires Fastly KVStore, SecretStore, PublisherServer, env, and named backends into the shared edgeHandler.

/// <reference types="@fastly/js-compute" />
import { env } from 'fastly:env';
import { KVStore } from 'fastly:kv-store';
import { SecretStore } from 'fastly:secret-store';
import { PublisherServer } from '@fastly/compute-js-static-publish';
import rc from '../static-publish.rc.js';
import { createEdgeHandler } from './edgeHandler.js';
import { readPublishedStaticFile, readPublishedStaticIndex } from './staticContent.js';

const publisherServer = PublisherServer.fromStaticPublishRc(rc);

function createFastlyRuntime() {
  return {
    platform: 'fastly',
    enableRouterFeatures: false,
    apexDomains: ['dvine.video', 'divine.video'],
    extraVaryHeaders: [],

    getEnv(name) {
      return env(name);
    },

    async lookupUsername(username) {
      const store = new KVStore('divine-names');
      const entry = await store.get(`user:${username}`);
      if (!entry) return { status: 'not_found' };
      return { status: 'ok', user: JSON.parse(await entry.text()) };
    },

    async getSecret(name) {
      const store = new SecretStore('divine_web_secrets');
      const entry = await store.get(name);
      return entry ? entry.plaintext() : null;
    },

    getContentCache() {
      return new KVStore('divine-web-content');
    },

    serveStaticRequest(request) {
      return publisherServer.serveRequest(request);
    },

    readStaticFile(pathname, options) {
      return readPublishedStaticFile(pathname, options);
    },

    readStaticIndex(options) {
      return readPublishedStaticIndex(options);
    },

    fetchBackend(backendName, url, init) {
      return fetch(url, { ...(init || {}), backend: backendName });
    },
  };
}

const handleRequest = createEdgeHandler(createFastlyRuntime());

addEventListener('fetch', (event) => event.respondWith(handleRequest(event)));
