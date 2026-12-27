// ABOUTME: Shared NIP-39 external identity claim validation aligned with the verifier service
// ABOUTME: Used on write (publishing/self-healing) and read (pre-flight verification) paths

import { canonicalPlatform } from '@/lib/identityPlatform';
import { tidyYouTubeIdentity } from '@/lib/youtubeIdentity';

/**
 * Platforms accepted by divine-identify-verification-service/src/utils/validation.ts.
 */
export const VERIFIER_PLATFORMS = [
  'github',
  'twitter',
  'mastodon',
  'telegram',
  'bluesky',
  'discord',
  'youtube',
  'tiktok',
  'instagram',
] as const;

export type VerifierPlatform = (typeof VERIFIER_PLATFORMS)[number];

const VERIFIER_PLATFORM_SET: ReadonlySet<string> = new Set(VERIFIER_PLATFORMS);

const MAX_FIELD_LENGTH = 500;
const MAX_BLUESKY_HANDLE_LENGTH = 253;
const HEX_PUBKEY_LENGTH = 64;
// The service stores answers in Workers KV, which refuses longer keys.
const MAX_STORAGE_KEY_BYTES = 512;
const HEX_PUBKEY_PATTERN = /^[0-9a-f]{64}$/i;
const FORBIDDEN_CHARS_PATTERN = /[<>"'{}|\\^`;]/;
// ATProto handle: dot-separated DNS labels whose TLD starts with an ASCII letter.
const BLUESKY_HANDLE_PATTERN =
  /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
// ATProto DID (e.g., did:plc:... or did:web:...)
const BLUESKY_DID_PATTERN = /^did:[a-z]+:[a-zA-Z0-9._%-]+(?::[a-zA-Z0-9._%-]+)*$/;

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isSafeVerifierField(value: string): boolean {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_FIELD_LENGTH) {
    return false;
  }
  if (FORBIDDEN_CHARS_PATTERN.test(value)) return false;
  // An unpaired surrogate can't be encoded into the service's storage key
  if (/\p{Cs}/u.test(value)) return false;
  return !hasControlCharacters(value);
}

/** Whether the service's cache and sign-in record keys for this claim fit its storage. */
function fitsStorageKeys(platform: string, identity: string, proof: string): boolean {
  const pubkey = '0'.repeat(HEX_PUBKEY_LENGTH);
  const keys = [
    `v|${platform}|${identity}|${proof}|${pubkey}`,
    `oauth_verified:${platform}:${identity.toLowerCase()}:${pubkey}`,
  ];
  return keys.every((key) => new TextEncoder().encode(key).length <= MAX_STORAGE_KEY_BYTES);
}

/**
 * The account name in the form it is published in. People paste a Bluesky handle
 * with its leading @, which the verifier strips before it checks the claim.
 */
export function tidyIdentity(platform: string, identity: string): string {
  const trimmed = identity.trim();
  return canonicalPlatform(platform) === 'bluesky' ? trimmed.replace(/^@(?=.)/, '') : trimmed;
}

// The platforms whose leading @ the verifier drops (AT_PREFIX in its src/utils/tidy-claim.ts).
const AT_PREFIXED_PLATFORMS: ReadonlySet<string> = new Set(['twitter', 'bluesky', 'github', 'telegram', 'tiktok', 'instagram']);

function accountForm(platform: string, identity: string): string {
  const trimmed = identity.trim();
  if (platform === 'youtube') return (tidyYouTubeIdentity(trimmed) ?? trimmed).toLowerCase();
  const tidy = AT_PREFIXED_PLATFORMS.has(platform) ? trimmed.replace(/^@(?=.)/, '') : trimmed;
  return tidy.toLowerCase();
}

/**
 * Whether two spellings name one account. It follows the verifier's check of
 * whether a list still holds a sign-in (listHoldsClaim in its
 * src/oauth/unlink-proof.ts): a leading @ dropped where it drops one, a YouTube
 * handle given its @, and letter case ignored. A YouTube channel is read as
 * tidyYouTubeIdentity reads it, which also matches spellings the verifier keeps
 * apart (an older channel/UC… entry, a link without https://). It holds no
 * sign-in record under those, so treating them as one account clears nothing
 * it would have cleared.
 */
export function namesSameAccount(platform: string, a: string, b: string): boolean {
  const name = canonicalPlatform(platform);
  return accountForm(name, a) === accountForm(name, b);
}

/**
 * Extract just the proof ID if someone stored a full URL as the proof.
 * e.g. "https://gist.github.com/rabble/abc123" → "abc123"
 */
export function cleanProofId(platform: string, proof: string): string {
  if (!proof.startsWith('http')) return proof;
  try {
    const url = new URL(proof);
    const parts = url.pathname.split('/').filter(Boolean);
    switch (platform) {
      case 'github': return parts.pop() || proof;
      case 'twitter': return parts.pop() || proof;
      case 'mastodon': return parts.pop() || proof;
      case 'bluesky': return parts.pop() || proof;
      case 'telegram': return parts.slice(-2).join('/') || proof;
      // The verifier parses the message URL itself, and a message id is
      // meaningless without its channel. Reducing it to a bare id made the
      // service fall back to its own configured channel and 404 everywhere else.
      case 'discord': return proof.trim();
      case 'youtube': {
        if (url.hostname.includes('youtu.be')) return parts[0] || proof;
        if (parts[0] === 'watch') return url.searchParams.get('v') || proof;
        if (parts[0] === 'shorts' || parts[0] === 'live') return parts[1] || proof;
        return parts.pop() || proof;
      }
      case 'tiktok':
        return parts.pop() || proof;
      default: return proof;
    }
  } catch {
    return proof;
  }
}

export function isValidVerifierPlatform(platform: string): platform is VerifierPlatform {
  return typeof platform === 'string' && VERIFIER_PLATFORM_SET.has(platform);
}

export function isValidHexPubkey(pubkey: string): boolean {
  return typeof pubkey === 'string' && HEX_PUBKEY_PATTERN.test(pubkey);
}

export function isValidBlueskyIdentity(identity: string): boolean {
  if (!isSafeVerifierField(identity)) return false;
  if (BLUESKY_DID_PATTERN.test(identity)) return true;
  return identity.length <= MAX_BLUESKY_HANDLE_LENGTH && BLUESKY_HANDLE_PATTERN.test(identity);
}

export function isValidIdentity(identity: string, platform?: string): boolean {
  if (!isSafeVerifierField(identity)) return false;
  if (platform && canonicalPlatform(platform) === 'bluesky') {
    return isValidBlueskyIdentity(tidyIdentity(platform, identity));
  }
  return true;
}

export function isValidProof(proof: string): boolean {
  return isSafeVerifierField(proof);
}

export interface ExternalIdentityClaimInput {
  platform: string;
  identity: string;
  proof: string;
  pubkey?: string;
}

export interface ExternalIdentityValidationResult {
  valid: boolean;
  error?: string;
}

/**
 * Validates a NIP-39 external identity claim against the verifier service contract
 * (`divine-identify-verification-service/src/utils/validation.ts` and `/verify/single`).
 *
 * Preserves Bluesky's blank-proof exemption (OAuth / ATProto identity-link records)
 * when the identity is a valid Bluesky handle or DID.
 */
export function validateExternalIdentityClaim(
  claim: ExternalIdentityClaimInput,
): ExternalIdentityValidationResult {
  if (claim.pubkey !== undefined && !isValidHexPubkey(claim.pubkey)) {
    return { valid: false, error: 'Invalid pubkey: must be 64-character hex' };
  }

  const platform = typeof claim.platform === 'string' ? canonicalPlatform(claim.platform) : '';
  if (!isValidVerifierPlatform(platform)) {
    return {
      valid: false,
      error: `Invalid platform: must be one of ${VERIFIER_PLATFORMS.join(', ')}`,
    };
  }

  if (!isValidIdentity(claim.identity, platform)) {
    return {
      valid: false,
      error: platform === 'bluesky'
        ? 'Invalid Bluesky handle or DID'
        : 'Invalid identity',
    };
  }

  const proof = typeof claim.proof === 'string' ? claim.proof : '';
  if (!fitsStorageKeys(platform, claim.identity, proof)) {
    return { valid: false, error: 'Identity and proof are too long' };
  }
  // Bluesky can verify via OAuth or ATProto identity-link records without a proof post ID.
  if (platform === 'bluesky' && proof.trim() === '') {
    return { valid: true };
  }

  if (!isValidProof(proof)) {
    return { valid: false, error: 'Invalid proof' };
  }

  return { valid: true };
}

/**
 * Whether a tag already on the account's list should survive a republish.
 * Claims for platforms the verifier doesn't handle belong to other clients, so
 * they are kept; only malformed claims for platforms it does handle are dropped.
 */
export function shouldKeepPublishedClaim(claim: ExternalIdentityClaimInput): boolean {
  const platform = canonicalPlatform(claim.platform);
  // Instagram accounts are linked only by signing in, never through this site's
  // form, so an Instagram claim that looks malformed is another client's.
  if (platform === 'instagram') return true;
  return !isValidVerifierPlatform(platform)
    || validateExternalIdentityClaim({ ...claim, proof: cleanProofId(platform, claim.proof) }).valid;
}
