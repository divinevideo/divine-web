// ABOUTME: Types for iconicClassics.js, which the SPA imports across the package boundary
// ABOUTME: Without them tsc reads every export as `any`; keep in step with the .js file
import type { FunnelcakeVideoRaw } from '../../src/types/funnelcake';

export interface IconicClassicsSnapshot {
  apiBaseUrl: string;
  videos: FunnelcakeVideoRaw[];
}

export const PREBURNED_ICONIC_CLASSICS_PATH: '/iconic-classics.json';

export function normalizeIconicClassicsApiUrl(value: unknown): string | undefined;

export function getIconicClassicsDTag(video: { d_tag?: string; tags?: string[][] }): string | undefined;

export function isIconicClassicsVideo(item: unknown): item is FunnelcakeVideoRaw;

export function parseIconicClassicsSnapshot(json: unknown): IconicClassicsSnapshot | null;

export function loadPreburnedIconicClassics(options?: {
  readStaticFile?: (path: string) => Promise<{ body: string }>;
  apiBaseUrl?: string;
  limit?: number;
}): Promise<FunnelcakeVideoRaw[] | null>;
