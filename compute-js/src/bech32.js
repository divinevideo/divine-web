// ABOUTME: bech32 helpers for npub <-> hex pubkey conversion and NIP-19 reference decoding
// ABOUTME: Pure JS, no Fastly dependencies. Spec: BIP-173 + NIP-19.

const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';

/**
 * Convert hex pubkey to npub (Bech32) format
 */
export function hexToNpub(hex) {
  // Convert hex to 5-bit groups
  const data = [];
  for (let i = 0; i < hex.length; i += 2) {
    data.push(parseInt(hex.slice(i, i + 2), 16));
  }

  // Convert 8-bit to 5-bit
  const converted = convertBits(data, 8, 5, true);

  // Compute checksum
  const hrp = 'npub';
  const checksumData = hrpExpand(hrp).concat(converted);
  const checksum = createChecksum(checksumData);

  // Encode
  let result = hrp + '1';
  for (const b of converted.concat(checksum)) {
    result += BECH32_CHARSET[b];
  }

  return result;
}

/**
 * Profile path for a hex pubkey, or null when the value isn't one.
 */
export function profilePath(pubkey) {
  return /^[0-9a-f]{64}$/i.test(pubkey || '') ? `/profile/${hexToNpub(pubkey)}` : null;
}

export function decodeNpubToHex(npub) {
  const normalized = (npub || '').toLowerCase();
  if (!normalized.startsWith('npub1')) {
    return null;
  }

  const separatorIndex = normalized.lastIndexOf('1');
  if (separatorIndex === -1) {
    return null;
  }

  const dataPart = normalized.slice(separatorIndex + 1);
  if (dataPart.length < 6) {
    return null;
  }

  const values = [...dataPart].map(char => BECH32_CHARSET.indexOf(char));
  if (values.some(value => value === -1)) {
    return null;
  }

  const payload = values.slice(0, -6);
  const decoded = convertBits(payload, 5, 8, false);
  if (!decoded) {
    return null;
  }

  return bytesToHex(decoded);
}

function convertBits(data, fromBits, toBits, pad) {
  let acc = 0;
  let bits = 0;
  const result = [];
  const maxv = (1 << toBits) - 1;
  const maxAcc = (1 << (fromBits + toBits - 1)) - 1;

  for (const value of data) {
    if (value < 0 || (value >> fromBits) !== 0) {
      return null;
    }
    acc = ((acc << fromBits) | value) & maxAcc;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      result.push((acc >> bits) & maxv);
    }
  }

  if (pad) {
    if (bits > 0) {
      result.push((acc << (toBits - bits)) & maxv);
    }
  } else if (bits >= fromBits || ((acc << (toBits - bits)) & maxv) !== 0) {
    return null;
  }

  return result;
}

function hrpExpand(hrp) {
  const result = [];
  for (const c of hrp) {
    result.push(c.charCodeAt(0) >> 5);
  }
  result.push(0);
  for (const c of hrp) {
    result.push(c.charCodeAt(0) & 31);
  }
  return result;
}

function polymod(values) {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) {
      if ((top >> i) & 1) {
        chk ^= GEN[i];
      }
    }
  }
  return chk;
}

function createChecksum(data) {
  const values = data.concat([0, 0, 0, 0, 0, 0]);
  const mod = polymod(values) ^ 1;
  const result = [];
  for (let i = 0; i < 6; i++) {
    result.push((mod >> (5 * (5 - i))) & 31);
  }
  return result;
}

const TLV_SPECIAL = 0;
const TLV_AUTHOR = 2;
const TLV_KIND = 3;

function bytesToHex(bytes) {
  return bytes.map(value => value.toString(16).padStart(2, '0')).join('');
}

/** The prefix and 8-bit payload of a checksummed bech32 string, or null. */
function decodeBech32(input) {
  if (typeof input !== 'string') return null;
  // BIP-173 allows either case, but not both in one string.
  const value = input.toLowerCase();
  if (input !== value && input !== input.toUpperCase()) {
    return null;
  }
  const separatorIndex = value.lastIndexOf('1');
  if (separatorIndex < 1 || value.length - separatorIndex - 1 < 6) {
    return null;
  }
  const prefix = value.slice(0, separatorIndex);
  const values = [...value.slice(separatorIndex + 1)].map(char => BECH32_CHARSET.indexOf(char));
  if (values.some(v => v === -1) || polymod(hrpExpand(prefix).concat(values)) !== 1) {
    return null;
  }
  const bytes = convertBits(values.slice(0, -6), 5, 8, false);
  return bytes ? { prefix, bytes } : null;
}

function readTlv(bytes) {
  const entries = [];
  for (let i = 0; i < bytes.length;) {
    if (i + 2 > bytes.length) return null;
    const type = bytes[i];
    const length = bytes[i + 1];
    const end = i + 2 + length;
    if (end > bytes.length) return null;
    entries.push({ type, value: bytes.slice(i + 2, end) });
    i = end;
  }
  return entries;
}

function firstTlv(entries, type) {
  return entries.find(entry => entry.type === type)?.value;
}

function readKind(entries) {
  const value = firstTlv(entries, TLV_KIND);
  if (!value) return undefined;
  if (value.length !== 4) return null;
  return ((value[0] << 24) >>> 0) + (value[1] << 16) + (value[2] << 8) + value[3];
}

function readAuthor(entries) {
  const value = firstTlv(entries, TLV_AUTHOR);
  if (!value) return undefined;
  return value.length === 32 ? bytesToHex(value) : null;
}

/**
 * Decode a NIP-19 `naddr1`, `nevent1` or `note1` reference.
 *
 * Returns `{ type: 'naddr', kind, pubkey, identifier }`,
 * `{ type: 'nevent', id, kind?, author? }` or `{ type: 'note', id }`, with
 * hex in lowercase, or null when the string is not a valid reference of one of
 * those types.
 */
export function decodeNostrReference(value) {
  const decoded = decodeBech32(value);
  if (!decoded) return null;
  const { prefix, bytes } = decoded;

  if (prefix === 'note') {
    return bytes.length === 32 ? { type: 'note', id: bytesToHex(bytes) } : null;
  }
  if (prefix !== 'naddr' && prefix !== 'nevent') {
    return null;
  }

  const entries = readTlv(bytes);
  if (!entries) return null;
  const special = firstTlv(entries, TLV_SPECIAL);
  const kind = readKind(entries);
  const author = readAuthor(entries);
  if (!special || kind === null || author === null) return null;

  if (prefix === 'nevent') {
    if (special.length !== 32) return null;
    return {
      type: 'nevent',
      id: bytesToHex(special),
      ...(kind === undefined ? {} : { kind }),
      ...(author === undefined ? {} : { author }),
    };
  }

  if (kind === undefined || author === undefined) return null;
  let identifier;
  try {
    identifier = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(special));
  } catch {
    return null;
  }
  return { type: 'naddr', kind, pubkey: author, identifier };
}
