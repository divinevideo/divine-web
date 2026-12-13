import { describe, expect, it } from 'vitest';

import {
  createIndexedDbWalletStore,
  createMemoryWalletStore,
  emptyWalletState,
  legacyWalletStorageKey,
  type WalletState,
} from './walletStore';

const PUBKEY = 'aa'.repeat(32);
const proof = (secret: string) => ({ id: '009a1f293253e41e', amount: 8, secret, C: `02${'bc'.repeat(32)}` });

/**
 * A small stand-in for IndexedDB: one database, one object store, and
 * transactions that run one after another, each seeing every earlier commit.
 * Two store instances built on the same factory behave like two tabs.
 */
function fakeIndexedDb() {
  const records = new Map<string, unknown>();
  let chain: Promise<void> = Promise.resolve();
  let failNextPut = false;

  const database = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => undefined,
    transaction() {
      const transaction: Record<string, unknown> & { error: Error | null } = { error: null };
      // Filled when the transaction starts running, so it sees every earlier commit.
      let working = new Map<string, unknown>();
      let aborted = false;
      const requests: Array<() => void> = [];
      transaction.abort = () => {
        aborted = true;
      };
      transaction.objectStore = () => ({
        get(key: string) {
          const request: { result?: unknown; onsuccess?: () => void } = {};
          requests.push(() => {
            request.result = structuredClone(working.get(key));
            request.onsuccess?.();
          });
          return request;
        },
        put(value: unknown, key: string) {
          if (failNextPut) {
            failNextPut = false;
            aborted = true;
            transaction.error = new Error('QuotaExceededError');
            return {};
          }
          working.set(key, structuredClone(value));
          return {};
        },
      });
      chain = chain.then(async () => {
        await Promise.resolve();
        working = new Map(records);
        for (let i = 0; i < requests.length; i++) requests[i]();
        if (aborted) {
          (transaction.onabort as (() => void) | undefined)?.();
          return;
        }
        for (const [key, value] of working) records.set(key, value);
        (transaction.oncomplete as (() => void) | undefined)?.();
      });
      return transaction;
    },
  };

  /** Every connection handed out. The browser can close one, after which it takes no more transactions. */
  const connections: Array<typeof database & { closed: boolean; close: () => void; onclose?: () => void; onversionchange?: () => void }> = [];

  const factory = {
    open() {
      const connection = Object.assign(Object.create(database) as typeof database, {
        closed: false,
        close() {
          connection.closed = true;
        },
        transaction() {
          if (connection.closed) throw new DOMException('The database connection is closing.', 'InvalidStateError');
          return database.transaction();
        },
      });
      connections.push(connection);
      const request: { result: typeof connection; onsuccess?: () => void } = { result: connection };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    },
  } as unknown as IDBFactory;

  return {
    factory,
    records,
    connections,
    failNextPut: () => {
      failNextPut = true;
    },
  };
}

function fakeLegacy(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    removeItem: (key: string) => void items.delete(key),
  };
}

describe.each([
  ['in memory', () => createMemoryWalletStore()],
  ['in IndexedDB', () => createIndexedDbWalletStore(PUBKEY, fakeIndexedDb().factory, null)],
])('wallet store %s', (_name, create) => {
  it('starts empty and keeps what is written', async () => {
    const store = create();
    expect(await store.read()).toEqual(emptyWalletState());

    const written = await store.update((state) => {
      state.mints.push('https://mint-1.example.com');
      state.proofs['https://mint-1.example.com'] = [proof('a')];
    });
    expect(written.mints).toEqual(['https://mint-1.example.com']);
    expect(await store.read()).toEqual(written);
  });

  it('hands out copies, so a caller cannot change the stored record by accident', async () => {
    const store = create();
    const read = await store.read();
    read.mints.push('https://not-saved.example.com');
    expect((await store.read()).mints).toEqual([]);
  });
});

describe('IndexedDB wallet store', () => {
  it('applies each change to the latest record, even when two tabs write at once', async () => {
    const { factory } = fakeIndexedDb();
    const tabA = createIndexedDbWalletStore(PUBKEY, factory, null);
    const tabB = createIndexedDbWalletStore(PUBKEY, factory, null);
    const add = (secret: string) => (state: WalletState) => {
      state.proofs.mint = [...(state.proofs.mint ?? []), proof(secret)];
    };

    await Promise.all([tabA.update(add('a')), tabB.update(add('b')), tabA.update(add('c'))]);

    const secrets = (await tabB.read()).proofs.mint.map((p) => p.secret).sort();
    expect(secrets).toEqual(['a', 'b', 'c']);
  });

  it('keeps accounts apart', async () => {
    const { factory } = fakeIndexedDb();
    const mine = createIndexedDbWalletStore(PUBKEY, factory, null);
    const theirs = createIndexedDbWalletStore('bb'.repeat(32), factory, null);
    await mine.update((state) => {
      state.mints.push('https://mint-1.example.com');
    });
    expect((await theirs.read()).mints).toEqual([]);
  });

  it('carries over a record the first version left in localStorage, then removes it', async () => {
    const { factory } = fakeIndexedDb();
    const old = { ...emptyWalletState(), mints: ['https://mint-1.example.com'], proofs: { m: [proof('a')] } };
    const legacy = fakeLegacy({ [legacyWalletStorageKey(PUBKEY)]: JSON.stringify(old) });
    const store = createIndexedDbWalletStore(PUBKEY, factory, legacy);

    // A read shows the old balance but leaves the old record in place until it is safely stored.
    expect((await store.read()).proofs.m).toEqual([proof('a')]);
    expect(legacy.items.size).toBe(1);

    await store.update((state) => {
      state.proofs.m.push(proof('b'));
    });
    expect(legacy.items.size).toBe(0);
    expect((await store.read()).proofs.m.map((p) => p.secret)).toEqual(['a', 'b']);
  });

  it('rechecks token events from the old record before allowing the wallet to delete them', async () => {
    const { factory } = fakeIndexedDb();
    const old = {
      ...emptyWalletState(),
      proofs: { m: [proof('a')] },
      tokenEvents: { m: ['previous-token'] },
      seenTokenEvents: ['previous-token', 'unrelated-token'],
      dirtyMints: ['m'],
    };
    const legacy = fakeLegacy({ [legacyWalletStorageKey(PUBKEY)]: JSON.stringify(old) });
    const store = createIndexedDbWalletStore(PUBKEY, factory, legacy);

    await store.update(() => undefined);

    expect(await store.read()).toMatchObject({
      proofs: old.proofs,
      tokenEvents: {},
      seenTokenEvents: ['unrelated-token'],
      dirtyMints: ['m'],
    });
  });

  it('reports a committed import even when clearing legacy storage fails', async () => {
    const { factory } = fakeIndexedDb();
    const old = { ...emptyWalletState(), proofs: { m: [proof('a')] } };
    const legacy = fakeLegacy({ [legacyWalletStorageKey(PUBKEY)]: JSON.stringify(old) });
    legacy.removeItem = () => { throw new DOMException('Storage access denied', 'SecurityError'); };
    const store = createIndexedDbWalletStore(PUBKEY, factory, legacy);

    await expect(store.update((state) => { state.proofs.m.push(proof('b')); })).resolves.toMatchObject({
      proofs: { m: [proof('a'), proof('b')] },
    });
    expect((await store.read()).proofs.m).toEqual([proof('a'), proof('b')]);
  });

  it('keeps the old record when the first write here fails', async () => {
    const fake = fakeIndexedDb();
    const old = { ...emptyWalletState(), proofs: { m: [proof('a')] } };
    const legacy = fakeLegacy({ [legacyWalletStorageKey(PUBKEY)]: JSON.stringify(old) });
    const store = createIndexedDbWalletStore(PUBKEY, fake.factory, legacy);

    fake.failNextPut();
    await expect(store.update(() => undefined)).rejects.toThrow();
    expect(legacy.items.size).toBe(1);
    expect((await store.read()).proofs.m).toEqual([proof('a')]);
  });

  it('refuses to treat an unreadable record as an empty wallet', async () => {
    const fake = fakeIndexedDb();
    fake.records.set(PUBKEY, { version: 2, proofs: { m: [proof('a')] } });
    const store = createIndexedDbWalletStore(PUBKEY, fake.factory, null);

    await expect(store.read()).rejects.toThrow('unreadable or was written by a newer version');
    await expect(store.update(() => undefined)).rejects.toThrow();
    expect(fake.records.get(PUBKEY)).toEqual({ version: 2, proofs: { m: [proof('a')] } });
  });

  it('refuses unreadable text left in localStorage rather than starting over', async () => {
    const legacy = fakeLegacy({ [legacyWalletStorageKey(PUBKEY)]: '{not json' });
    const store = createIndexedDbWalletStore(PUBKEY, fakeIndexedDb().factory, legacy);
    await expect(store.read()).rejects.toThrow('unreadable');
    expect(legacy.items.size).toBe(1);
  });
});

describe('the IndexedDB connection', () => {
  it('is opened once and reused', async () => {
    const db = fakeIndexedDb();
    const store = createIndexedDbWalletStore(PUBKEY, db.factory, null);
    await store.update((state) => {
      state.mints.push('https://mint.example.com');
    });
    await store.read();
    expect(db.connections).toHaveLength(1);
  });

  it('is opened again after the browser closes it', async () => {
    const db = fakeIndexedDb();
    const store = createIndexedDbWalletStore(PUBKEY, db.factory, null);
    await store.update((state) => {
      state.mints.push('https://mint.example.com');
    });

    db.connections[0].closed = true;
    db.connections[0].onclose?.();

    expect((await store.read()).mints).toEqual(['https://mint.example.com']);
    expect(db.connections).toHaveLength(2);
  });

  it('gets out of the way of another tab that needs to upgrade the database, then opens again', async () => {
    const db = fakeIndexedDb();
    const store = createIndexedDbWalletStore(PUBKEY, db.factory, null);
    await store.read();

    db.connections[0].onversionchange?.();
    expect(db.connections[0].closed).toBe(true);

    await store.update((state) => {
      state.mints.push('https://mint.example.com');
    });
    expect(db.connections).toHaveLength(2);
  });
});
