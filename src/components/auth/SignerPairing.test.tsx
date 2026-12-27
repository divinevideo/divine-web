import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BunkerLogin } from '@/lib/bunkerSigner';
import { initializeI18n } from '@/lib/i18n';
import { pairSigner } from '@/lib/signerPairing';
import { SignerPairing } from './SignerPairing';

vi.mock('@/lib/signerPairing', () => ({ pairSigner: vi.fn() }));

describe('SignerPairing', () => {
  const login = { pubkey: 'a'.repeat(64) } as BunkerLogin;
  beforeEach(async () => {
    await initializeI18n({ force: true, languages: ['en'] });
    vi.resetAllMocks();
  });

  it('waits for local confirmation after the signer replies', async () => {
    vi.mocked(pairSigner).mockResolvedValue(login);
    const confirm = vi.fn();
    render(<SignerPairing onCancel={vi.fn()} onConfirm={confirm} />);
    const button = await screen.findByRole('button', { name: 'Sign in' });
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(confirm).toHaveBeenCalledWith(login);
  });

  it('abandons a pending connection on unmount even if approval arrives later', async () => {
    let approve!: (login: BunkerLogin) => void;
    vi.mocked(pairSigner).mockReturnValue(new Promise((resolve) => { approve = resolve; }));
    const confirm = vi.fn();
    const { unmount } = render(<SignerPairing onCancel={vi.fn()} onConfirm={confirm} />);
    const [signal] = vi.mocked(pairSigner).mock.calls[0];
    unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => approve(login));
    expect(confirm).not.toHaveBeenCalled();
  });
});
