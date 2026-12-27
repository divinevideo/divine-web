import { describe, expect, it } from 'vitest';

import type { FunnelcakeProofChecks, FunnelcakeProofSummary } from '@/types/funnelcake';
import type { ProofModeData } from '@/types/video';
import {
  getAcceptedProof,
  getProofVerdict,
  hasAcceptedProof,
  needsProofFromTags,
  resolveVideoProof,
} from './proofVerdict';

const TAG_PROOF: ProofModeData = {
  level: 'verified_mobile',
  manifest: '{"videoHash":"abc"}',
  manifestData: { videoHash: 'abc' },
  deviceAttestation: 'attest-token',
  pgpFingerprint: 'ABCD1234',
};

const PART_CHECKS = [
  'proofmode_parse_ok',
  'pgp_signature_valid',
  'device_attestation_valid',
  'c2pa_manifest_valid',
] as const satisfies ReadonlyArray<keyof FunnelcakeProofChecks>;

function answer(
  status: string,
  checks: FunnelcakeProofChecks = {},
  level?: string,
): FunnelcakeProofSummary {
  return { status, version: 1, checks, level };
}

describe('getProofVerdict', () => {
  it('has no verdict for a row without a readable answer', () => {
    expect(getProofVerdict(undefined)).toBeUndefined();
    expect(getProofVerdict(null)).toBeUndefined();
    expect(getProofVerdict('present' as unknown as FunnelcakeProofSummary)).toBeUndefined();
  });

  it('accepts a verified proof, even with a single failed check', () => {
    expect(getProofVerdict(answer('verified'))).toBe('verified');
    expect(getProofVerdict(answer('verified', { pgp_signature_valid: false }))).toBe('verified');
  });

  it('rejects an invalid proof, even when every single check passed', () => {
    const allPassed = Object.fromEntries(PART_CHECKS.map((check) => [check, true]));

    expect(getProofVerdict(answer('invalid'))).toBe('rejected');
    expect(getProofVerdict(answer('invalid', allPassed))).toBe('rejected');
  });

  it.each(['unverified', 'partial', 'Verified', ''])('rejects a proof under the unknown status "%s"', (status) => {
    expect(getProofVerdict(answer(status))).toBe('rejected');
  });

  describe.each(['present', 'unknown'])('%s', (status) => {
    it('stays undecided without a failed check', () => {
      expect(getProofVerdict(answer(status))).toBe('undecided');
      expect(getProofVerdict(answer(status, { device_attestation_valid: true }))).toBe('undecided');
      expect(getProofVerdict(answer(status, { device_attestation_valid: null }))).toBe('undecided');
      expect(getProofVerdict(answer(status, { device_attestation_present: false }))).toBe('undecided');
    });

    it.each(PART_CHECKS)('is rejected once %s failed', (check) => {
      expect(getProofVerdict(answer(status, { [check]: false }))).toBe('rejected');
    });
  });

  it('stays undecided when the answer has no status or no checks', () => {
    expect(getProofVerdict({ version: 1 } as unknown as FunnelcakeProofSummary)).toBe('undecided');
    expect(getProofVerdict({ status: 'present', version: 1 } as unknown as FunnelcakeProofSummary)).toBe('undecided');
  });
});

describe('resolveVideoProof', () => {
  it.each([
    ['verified', answer('verified', {}, 'verified_web'), { withTags: true, withoutTags: true }],
    ['invalid', answer('invalid'), { withTags: false, withoutTags: false }],
    ['an unknown status', answer('unverified', { proofmode_present: true, proofmode_parse_ok: true }), { withTags: false, withoutTags: false }],
    ['present with a failed check', answer('present', { c2pa_manifest_present: true, pgp_signature_valid: false }), { withTags: false, withoutTags: false }],
    ['unknown with a failed check', answer('unknown', { device_attestation_valid: false }), { withTags: false, withoutTags: false }],
    ['present', answer('present'), { withTags: true, withoutTags: false }],
    ['present with a part named in the answer', answer('present', { c2pa_manifest_present: true }), { withTags: true, withoutTags: true }],
    ['unknown', answer('unknown'), { withTags: true, withoutTags: false }],
    ['no answer', undefined, { withTags: true, withoutTags: false }],
  ])('counts the proof for %s as expected with and without tags', (_name, proof, expected) => {
    expect(hasAcceptedProof(resolveVideoProof(TAG_PROOF, proof))).toBe(expected.withTags);
    expect(hasAcceptedProof(resolveVideoProof(undefined, proof))).toBe(expected.withoutTags);
  });

  it('keeps a rejection apart from a missing answer', () => {
    expect(resolveVideoProof(TAG_PROOF, answer('invalid'))).toEqual({ proofVerdict: 'rejected' });
    expect(resolveVideoProof(undefined, undefined)).toEqual({});
  });

  it.each([
    ['verified_mobile', 'verified_mobile'],
    ['verified_web', 'verified_web'],
    ['basic_proof', 'basic_proof'],
    [undefined, 'verified_web'],
    ['', 'verified_web'],
    ['unverified', 'verified_web'],
  ])('takes the level of a verified proof from the backend (%s)', (level, expected) => {
    const proof = answer('verified', {}, level);

    expect(resolveVideoProof(TAG_PROOF, proof).proofMode?.level).toBe(expected);
    expect(resolveVideoProof({ level: 'unverified' }, proof).proofMode?.level).toBe(expected);
    expect(resolveVideoProof(undefined, proof).proofMode?.level).toBe(expected);
  });

  it('leaves a failed part of a verified proof out', () => {
    const { proofMode } = resolveVideoProof(TAG_PROOF, answer('verified', {
      proofmode_present: true,
      proofmode_parse_ok: false,
      pgp_signature_present: true,
      pgp_signature_valid: false,
      device_attestation_present: true,
      device_attestation_valid: true,
      c2pa_manifest_present: true,
      c2pa_manifest_valid: true,
    }, 'verified_mobile'));

    expect(proofMode).toEqual({
      level: 'verified_mobile',
      deviceAttestation: 'attest-token',
      c2paManifestId: 'summary:present',
    });
  });

  it('keeps the level of the tags while the backend has not judged', () => {
    expect(resolveVideoProof(TAG_PROOF, answer('present', {}, 'basic_proof'))).toEqual({
      proofVerdict: 'undecided',
      proofMode: TAG_PROOF,
    });
    expect(resolveVideoProof(TAG_PROOF, undefined)).toEqual({ proofMode: TAG_PROOF });
  });

  it.each(['verified', 'present', 'unknown'])('handles null checks without throwing (%s)', (status) => {
    const nullChecks = { status, version: 1, checks: null } as unknown as FunnelcakeProofSummary;

    const result = resolveVideoProof(TAG_PROOF, nullChecks);
    expect(result.proofVerdict).toBe(status === 'verified' ? 'verified' : 'undecided');
    expect(result.proofMode?.deviceAttestation).toBe('attest-token');
  });
});

describe('getAcceptedProof', () => {
  it('ignores proof data that was attached to a rejected video', () => {
    expect(getAcceptedProof({ proofMode: TAG_PROOF, proofVerdict: 'rejected' })).toBeUndefined();
    expect(hasAcceptedProof({ proofMode: TAG_PROOF, proofVerdict: 'rejected' })).toBe(false);
  });

  it('does not count proof data without a level', () => {
    expect(hasAcceptedProof({ proofMode: { level: 'unverified', pgpFingerprint: 'ABCD1234' } })).toBe(false);
  });
});

describe('needsProofFromTags', () => {
  it('asks for tags only while nothing is known and nothing was rejected', () => {
    expect(needsProofFromTags({})).toBe(true);
    expect(needsProofFromTags({ proofVerdict: 'undecided' })).toBe(true);
    expect(needsProofFromTags({ proofVerdict: 'rejected' })).toBe(false);
    expect(needsProofFromTags({ proofMode: TAG_PROOF })).toBe(false);
    expect(needsProofFromTags({ proofMode: TAG_PROOF, proofVerdict: 'verified' })).toBe(false);
  });
});
