import { describe, expect, it } from 'vitest';
import { nwc } from '@getalby/sdk';

import { classifyNwcError } from './nwcOutcome';

describe('classifyNwcError', () => {
  it.each([
    'INSUFFICIENT_BALANCE',
    'QUOTA_EXCEEDED',
    'RATE_LIMITED',
    'NOT_IMPLEMENTED',
    'RESTRICTED',
    'UNAUTHORIZED',
    'UNSUPPORTED_ENCRYPTION',
  ])('is a definite failure when the wallet answers %s', (code) => {
    expect(classifyNwcError(new nwc.Nip47WalletError('no', code), nwc)).toEqual({ outcome: 'failed', code });
  });

  it.each(['PAYMENT_FAILED', 'INTERNAL', 'OTHER', 'NOT_FOUND', 'SOMETHING_NEW'])(
    'leaves the outcome open when the wallet answers %s',
    (code) => {
      expect(classifyNwcError(new nwc.Nip47WalletError('no', code), nwc)).toEqual({ outcome: 'unknown', code });
    },
  );

  it('is a definite failure when the request was never sent', () => {
    expect(classifyNwcError(new nwc.Nip47NetworkError('Failed to connect to wss://relay.example', 'OTHER'), nwc).outcome).toBe('failed');
    expect(classifyNwcError(new nwc.Nip47UnsupportedEncryptionError('no shared encryption', 'UNSUPPORTED_ENCRYPTION'), nwc).outcome).toBe('failed');
  });

  it.each([
    ['a publish that timed out', new nwc.Nip47PublishTimeoutError('publish timeout', 'INTERNAL')],
    ['a publish that failed', new nwc.Nip47PublishError('failed to publish', 'INTERNAL')],
    ['a reply that never came', new nwc.Nip47ReplyTimeoutError('reply timeout', 'INTERNAL')],
    ['a reply that could not be read', new nwc.Nip47ResponseDecodingError('failed to deserialize response', 'INTERNAL')],
    ['a reply that failed validation', new nwc.Nip47ResponseValidationError('response from NWC failed validation', 'INTERNAL')],
    ['an error of no known kind', new Error('socket hang up')],
    ['something that is not an error', 'nope'],
  ])('leaves the outcome open after %s', (_name, error) => {
    expect(classifyNwcError(error, nwc).outcome).toBe('unknown');
  });

  it('does not go by wording: an error that only says "insufficient balance" proves nothing', () => {
    expect(classifyNwcError(new Error('Insufficient balance'), nwc).outcome).toBe('unknown');
    // A refusal code on an error that did not come from the wallet proves nothing either.
    expect(classifyNwcError(new nwc.Nip47ReplyTimeoutError('reply timeout', 'INSUFFICIENT_BALANCE'), nwc).outcome).toBe('unknown');
  });

  it('treats everything as open when the SDK error classes are not at hand', () => {
    expect(classifyNwcError(new nwc.Nip47WalletError('no', 'INSUFFICIENT_BALANCE')).outcome).toBe('unknown');
  });
});
