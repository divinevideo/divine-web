import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getSubdomainAwareUrl } from './subdomainLinks';

const OWNER_PUBKEY = 'a'.repeat(64);
const OWNER_NPUB = 'npub14t4t4t4t4t4t4t4t4t4t4t4t4t4t4t4t4t4t4t4t4t4t4t4t4t4s4t4t4t';
const OTHER_PUBKEY = 'b'.repeat(64);

const mockGetSubdomainUser = vi.fn();

vi.mock('@/hooks/useSubdomainUser', () => ({
  getSubdomainUser: () => mockGetSubdomainUser(),
}));

describe('getSubdomainAwareUrl', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSubdomainUser.mockReturnValue({
      pubkey: OWNER_PUBKEY,
      npub: OWNER_NPUB,
      subdomain: 'creator',
      apexDomain: 'divine.video',
    });
  });

  it('keeps root compilation query and /play#anchor URLs on the creator subdomain', () => {
    expect(getSubdomainAwareUrl('/?play=compilation&start=0')).toEqual({
      href: '/?play=compilation&start=0',
      isExternal: false,
    });
    expect(getSubdomainAwareUrl('/play')).toEqual({
      href: '/play',
      isExternal: false,
    });
    expect(getSubdomainAwareUrl('/play#3')).toEqual({
      href: '/play#3',
      isExternal: false,
    });
    expect(getSubdomainAwareUrl('/play?sort=top#1')).toEqual({
      href: '/play?sort=top#1',
      isExternal: false,
    });
  });

  it('keeps owner profile paths with query params, /play, or hashes on the creator subdomain', () => {
    expect(getSubdomainAwareUrl(`/profile/${OWNER_NPUB}?play=compilation&start=0`)).toEqual({
      href: `/profile/${OWNER_NPUB}?play=compilation&start=0`,
      isExternal: false,
    });
    expect(getSubdomainAwareUrl(`/profile/${OWNER_NPUB}/play#2`)).toEqual({
      href: `/profile/${OWNER_NPUB}/play#2`,
      isExternal: false,
    });
    expect(getSubdomainAwareUrl(`/${OWNER_NPUB}/?play=compilation#top`)).toEqual({
      href: `/${OWNER_NPUB}/?play=compilation#top`,
      isExternal: false,
    });
  });

  it('keeps owner video URLs local when ownerPubkey matches the subdomain user', () => {
    expect(getSubdomainAwareUrl('/video/video-1?source=profile&play=compilation', OWNER_PUBKEY)).toEqual({
      href: '/video/video-1?source=profile&play=compilation',
      isExternal: false,
    });
  });

  it('routes non-owner pages to the apex domain', () => {
    expect(getSubdomainAwareUrl('/discovery/classics?play=compilation', OTHER_PUBKEY)).toEqual({
      href: 'https://divine.video/discovery/classics?play=compilation',
      isExternal: true,
    });
  });

  it('returns paths unchanged when not on a subdomain', () => {
    mockGetSubdomainUser.mockReturnValue(null);

    expect(getSubdomainAwareUrl('/discovery?play=compilation')).toEqual({
      href: '/discovery?play=compilation',
      isExternal: false,
    });
  });
});
