// ABOUTME: Reusable HTML fragment generators for edge-templated pages
// ABOUTME: Mirrors AppSidebar, AppHeader, BottomNav, DiscoveryPage, ClassicVinersRow, and VideoCard

import { CLASSIC_VINERS } from '../../../src/data/classicViners.ts';
import { APP_STORE_URL, PLAY_STORE_URL } from '../../../src/lib/mobileStoreLinks.ts';
import { getCategoryMeta } from '../../../src/lib/constants/categoryLabels.ts';
import { hexToNpub, profilePath } from '../bech32.js';
import { escapeHtml, formatCount } from './shell.js';
import { getPreferredEdgeVideoUrl, isVineMigratedVideo } from '../mediaUrls.js';

const CLASSIC_VINERS_INITIAL_COUNT = 10;

const ICON_ATTRS = 'viewBox="0 0 256 256" fill="none" stroke="currentColor" stroke-width="20" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
const PLAY_ICON_SVG = `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>`;
const HEART_ICON_SVG = `<svg ${ICON_ATTRS}><path d="M128 216S28 160 28 92a52 52 0 0 1 100-20 52 52 0 0 1 100 20c0 68-100 124-100 124Z"/></svg>`;
const SEARCH_ICON_SVG = `<svg ${ICON_ATTRS}><circle cx="112" cy="112" r="76"/><line x1="168" y1="168" x2="224" y2="224"/></svg>`;
const HOME_ICON_SVG = `<svg ${ICON_ATTRS}><path d="M40 115V216h64v-56h48v56h64V115a8 8 0 0 0-2.6-5.9l-80-72.7a8 8 0 0 0-10.8 0l-80 72.7a8 8 0 0 0-2.6 5.9Z"/></svg>`;
const COMPASS_ICON_SVG = `<svg ${ICON_ATTRS}><circle cx="128" cy="128" r="96"/><polygon points="172 84 148 148 84 172 108 108 172 84"/></svg>`;
const TREND_ICON_SVG = `<svg ${ICON_ATTRS}><polyline points="232 56 136 152 96 112 24 184"/><polyline points="168 56 232 56 232 120"/></svg>`;
const TROPHY_ICON_SVG = `<svg ${ICON_ATTRS}><path d="M56 48h144v64a72 72 0 0 1-144 0V48Z"/><line x1="128" y1="184" x2="128" y2="224"/><line x1="96" y1="224" x2="160" y2="224"/></svg>`;
const GRID_ICON_SVG = `<svg ${ICON_ATTRS}><rect x="44" y="44" width="68" height="68" rx="8"/><rect x="144" y="44" width="68" height="68" rx="8"/><rect x="44" y="144" width="68" height="68" rx="8"/><rect x="144" y="144" width="68" height="68" rx="8"/></svg>`;
const STAR_ICON_SVG = `<svg ${ICON_ATTRS}><polygon points="128 24 158 88 228 96 176 144 190 214 128 180 66 214 80 144 28 96 98 88 128 24"/></svg>`;
const FLAME_ICON_SVG = `<svg ${ICON_ATTRS}><path d="M128 24c32 36 72 76 72 124a72 72 0 0 1-144 0c0-32 16-64 36-84 4 16 14 28 24 32 0-28 4-52 12-72Z"/></svg>`;
const HASH_ICON_SVG = `<svg ${ICON_ATTRS}><line x1="48" y1="96" x2="224" y2="96"/><line x1="32" y1="160" x2="208" y2="160"/><line x1="108" y1="40" x2="80" y2="216"/><line x1="176" y1="40" x2="148" y2="216"/></svg>`;
const EYE_ICON_SVG = `<svg ${ICON_ATTRS}><path d="M16 128s44-72 112-72 112 72 112 72-44 72-112 72S16 128 16 128Z"/><circle cx="128" cy="128" r="32"/></svg>`;
const REPOST_ICON_SVG = `<svg ${ICON_ATTRS}><polyline points="200 88 224 64 200 40"/><path d="M32 128a64 64 0 0 1 64-64h128"/><polyline points="56 168 32 192 56 216"/><path d="M224 128a64 64 0 0 1-64 64H32"/></svg>`;
const COMMENT_ICON_SVG = `<svg ${ICON_ATTRS}><path d="M45 177a96 96 0 1 1 34 34l-43 13Z"/></svg>`;
const SHARE_ICON_SVG = `<svg ${ICON_ATTRS}><path d="M176 152l48-48-48-48"/><path d="M32 200a96 96 0 0 1 96-96h96"/></svg>`;
const DOWNLOAD_ICON_SVG = `<svg ${ICON_ATTRS}><line x1="128" y1="40" x2="128" y2="160"/><polyline points="84 116 128 160 172 116"/><path d="M40 160v48h176v-48"/></svg>`;
const VOLUME_X_ICON_SVG = `<svg ${ICON_ATTRS}><path d="M80 168H32a8 8 0 0 1-8-8V96a8 8 0 0 1 8-8h48l72-56v192Z"/><line x1="192" y1="104" x2="240" y2="152"/><line x1="240" y1="104" x2="192" y2="152"/></svg>`;

/**
 * Build the synchronous inline bootstrap script placed right after
 * `#divine-ssr-video`. Starts fetching and playing the faststart MP4 while
 * HTML is still parsing, wires pre-hydration Unmute control, and falls back
 * to the original blob if the transcoded rendition is not ready before React
 * adopts the element (which removes its `id` to disarm the fallback listener).
 *
 * When `skipWhenLoggedIn` is true (used on `/`), logged-in visitors skip
 * preview playback because React will render their Home feed instead.
 */
function buildSsrVideoBootstrapScript({ skipWhenLoggedIn = true, skipWhenFiltered = false } = {}) {
  const filterGuard = skipWhenFiltered
    ? `try {
    const q = new URLSearchParams(window.location.search);
    if (q.get('verified') === '1' || q.get('unwatched') === '1') {
      if (muteBtn) muteBtn.style.display = 'none';
      return;
    }
  } catch {
    if (muteBtn) muteBtn.style.display = 'none';
    return;
  }
  `
    : '';
  const loginGuard = skipWhenLoggedIn
    ? `try {
    if (/(?:^|;\\s*)(nostr_login|divine_jwt)=/.test(document.cookie)) {
      if (muteBtn) muteBtn.style.display = 'none';
      return;
    }
    const logins = localStorage.getItem('nostr:login');
    const jwt = localStorage.getItem('keycast_jwt_token');
    if ((logins && logins !== '[]') || (jwt && jwt !== 'null')) {
      if (muteBtn) muteBtn.style.display = 'none';
      return;
    }
  } catch {
    if (muteBtn) muteBtn.style.display = 'none';
    return;
  }
  `
    : '';

  return `<script>(() => {
  const video = document.getElementById('divine-ssr-video');
  if (!video) return;
  const muteBtn = document.getElementById('divine-ssr-mute-btn');
  const playBtn = document.getElementById('divine-ssr-play-btn');

  ${filterGuard}${loginGuard}const source = video.getAttribute('data-src');
  const fallback = video.getAttribute('data-fallback-src');
  if (!source) return;

  function showPlayBtn() {
    if (playBtn && video.id === 'divine-ssr-video') playBtn.hidden = false;
  }
  function hidePlayBtn() {
    if (playBtn) playBtn.hidden = true;
  }

  function play() {
    const attempt = video.play?.();
    if (attempt && typeof attempt.then === 'function') {
      attempt.then(hidePlayBtn, showPlayBtn);
    }
  }

  video.addEventListener('playing', hidePlayBtn);
  video.addEventListener('pause', () => {
    if (video.id === 'divine-ssr-video') showPlayBtn();
  });
  video.addEventListener('error', () => {
    // Disarm once React adopts the live element (captureSsrVideoHandoff strips id).
    if (video.id !== 'divine-ssr-video') return;
    if (fallback && video.src !== fallback) {
      video.src = fallback;
      play();
    }
  }, { once: true });
  video.src = source;
  play();

  if (playBtn) {
    playBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (video.paused) {
        play();
      } else {
        video.pause();
      }
    });
  }

  if (muteBtn) {
    muteBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      video.muted = !video.muted;
      const label = muteBtn.querySelector('[data-mute-label]');
      if (label) label.textContent = video.muted ? 'Unmute' : 'Mute';
      muteBtn.setAttribute('aria-label', video.muted ? 'Unmute video' : 'Mute video');
    });
  }
})();</script>`;
}

export function canPreviewFeedVideo(video) {
  if (
    !video
    || video.age_restricted === true
    || video.moderation_status === 'age_restricted'
    || video.has_content_warning === true
  ) {
    return false;
  }
  if (!Array.isArray(video.tags)) return true;
  return !video.tags.some((tag) => {
    if (!Array.isArray(tag)) return false;
    const [name, value, namespace] = tag;
    return name === 'content-warning'
      || (name === 'l' && namespace === 'content-warning' && typeof value === 'string' && !!value.trim());
  });
}

function parseAspectRatio(video, feedType = '') {
  if (isVineMigratedVideo(video, feedType)) return 1;
  const dim = video?.dim || video?.dimensions;
  if (typeof dim === 'string') {
    const match = /^(\d+)x(\d+)$/i.exec(dim.trim());
    if (match) {
      const w = Number(match[1]);
      const h = Number(match[2]);
      if (w > 0 && h > 0) {
        return Math.min(2.2, Math.max(0.45, Number((w / h).toFixed(4))));
      }
    }
  }
  if (video?.videoWidth > 0 && video?.videoHeight > 0) {
    return Math.min(2.2, Math.max(0.45, Number((video.videoWidth / video.videoHeight).toFixed(4))));
  }
  return 9 / 16;
}

/**
 * Navigation shell matching AppSidebar (desktop) + AppHeader + BottomNav (mobile).
 */
export function navbar({ currentPath = '/', apexDomain = 'divine.video', isSubdomain = false } = {}) {
  const isActive = (path) => currentPath === path ? ' divine-nav-link--active' : '';
  const homeHref = `https://${escapeHtml(apexDomain)}/`;
  const loginHref = isSubdomain ? homeHref : '#signin';
  const loginLabel = isSubdomain ? 'Log in on Divine' : 'Log in';
  const discoverActive = currentPath === '/discovery' || currentPath.startsWith('/discovery/');
  const isHome = currentPath === '/';

  return `<aside class="divine-sidebar" aria-label="Primary navigation">
  <a href="${homeHref}" class="divine-sidebar-logo" aria-label="Divine home">
    <img src="/divine-logo.svg" alt="Divine" width="96" height="22" />
  </a>
  <div class="divine-sidebar-scroll">
    <div class="divine-sidebar-account">
      <a href="${loginHref}" class="divine-sticker-btn">${loginLabel}</a>
    </div>
    <div class="divine-sidebar-badges">
      <a href="${escapeHtml(APP_STORE_URL)}" target="_blank" rel="noopener noreferrer" class="divine-sidebar-badge-apple" aria-label="Download Divine on the App Store">
        <img src="/store-badges/app-store-badge.svg" alt="Download on the App Store" width="120" height="40" />
      </a>
      <a href="${escapeHtml(PLAY_STORE_URL)}" target="_blank" rel="noopener noreferrer" class="divine-sidebar-badge-play" aria-label="Get Divine on Google Play">
        <img src="/store-badges/google-play-badge.png" alt="Get it on Google Play" width="150" height="58" />
      </a>
    </div>
    <nav class="divine-sidebar-nav">
      <a href="/supporters" class="divine-nav-link${isActive('/supporters')}">${HEART_ICON_SVG}<span>Supporters</span></a>
      <a href="/search" class="divine-nav-link${isActive('/search')}">${SEARCH_ICON_SVG}<span>Search</span></a>
      <a href="/discovery/classics" class="divine-nav-link${discoverActive ? ' divine-nav-link--active' : ''}">${COMPASS_ICON_SVG}<span>Discover</span></a>
      <a href="/popular" class="divine-nav-link${isActive('/popular')}">${TREND_ICON_SVG}<span>Popular</span></a>
      <a href="/leaderboard" class="divine-nav-link${isActive('/leaderboard')}">${TROPHY_ICON_SVG}<span>Leaderboard</span></a>
      <a href="/services" class="divine-nav-link${isActive('/services')}">${GRID_ICON_SVG}<span>Services</span></a>
    </nav>
  </div>
</aside>
<header class="divine-mobile-header">
  <a href="${homeHref}" aria-label="Divine home">
    <img src="/divine-logo.svg" alt="Divine" width="104" height="24" />
  </a>
  <div class="divine-mobile-actions">
    <a href="${loginHref}" class="divine-mobile-login">Log in</a>
  </div>
</header>
<nav class="divine-bottom-nav" aria-label="Mobile navigation">
  <a href="${homeHref}" class="divine-bottom-nav-item${isHome ? ' divine-bottom-nav-item--active' : ''}">${HOME_ICON_SVG}<span>Home</span></a>
  <a href="/discovery/classics" class="divine-bottom-nav-item${discoverActive ? ' divine-bottom-nav-item--active' : ''}">${COMPASS_ICON_SVG}<span>Discover</span></a>
  <a href="/popular" class="divine-bottom-nav-item${currentPath === '/popular' ? ' divine-bottom-nav-item--active' : ''}">${TREND_ICON_SVG}<span>Popular</span></a>
  <a href="/search" class="divine-bottom-nav-item${currentPath === '/search' ? ' divine-bottom-nav-item--active' : ''}">${SEARCH_ICON_SVG}<span>Search</span></a>
</nav>`;
}

/**
 * Discovery tab navigation matching the real DiscoveryPage tabs (Classic, Hot, Tags).
 */
export function discoveryTabs({ activeTab = 'hot' } = {}) {
  const tabs = [
    { id: 'classics', label: 'Classic', path: '/discovery/classics', icon: STAR_ICON_SVG },
    { id: 'hot', label: 'Hot', path: '/discovery/hot', icon: FLAME_ICON_SVG },
    { id: 'hashtags', label: 'Tags', path: '/discovery/hashtags', icon: HASH_ICON_SVG },
  ];
  const items = tabs.map(t =>
    `<a href="${t.path}" class="divine-tab${t.id === activeTab ? ' divine-tab--active' : ''}"${t.id === activeTab ? ' aria-current="page"' : ''} aria-label="${t.label}">${t.icon}<span class="divine-tab-label">${t.label}</span></a>`
  ).join('\n    ');
  return `<nav class="divine-tabs" aria-label="Discovery tabs">\n    ${items}\n  </nav>`;
}

/**
 * Horizontal Classic Viners row matching ClassicVinersRow.tsx.
 * Renders only the initial 10 items with lazy/low-priority avatars so they
 * never compete with Video #1 for media bandwidth.
 */
export function classicVinersRow() {
  const items = CLASSIC_VINERS.slice(0, CLASSIC_VINERS_INITIAL_COUNT).map((viner) => {
    const profileHref = `/profile/${hexToNpub(viner.pubkey)}`;
    const name = escapeHtml(viner.name);
    const picture = escapeHtml(viner.picture || '/user-avatar.png');
    return `<a href="${profileHref}" class="divine-viner-item">
      <div class="divine-viner-avatar"><img src="${picture}" alt="" loading="lazy" fetchpriority="low" decoding="async" /></div>
      <span class="divine-viner-name">${name}</span>
    </a>`;
  }).join('\n    ');

  return `<section class="divine-viners" aria-label="Classic Viners">
  <div class="divine-viners-header">
    ${STAR_ICON_SVG}
    <h3 class="divine-viners-title">Classic Viners</h3>
  </div>
  <div class="divine-viners-list">
    ${items}
  </div>
</section>`;
}

/**
 * Single video card matching Divine's brand VideoCard layout.
 * @param {Object} video - Video data from Funnelcake API
 * @param {Object} [options]
 * @param {string} [options.accent] - Brand shadow accent ('green' | 'pink' | 'violet')
 * @param {boolean} [options.isPriority] - First visible card (eager high-priority poster)
 * @param {boolean} [options.enableInstantVideo] - Render instant autoplaying faststart <video>
 * @param {boolean} [options.skipWhenLoggedIn] - Skip preview autoplay when visitor has login cookie/storage
 * @param {string} [options.feedType] - Feed type ('classics' | 'trending' | ...) for rendition choice
 * @param {string} [options.routeVideoId] - Explicit route video ID fallback for canonical links
 * @param {boolean} [options.showDescription] - Render description paragraph when distinct from title
 */
export function videoCard(video, {
  accent = 'green',
  isPriority = false,
  enableInstantVideo = false,
  skipWhenLoggedIn = true,
  skipWhenFiltered = false,
  feedType = '',
  routeVideoId = '',
  showDescription = false,
  headingTag = 'h3',
} = {}) {
  const canPreview = canPreviewFeedVideo(video);
  const title = escapeHtml(video.title || 'Untitled');
  const rawDescription = typeof video.content === 'string' && video.content.trim()
    ? video.content.trim()
    : (typeof video.description === 'string' ? video.description.trim() : '');
  const description = showDescription && rawDescription && rawDescription !== (video.title || '').trim()
    ? escapeHtml(rawDescription)
    : '';
  const thumbnail = canPreview ? escapeHtml(video.thumbnail || '') : '';
  const authorName = escapeHtml(video.author_name || video.authorName || '');
  const authorAvatar = escapeHtml(video.author_avatar || video.authorAvatar || '');
  // SPA convention is /video/{event.id}; d_tag resolution on that route is
  // unverified for native videos, so only fall back to d_tag when id is absent.
  const rawVideoId = video.id || video.d_tag || routeVideoId || '';
  const videoId = escapeHtml(rawVideoId);
  const href = videoId ? `/video/${videoId}` : '#';

  const loops = video.loops || video.loop_count || 0;
  const views = video.views || 0;
  const reactions = (video.embedded_likes || 0) + (video.reactions || video.reaction_count || 0);
  const reposts = (video.embedded_reposts || 0) + (video.reposts || video.repost_count || 0);
  const comments = (video.embedded_comments || 0) + (video.comments || video.comment_count || 0);
  const playbackCount = loops > 0
    ? `${formatCount(loops)} loops`
    : (views > 0 ? `${formatCount(views)} views` : '');

  const isClassic = isVineMigratedVideo(video, feedType);
  const aspectRatio = parseAspectRatio(video, feedType);
  const objectFit = isClassic ? 'cover' : 'contain';
  const mediaStyle = aspectRatio <= 1.1
    ? `aspect-ratio:${aspectRatio};max-width:calc(70vh * ${aspectRatio});margin-inline:auto;`
    : `aspect-ratio:${aspectRatio};`;

  const imgAttrs = isPriority
    ? 'loading="eager" fetchpriority="high" decoding="async"'
    : 'loading="lazy" decoding="async"';

  const thumbImg = thumbnail
    ? `<img src="${thumbnail}" alt="${title}" style="object-fit:${objectFit};" ${imgAttrs} />`
    : `<span style="display:block;width:100%;height:100%;background:#07241B;"></span>`;

  const { preferredUrl, fallbackUrl } = (canPreview && enableInstantVideo)
    ? getPreferredEdgeVideoUrl(video, { feedType })
    : { preferredUrl: '', fallbackUrl: '' };
  const isProgressiveEdgeUrl = Boolean(preferredUrl) && !/\.m3u8(?:$|\?)/i.test(preferredUrl);

  const thumbContent = isProgressiveEdgeUrl
    ? `<video id="divine-ssr-video" class="divine-ssr-video" data-video-id="${videoId}" data-src="${escapeHtml(preferredUrl)}" data-fallback-src="${escapeHtml(fallbackUrl)}"${thumbnail ? ` poster="${thumbnail}"` : ''} autoplay muted playsinline loop preload="auto" crossorigin="anonymous" style="object-fit:${objectFit};"></video>${thumbnail ? `<noscript>${thumbImg}</noscript>` : ''}<button id="divine-ssr-play-btn" type="button" class="divine-ssr-play-btn" aria-label="Play video" hidden>${PLAY_ICON_SVG}</button><button id="divine-ssr-mute-btn" type="button" class="divine-ssr-mute-btn" aria-label="Unmute video">${VOLUME_X_ICON_SVG}<span data-mute-label="true">Unmute</span></button>${buildSsrVideoBootstrapScript({ skipWhenLoggedIn, skipWhenFiltered })}`
    : `<a href="${href}">${thumbImg}<span class="divine-card-play">${PLAY_ICON_SVG}</span></a>`;

  const accentClass = accent === 'pink'
    ? ' divine-card--pink'
    : accent === 'violet'
      ? ' divine-card--violet'
      : '';
  const safeHeadingTag = headingTag === 'h1' ? 'h1' : 'h3';

  return `<article class="divine-card${accentClass}">
  ${authorName ? `<div class="divine-card-header">
    ${authorAvatar ? `<img src="${authorAvatar}" alt="" class="divine-card-avatar" loading="lazy" decoding="async" />` : `<div class="divine-card-avatar"></div>`}
    <div class="divine-card-author-meta">
      <a href="${profilePath(video.pubkey) ?? href}" class="divine-card-author-name">${authorName}</a>
    </div>
  </div>` : ''}
  <div class="divine-card-media" style="${mediaStyle}">
    <div class="divine-card-thumb">${thumbContent}</div>
  </div>
  <div class="divine-card-body">
    <${safeHeadingTag} class="divine-card-title"><a href="${href}">${title}</a></${safeHeadingTag}>
    ${description ? `<p class="divine-card-description">${description}</p>` : ''}
  </div>
  ${playbackCount ? `<div class="divine-card-meta">${EYE_ICON_SVG}<a href="${href}">${playbackCount}</a></div>` : ''}
  <div class="divine-card-actions" role="group" aria-label="Video actions">
    <button type="button" class="divine-card-action" disabled aria-label="${reactions > 0 ? `Like (${formatCount(reactions)})` : 'Like'}">${HEART_ICON_SVG}${reactions > 0 ? `<span>${formatCount(reactions)}</span>` : ''}</button>
    <button type="button" class="divine-card-action" disabled aria-label="${reposts > 0 ? `Repost (${formatCount(reposts)})` : 'Repost'}">${REPOST_ICON_SVG}${reposts > 0 ? `<span>${formatCount(reposts)}</span>` : ''}</button>
    <button type="button" class="divine-card-action" disabled aria-label="${comments > 0 ? `Comment (${formatCount(comments)})` : 'Comment'}">${COMMENT_ICON_SVG}${comments > 0 ? `<span>${formatCount(comments)}</span>` : ''}</button>
    <button type="button" class="divine-card-action" disabled aria-label="Share">${SHARE_ICON_SVG}</button>
    <button type="button" class="divine-card-action" disabled aria-label="Download">${DOWNLOAD_ICON_SVG}</button>
  </div>
</article>`;
}

/**
 * Single-column vertical video feed (matches DiscoveryPage / VideoFeed).
 */
export function videoFeed(videos, { accent = 'green', feedType = '', skipWhenLoggedIn = true } = {}) {
  if (!videos || !videos.length) {
    return `<div class="divine-feed"><p style="text-align:center;color:var(--dv-fg-muted);padding:48px 0;">No videos found</p></div>`;
  }
  const firstPublicIndex = videos.findIndex(canPreviewFeedVideo);
  return `<div class="divine-feed">\n${videos.map((v, i) => videoCard(v, {
    accent,
    isPriority: i === firstPublicIndex,
    enableInstantVideo: i === firstPublicIndex,
    skipWhenLoggedIn,
    skipWhenFiltered: true,
    feedType,
  })).join('\n')}\n</div>`;
}

/**
 * Grid of video cards (matches ProfilePage / SearchPage VideoGrid).
 */
export function videoGrid(videos) {
  if (!videos || !videos.length) {
    return `<div class="divine-grid"><p style="grid-column:1/-1;text-align:center;color:var(--dv-fg-muted);padding:48px 0;">No videos found</p></div>`;
  }
  return `<div class="divine-grid">\n${videos.map((v, i) => videoCard(v, { isPriority: i === 0 })).join('\n')}\n</div>`;
}

/**
 * Links to every category, so each category page leads to the others.
 */
export function categoryLinks(categories, { activeName = '' } = {}) {
  const items = categories.map(({ name }) => {
    const { label, emoji } = getCategoryMeta(name);
    const current = name === activeName ? ' aria-current="page"' : '';
    return `<li><a href="/category/${encodeURIComponent(name)}"${current}>${escapeHtml(`${emoji} ${label}`)}</a></li>`;
  }).join('\n    ');
  return `<nav class="divine-category-links" aria-label="Categories">\n  <ul>\n    ${items}\n  </ul>\n</nav>`;
}

/**
 * Video detail view matching VideoPage's max-w-xl VideoCard.
 * Legacy `/v/` archive aliases withhold instant autoplay until the client's
 * strict archive verification completes.
 */
export function videoDetail(video, { videoId = '', isLegacyAlias = false } = {}) {
  return `<div class="divine-video-page">
  ${videoCard(video, {
    accent: 'green',
    isPriority: true,
    enableInstantVideo: !isLegacyAlias,
    skipWhenLoggedIn: false,
    routeVideoId: videoId,
    showDescription: true,
    headingTag: 'h1',
  })}
</div>`;
}

/**
 * Profile header with avatar, banner, stats.
 */
export function profileHeader(profile) {
  const name = escapeHtml(profile.displayName || profile.username || 'Unknown');
  const nip05 = escapeHtml(profile.nip05 || '');
  const about = escapeHtml(profile.about || '');
  const avatar = escapeHtml(profile.picture || '');
  const banner = escapeHtml(profile.banner || '');

  const followers = profile.followersCount || 0;
  const following = profile.followingCount || 0;
  const videoCount = profile.videoCount || 0;

  const bannerEl = banner
    ? `<img src="${banner}" alt="" class="divine-profile-banner" />`
    : `<div class="divine-profile-banner"></div>`;

  return `<div class="divine-profile">
  ${bannerEl}
  <div class="divine-profile-header">
    ${avatar ? `<img src="${avatar}" alt="${name}" class="divine-profile-avatar" />` : `<div class="divine-profile-avatar"></div>`}
    <div class="divine-profile-info">
      <h1 class="divine-profile-name">${name}</h1>
      ${nip05 ? `<div class="divine-profile-nip05">${nip05}</div>` : ''}
    </div>
    <button class="divine-follow-btn" data-divine-hydrate="follow">Follow</button>
  </div>
  ${about ? `<p class="divine-profile-bio">${about}</p>` : ''}
  <div class="divine-profile-stats-bar">
    <div><span class="divine-profile-stat-value">${formatCount(followers)}</span><span class="divine-profile-stat-label">followers</span></div>
    <div><span class="divine-profile-stat-value">${formatCount(following)}</span><span class="divine-profile-stat-label">following</span></div>
    <div><span class="divine-profile-stat-value">${formatCount(videoCount)}</span><span class="divine-profile-stat-label">videos</span></div>
  </div>
</div>`;
}

/**
 * Simple page footer.
 */
export function footer() {
  return `<footer class="divine-footer">
  <p>Divine &mdash; Short-form looping videos on Nostr</p>
</footer>`;
}
