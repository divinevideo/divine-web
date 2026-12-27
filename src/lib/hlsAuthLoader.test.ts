// ABOUTME: Checks viewer authentication for individual HLS resources.
// ABOUTME: A playlist can refer to resources on more than one origin.

import { expect, it, vi } from 'vitest';
import { createAuthLoader } from './hlsAuthLoader';

const onLoad = vi.hoisted(() => vi.fn());
vi.mock('hls.js', () => ({
  default: { DefaultConfig: { loader: class { load() { onLoad(); } } } },
}));

it.each([
  ['https://media.divine.video/playlist.m3u8', true],
  ['https://media.divine.video/segment.ts', true],
  ['https://media.example/segment.ts', false],
  ['http://media.divine.video/playlist.m3u8', false],
  ['https://media.divine.video:8080/segment.ts', false],
] as const)('checks each HLS request before requesting viewer auth for %s', async (url, allowed) => {
  onLoad.mockClear();
  const getHeader = vi.fn().mockResolvedValue('test-header');
  const Loader = createAuthLoader(getHeader);
  const loader = new Loader({} as ConstructorParameters<typeof Loader>[0]);
  const context = {
    url,
    type: (url.endsWith('.m3u8') ? 'manifest' : 'media-fragment') as Parameters<typeof loader.load>[0]['type'],
    responseType: 'arraybuffer',
    headers: {},
  };
  loader.load(context, {} as Parameters<typeof loader.load>[1], {} as Parameters<typeof loader.load>[2]);
  await vi.waitFor(() => expect(onLoad).toHaveBeenCalledOnce());
  expect(getHeader).toHaveBeenCalledTimes(allowed ? 1 : 0);
  expect(context.headers).toEqual(allowed ? { Authorization: 'test-header' } : {});
});
