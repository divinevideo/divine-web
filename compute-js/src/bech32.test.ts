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

  describe('TLV payload', () => {
    // Builds a correctly checksummed reference around a hand-made payload,
    // so the TLV checks are reached rather than the checksum check.
    function encodeRaw(prefix: string, bytes: number[]) {
      return nip19.encodeBytes(prefix as 'naddr', Uint8Array.from(bytes));
    }
    const author = Array(32).fill(0xaa);
    const kind = [0, 0, 0x85, 0x7c];
    const identifier = [...new TextEncoder().encode('clip')];

    it('reads a payload built by hand', () => {
      const naddr = encodeRaw('naddr', [0, identifier.length, ...identifier, 2, 32, ...author, 3, 4, ...kind]);

      expect(decodeNostrReference(naddr)).toEqual({ type: 'naddr', kind: 34172, pubkey: 'a'.repeat(64), identifier: 'clip' });
    });

    it.each([
      ['a last entry longer than the payload', [2, 32, ...author, 3, 4, ...kind, 0, 10, ...identifier]],
      ['an author that is not 32 bytes', [0, 4, ...identifier, 2, 31, ...author.slice(1), 3, 4, ...kind]],
      ['a kind that is not 4 bytes', [0, 4, ...identifier, 2, 32, ...author, 3, 2, 0x85, 0x7c]],
      ['a missing author', [0, 4, ...identifier, 3, 4, ...kind]],
      ['an identifier that is not UTF-8', [0, 2, 0xc3, 0x28, 2, 32, ...author, 3, 4, ...kind]],
    ])('rejects %s', (_label, bytes) => {
      expect(decodeNostrReference(encodeRaw('naddr', bytes))).toBeNull();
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
