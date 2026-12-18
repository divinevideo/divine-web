// ABOUTME: Vitest unit tests for the NIP-19 reference decoder used by edge link previews
// ABOUTME: Encodes fixtures with nostr-tools so the decoder is checked against an independent implementation
import { describe, expect, it } from 'vitest';
import { nip19 } from 'nostr-tools';
import { decodeNostrReference } from './bech32.js';

const pubkey = 'a'.repeat(64);
const eventId = 'e'.repeat(64);

describe('decodeNostrReference', () => {
  describe('naddr', () => {
    it('reads the kind, author and d tag', () => {
      const naddr = nip19.naddrEncode({ kind: 34236, pubkey, identifier: 'my-clip', relays: ['wss://relay.divine.video'] });

      expect(decodeNostrReference(naddr)).toEqual({ type: 'naddr', kind: 34236, pubkey, identifier: 'my-clip' });
    });

    it('keeps a d tag that is not ASCII', () => {
      const naddr = nip19.naddrEncode({ kind: 34236, pubkey, identifier: 'clip/ñandú 🎬' });

      expect(decodeNostrReference(naddr)).toMatchObject({ identifier: 'clip/ñandú 🎬' });
    });

    it('accepts an all-uppercase reference', () => {
      const naddr = nip19.naddrEncode({ kind: 34236, pubkey, identifier: 'my-clip' });

      expect(decodeNostrReference(naddr.toUpperCase())).toEqual({ type: 'naddr', kind: 34236, pubkey, identifier: 'my-clip' });
    });

    it('rejects mixed case, a broken checksum and a truncated payload', () => {
      const naddr = nip19.naddrEncode({ kind: 34236, pubkey, identifier: 'my-clip' });
      const lastChar = naddr.at(-1) === 'q' ? 'p' : 'q';

      expect(decodeNostrReference(`N${naddr.slice(1)}`)).toBeNull();
      expect(decodeNostrReference(`${naddr.slice(0, -1)}${lastChar}`)).toBeNull();
      expect(decodeNostrReference(naddr.slice(0, 20))).toBeNull();
    });
  });

  describe('nevent', () => {
    it('reads the event ID with its optional kind and author', () => {
      const nevent = nip19.neventEncode({ id: eventId, kind: 34236, author: pubkey });

      expect(decodeNostrReference(nevent)).toEqual({ type: 'nevent', id: eventId, kind: 34236, author: pubkey });
    });

    it('reads a bare event ID', () => {
      expect(decodeNostrReference(nip19.neventEncode({ id: eventId }))).toEqual({ type: 'nevent', id: eventId });
    });
  });

  describe('note', () => {
    it('reads the event ID', () => {
      expect(decodeNostrReference(nip19.noteEncode(eventId))).toEqual({ type: 'note', id: eventId });
    });
  });

  it('returns null for other NIP-19 types and for plain IDs', () => {
    expect(decodeNostrReference(nip19.npubEncode(pubkey))).toBeNull();
    expect(decodeNostrReference(eventId)).toBeNull();
    expect(decodeNostrReference('')).toBeNull();
    expect(decodeNostrReference(undefined)).toBeNull();
  });
});
