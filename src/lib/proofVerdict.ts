// ABOUTME: The one decision whether a video's proof counts, shared by the REST transform, relay enrichment, badge, dialog and filter
// ABOUTME: The backend's verdict comes before the video's own tags; same rule as the mobile app

import type { FunnelcakeProofChecks, FunnelcakeProofSummary } from '@/types/funnelcake';
import type { ParsedVideoData, ProofModeData, ProofModeLevel, ProofVerdict } from '@/types/video';

export type VideoProof = Pick<ParsedVideoData, 'proofMode' | 'proofVerdict'>;

/**
 * Sentinel stored in ProofModeData component fields when the data comes from a
 * compact proof summary. A summary only says "this component exists and did
 * not fail verification" — it carries no real manifest JSON, fingerprint, or
 * attestation token. These values are presence markers only and MUST NOT be
 * rendered verbatim in UI (e.g. ProofModeBadge's showDetails popover).
 */
const SUMMARY_PRESENT = 'summary:present';

/**
 * What the backend's answer says about the proof as a whole, or undefined
 * when the row carries no answer.
 *
 * `present` and `unknown` leave it open, unless a single check failed. Any
 * other status than `verified` is a rejection, including one this version does
 * not know. A check that did not run is null or absent, not failed.
 */
export function getProofVerdict(summary?: FunnelcakeProofSummary | null): ProofVerdict | undefined {
  if (!summary || typeof summary !== 'object') return undefined;

  const status = summary.status ?? 'unknown';
  if (status === 'verified') return 'verified';

  const checks = summary.checks ?? {};
  const hasFailedCheck = checks.proofmode_parse_ok === false
    || checks.pgp_signature_valid === false
    || checks.device_attestation_valid === false
    || checks.c2pa_manifest_valid === false;
  const isOpen = status === 'present' || status === 'unknown';
  return isOpen && !hasFailedCheck ? 'undecided' : 'rejected';
}

/**
 * Combine the proof data from the video's tags with the backend's answer.
 *
 * A rejection drops the proof data and stays on the video as its verdict, so
 * later steps can tell it from a video the backend said nothing about.
 */
export function resolveVideoProof(
  tagProof: ProofModeData | undefined,
  summary?: FunnelcakeProofSummary | null,
): VideoProof {
  const proofVerdict = getProofVerdict(summary);
  if (!summary || !proofVerdict) return tagProof ? { proofMode: tagProof } : {};
  if (proofVerdict === 'rejected') return { proofVerdict };

  const proofMode = proofVerdict === 'verified'
    ? { ...mergeProofParts(tagProof, summary.checks), level: getVerifiedLevel(summary.level) }
    : resolveUndecidedProof(tagProof, summary);
  return proofMode ? { proofVerdict, proofMode } : { proofVerdict };
}

/** The proof data that counts for a video: none once the backend rejected it. */
export function getAcceptedProof(video: VideoProof): ProofModeData | undefined {
  return video.proofVerdict === 'rejected' ? undefined : video.proofMode;
}

/** Whether badges and the verified-only filter count this video's proof. */
export function hasAcceptedProof(video: VideoProof): boolean {
  const level = getAcceptedProof(video)?.level;
  return level !== undefined && level !== 'unverified';
}

/** Whether the video's tags, read from the full event, may still supply its proof data. */
export function needsProofFromTags(video: VideoProof): boolean {
  return !video.proofMode && video.proofVerdict !== 'rejected';
}

function resolveUndecidedProof(
  tagProof: ProofModeData | undefined,
  summary: FunnelcakeProofSummary,
): ProofModeData | undefined {
  // `unknown`, or an answer that names no usable part, adds nothing to the tags.
  const namesParts = Object.values(mergeProofParts(undefined, summary.checks)).some(Boolean);
  if (summary.status !== 'present' || !namesParts) return tagProof;

  // Only a `verified` status can earn a verified_* level, so cap it here.
  const summaryLevel = summary.level === 'unverified' ? 'unverified' : 'basic_proof';
  return { ...mergeProofParts(tagProof, summary.checks), level: tagProof?.level ?? summaryLevel };
}

/**
 * The parts of the proof. Rows can omit the bulky `proofmode` and
 * `device_attestation` tags while keeping the answer, so its presence markers
 * fill in for them. A part that failed its check is left out.
 */
function mergeProofParts(
  tagProof: ProofModeData | undefined,
  checks?: FunnelcakeProofChecks | null,
): Omit<ProofModeData, 'level'> {
  const safeChecks = checks ?? {};
  const mergePart = (tagValue?: string, present?: boolean | null, valid?: boolean | null) => {
    if (valid === false) return undefined;
    return tagValue ?? (present ? SUMMARY_PRESENT : undefined);
  };

  return {
    manifest: mergePart(
      tagProof?.manifest,
      safeChecks.proofmode_present && safeChecks.proofmode_parse_ok,
      safeChecks.proofmode_parse_ok,
    ),
    manifestData: safeChecks.proofmode_parse_ok === false ? undefined : tagProof?.manifestData,
    deviceAttestation: mergePart(
      tagProof?.deviceAttestation,
      safeChecks.device_attestation_present,
      safeChecks.device_attestation_valid,
    ),
    pgpFingerprint: mergePart(
      tagProof?.pgpFingerprint,
      safeChecks.pgp_signature_present,
      safeChecks.pgp_signature_valid,
    ),
    c2paManifestId: mergePart(
      tagProof?.c2paManifestId,
      safeChecks.c2pa_manifest_present,
      safeChecks.c2pa_manifest_valid,
    ),
  };
}

function getVerifiedLevel(level?: string): ProofModeLevel {
  return level === 'verified_mobile' || level === 'basic_proof' ? level : 'verified_web';
}
