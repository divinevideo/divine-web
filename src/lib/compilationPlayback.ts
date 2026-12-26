export interface CompilationPlaybackParams {
  play: boolean;
  start?: number;
  videoId?: string;
  exactEventId?: boolean;
  isPlayPath?: boolean;
}

const POSITIVE_INTEGER_PATTERN = /^[1-9]\d*$/;
const EXACT_EVENT_ANCHOR_PREFIX = 'event:';
const COMPILATION_PLAY_PATH_PATTERNS = [
  /^\/$/,
  /^\/discovery(?:\/[^/]+)?$/,
  /^\/trending$/,
  /^\/popular$/,
  /^\/hashtag\/[^/]+$/,
  /^\/category\/[^/]+$/,
  /^\/profile\/[^/]+$/,
  /^\/search$/,
  /^\/u\/[^/]+$/,
  /^\/list\/[^/]+\/[^/]+$/,
  /^\/home$/,
];

function isCompilationSourcePath(pathname: string): boolean {
  return COMPILATION_PLAY_PATH_PATTERNS.some(pattern => pattern.test(pathname.toLowerCase()));
}

function normalizePathname(pathname: string): string {
  if (!pathname || pathname === '/') {
    return '/';
  }
  return pathname.replace(/\/+$/, '') || '/';
}

export function isCompilationPlayPath(pathname: string): boolean {
  const normalized = normalizePathname(pathname);
  return normalized.toLowerCase().endsWith('/play')
    && isCompilationSourcePath(normalized.slice(0, -'/play'.length) || '/');
}

export function supportsCompilationPlayPath(pathname: string): boolean {
  const basePath = stripCompilationPlayPath(normalizePathname(pathname));
  return isCompilationSourcePath(basePath);
}

export function buildCompilationPlayPath(pathname: string): string {
  const normalized = normalizePathname(pathname);
  if (isCompilationPlayPath(normalized)) {
    return normalized;
  }
  return normalized === '/' ? '/play' : `${normalized}/play`;
}

export function stripCompilationPlayPath(pathname: string): string {
  const normalized = normalizePathname(pathname);
  if (isCompilationPlayPath(normalized)) {
    return normalized.slice(0, -'/play'.length) || '/';
  }
  return pathname || '/';
}

export function formatCompilationAnchor(options: {
  index?: number;
  videoId?: string;
  exactEventId?: boolean;
}): string {
  if (
    options.index !== undefined &&
    Number.isInteger(options.index) &&
    options.index >= 0
  ) {
    return `#${options.index + 1}`;
  }
  if (options.videoId) {
    const id = encodeURIComponent(options.videoId);
    if (options.exactEventId) {
      return `#${EXACT_EVENT_ANCHOR_PREFIX}${id}`;
    }
    if (POSITIVE_INTEGER_PATTERN.test(id) || options.videoId.startsWith(EXACT_EVENT_ANCHOR_PREFIX)) {
      return `#%${id.charCodeAt(0).toString(16)}${id.slice(1)}`;
    }
    return `#${id}`;
  }
  return '';
}

export function parseCompilationAnchor(hash: string): {
  start?: number;
  videoId?: string;
  exactEventId?: boolean;
} {
  const raw = hash.replace(/^#/, '').trim();
  if (!raw) {
    return {};
  }
  if (POSITIVE_INTEGER_PATTERN.test(raw) && Number.isSafeInteger(Number(raw))) {
    return { start: Number(raw) - 1 };
  }
  if (raw.startsWith(EXACT_EVENT_ANCHOR_PREFIX)) {
    const encodedId = raw.slice(EXACT_EVENT_ANCHOR_PREFIX.length);
    if (encodedId) {
      try {
        return { videoId: decodeURIComponent(encodedId), exactEventId: true };
      } catch {
        return { videoId: encodedId, exactEventId: true };
      }
    }
  }
  try {
    return { videoId: decodeURIComponent(raw) };
  } catch {
    return { videoId: raw };
  }
}

export function clearCompilationPlaybackParams(params: URLSearchParams) {
  params.delete('play');
  params.delete('start');
  params.delete('video');
  params.delete('event');
  params.delete('eventIndex');
}

// Each detail link reloads a source window around the active event.
export function setDetailNavigationIndex(params: URLSearchParams, pathname: string, index?: number) {
  if (pathname.startsWith('/video/') && params.has('source') && params.has('event') && index !== undefined) {
    params.set('eventIndex', String(index));
  }
}

export function buildCompilationPlaybackUrl(
  path: string,
  options: {
    start?: number;
    videoId?: string;
    exactEventId?: boolean;
    navigationIndex?: number;
    extraParams?: Record<string, string | number | undefined>;
  } = {}
): string {
  const url = new URL(path, 'https://divine.video');
  const params = new URLSearchParams(url.search);

  clearCompilationPlaybackParams(params);

  if (options.extraParams) {
    for (const [key, value] of Object.entries(options.extraParams)) {
      if (value === undefined || value === null || value === '') {
        params.delete(key);
      } else {
        params.set(key, String(value));
      }
    }
  }

  if (!supportsCompilationPlayPath(url.pathname)) {
    params.set('play', 'compilation');
    if (options.videoId) {
      params.set(options.exactEventId ? 'event' : 'video', options.videoId);
      setDetailNavigationIndex(params, url.pathname, options.navigationIndex);
    } else if (options.start !== undefined) {
      params.set('start', String(options.start));
    }
    const query = params.toString();
    return `${url.pathname}${query ? `?${query}` : ''}${url.hash}`;
  }

  const playPath = buildCompilationPlayPath(url.pathname);
  const query = params.toString();
  const hash = formatCompilationAnchor({
    index: options.start,
    videoId: options.videoId,
    exactEventId: options.exactEventId,
  }) || url.hash;

  return `${playPath}${query ? `?${query}` : ''}${hash}`;
}

export function parseCompilationPlaybackParams(
  params: URLSearchParams,
  location?: { pathname?: string; hash?: string },
): CompilationPlaybackParams {
  const isPlayPath = location?.pathname ? isCompilationPlayPath(location.pathname) : false;
  const legacyPlay = params.get('play') === 'compilation';

  if (!isPlayPath && !legacyPlay) {
    return {
      play: false,
      start: undefined,
      videoId: undefined,
      isPlayPath: false,
    };
  }

  const anchor = isPlayPath ? parseCompilationAnchor(location?.hash ?? '') : {};
  const queryStartRaw = params.get('start');
  const parsedQueryStart = queryStartRaw !== null && queryStartRaw !== '' && Number.isFinite(Number(queryStartRaw))
    ? Number(queryStartRaw)
    : undefined;
  const queryEventId = params.get('event') || undefined;
  const queryVideoId = params.get('video') || undefined;
  const videoId = anchor.start === undefined ? anchor.videoId ?? queryEventId ?? queryVideoId : undefined;
  const exactEventId = anchor.start === undefined
    ? (anchor.videoId !== undefined ? Boolean(anchor.exactEventId) : Boolean(queryEventId))
    : false;

  return {
    play: true,
    start: anchor.videoId === undefined ? anchor.start ?? parsedQueryStart : undefined,
    videoId,
    ...(exactEventId ? { exactEventId: true } : {}),
    isPlayPath,
  };
}

export function getCompilationStartIndex(
  request: CompilationPlaybackParams,
  videos: ReadonlyArray<{ id: string; vineId?: string | null }>
): number {
  if (videos.length === 0) {
    return 0;
  }

  if (request.videoId) {
    const exactMatch = videos.findIndex((video) => video.id === request.videoId);
    if (exactMatch >= 0 || request.exactEventId) {
      return exactMatch;
    }
    return videos.findIndex(
      (video) => video.vineId != null && video.vineId === request.videoId
    );
  }

  return Math.min(Math.max(Math.trunc(request.start ?? 0), 0), videos.length - 1);
}

export function needsMoreVideosForCompilationStart(
  request: CompilationPlaybackParams,
  videos: ReadonlyArray<{ id: string; vineId?: string | null }>,
): boolean {
  if (request.videoId) {
    if (request.exactEventId) {
      return !videos.some((video) => video.id === request.videoId);
    }
    return getCompilationStartIndex(request, videos) < 0;
  }
  if (request.start !== undefined) {
    return request.start >= videos.length;
  }
  return false;
}
