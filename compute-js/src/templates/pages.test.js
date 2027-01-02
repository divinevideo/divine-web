import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CRITICAL_CSS } from './css.js';
import { hexToNpub } from '../bech32.js';
import { feedPagePath, renderCategoryPage, renderFeedPage, renderProfilePage, renderVideoPage } from './pages.js';

const BREAKOUT = '</script><script>alert(1)</script>\u2028\u2029';

describe('edge page templates', () => {
  it('escapes feed hydration JSON for executable script context', () => {
    const feedJson = JSON.stringify({ videos: [{ title: BREAKOUT }] });

    const html = renderFeedPage({
      videos: [{ title: BREAKOUT, d_tag: 'feed-video' }],
      feedJson,
      feedType: 'trending',
      pathname: '/',
    });

    expect(html).not.toContain('</script><script>alert(1)</script>');
    expect(html).toContain('\\u003c/script>\\u003cscript>alert(1)\\u003c/script>');
    expect(html).toContain('\\u2028\\u2029');
  });

  it('escapes video hydration JSON for executable script context', () => {
    const html = renderVideoPage({
      videoId: 'video-1',
      video: {
        id: 'video-1',
        title: BREAKOUT,
        content: BREAKOUT,
        thumbnail: 'https://example.com/poster.jpg',
      },
    });

    expect(html).not.toContain('</script><script>alert(1)</script>');
    expect(html).toContain('\\u003c/script>\\u003cscript>alert(1)\\u003c/script>');
    expect(html).toContain('\\u2028\\u2029');
  });

  it('escapes profile hydration JSON for executable script context', () => {
    const html = renderProfilePage({
      profile: {
        subdomain: 'alice',
        apexDomain: 'divine.video',
        displayName: BREAKOUT,
        about: BREAKOUT,
      },
      videos: [],
    });

    expect(html).not.toContain('</script><script>alert(1)</script>');
    expect(html).toContain('\\u003c/script>\\u003cscript>alert(1)\\u003c/script>');
    expect(html).toContain('\\u2028\\u2029');
  });

  it('uses the resolved production app entry script and vendor modulepreloads when provided', () => {
    const html = renderFeedPage({
      videos: [],
      pathname: '/',
      staticAssets: {
        mainJs: '/assets/index-abc123.js',
        mainCss: '/assets/index-abc123.css',
        modulePreloads: ['/assets/vendor-react-111.js', '/assets/vendor-query-222.js'],
      },
    });

    expect(html).toContain('<link rel="modulepreload" href="/assets/index-abc123.js" crossorigin />');
    expect(html).toContain('<link rel="modulepreload" href="/assets/vendor-react-111.js" crossorigin />');
    expect(html).toContain('<link rel="modulepreload" href="/assets/vendor-query-222.js" crossorigin />');
    expect(html).toContain('<script type="module" src="/assets/index-abc123.js"></script>');
    expect(html).toContain('<link rel="stylesheet" href="/assets/index-abc123.css" />');
    expect(html).toContain('media="print" onload="this.media=\'all\'"');
    expect(html).not.toContain('/src/main.tsx');
  });

  it('does not fall back to the Vite dev entry when static assets are absent', () => {
    const html = renderFeedPage({ videos: [], pathname: '/' });

    expect(html).not.toContain('/src/main.tsx');
  });

  it('renders and caches /index.html as the homepage rather than a page of its own', () => {
    expect(feedPagePath('/index.html')).toBe('/');
    expect(feedPagePath('/')).toBe('/');
    expect(feedPagePath('/discovery/hot')).toBe('/discovery/hot');
    expect(readFileSync('compute-js/src/edgeHandler.js', 'utf8')).toContain('const CACHE_KEY = `page:feed:${feedPagePath(pathname)}`;');
  });

  it('refuses to render a feed without its path instead of defaulting to the homepage', () => {
    expect(() => renderFeedPage({ videos: [], feedType: 'trending' })).toThrow(TypeError);
  });

  it('keeps critical CSS free of layout gradients', () => {
    expect(CRITICAL_CSS).not.toMatch(/(?:linear|radial)-gradient\(/);
  });

  it('links video cards to /video/{event.id}, falling back to d_tag', () => {
    const html = renderFeedPage({
      videos: [
        { id: 'event-id-1', d_tag: 'dtag-1', title: 'A' },
        { d_tag: 'dtag-2', title: 'B' },
      ],
      feedType: 'trending',
      pathname: '/',
    });

    expect(html).toContain('href="/video/event-id-1"');
    expect(html).toContain('href="/video/dtag-2"');
  });

  it('marks video page hydration JSON with a non-feed feed type', () => {
    const html = renderVideoPage({
      videoId: 'video-1',
      video: { id: 'video-1', title: 'A video' },
    });

    expect(html).toContain('window.__DIVINE_FEED__=');
    expect(html).toContain('window.__DIVINE_FEED_TYPE__="single"');
  });

  it('renders the real sidebar + single-column feed layout without dead tabs or video preload', () => {
    const html = renderFeedPage({
      videos: [
        {
          id: 'vid-1',
          title: 'First clip',
          thumbnail: 'https://media.divine.video/thumb.jpg',
          video_url: 'https://media.divine.video/vid.mp4',
        },
      ],
      feedType: 'trending',
      pathname: '/',
    });

    expect(html).toContain('class="divine-sidebar"');
    expect(html).toContain('class="divine-feed"');
    expect(html).toContain('href="/discovery/classics"');
    expect(html).toContain('href="/discovery/hot"');
    expect(html).toContain('href="/discovery/hashtags"');
    expect(html).not.toContain('href="/discovery/new"');
    expect(html).not.toContain('href="/discovery/top"');
    expect(html).toContain('rel="preload" href="https://media.divine.video/thumb.jpg" as="image"');
    expect(html).not.toContain('as="video"');
    expect(html).toContain('rel="preconnect" href="https://api.divine.video"');
  });

  it('includes VideoObject JSON-LD structured data on video pages', () => {
    const html = renderVideoPage({
      videoId: 'video-1',
      video: {
        id: 'video-1',
        title: 'Test Loop',
        description: 'A 6-second loop',
        thumbnail: 'https://media.divine.video/thumb.jpg',
        video_url: 'https://media.divine.video/video.mp4',
        author_name: 'Alice',
        created_at: 1700000000,
      },
    });

    expect(html).toContain('<script type="application/ld+json">');
    expect(html).toContain('"@type":"VideoObject"');
    expect(html).toContain('"embedUrl":"https://divine.video/embed/video-1"');
    expect(html).toContain('"contentUrl":"https://media.divine.video/video.mp4"');
    expect(html).toContain('"uploadDate":"2023-11-14T22:13:20.000Z"');
  });

  it('omits media URLs, poster preload, and VideoObject JSON-LD for age-restricted video pages', () => {
    const html = renderVideoPage({
      videoId: 'restricted-1',
      video: {
        id: 'restricted-1',
        title: 'Age-gated clip',
        thumbnail: 'https://media.divine.video/secret-thumb.jpg',
        video_url: 'https://media.divine.video/secret-video.mp4',
        age_restricted: true,
      },
    });

    expect(html).not.toContain('secret-thumb.jpg');
    expect(html).not.toContain('secret-video.mp4');
    expect(html).not.toContain('"contentUrl"');
    expect(html).not.toContain('application/ld+json');
  });

  it('omits thumbnails for age-restricted video cards on feed and profile pages', () => {
    const restrictedVideo = {
      id: 'restricted-card-1',
      title: 'Gated card',
      thumbnail: 'https://media.divine.video/restricted-card-thumb.jpg',
      age_restricted: true,
    };

    const feedHtml = renderFeedPage({
      videos: [restrictedVideo],
      feedType: 'trending',
      pathname: '/',
    });
    const profileHtml = renderProfilePage({
      profile: { subdomain: 'alice', apexDomain: 'divine.video', displayName: 'Alice' },
      videos: [restrictedVideo],
      canonicalUrl: 'https://divine.video/@alice',
    });

    expect(feedHtml).not.toContain('restricted-card-thumb.jpg');
    expect(profileHtml).not.toContain('restricted-card-thumb.jpg');
  });

  it('uses explicit canonicalUrl for apex /@username profile pages without double-escaping', () => {
    const html = renderProfilePage({
      profile: {
        subdomain: 'alice',
        apexDomain: 'divine.video',
        displayName: 'Alice',
      },
      videos: [],
      canonicalUrl: 'https://divine.video/@alice',
    });

    expect(html).toContain('<link rel="canonical" href="https://divine.video/@alice" />');
    expect(html).toContain('<meta property="og:url" content="https://divine.video/@alice" />');
  });

  it('emits preserved modulepreload links and secondary module scripts from staticAssets', () => {
    const html = renderFeedPage({
      videos: [],
      pathname: '/',
      staticAssets: {
        mainJs: '/assets/index-abc123.js',
        mainCss: '/assets/index-abc123.css',
        modulePreloads: ['/assets/react-vendor-111.js', '/assets/nostr-222.js'],
        extraScripts: ['/assets/stripSignInCode-333.js'],
      },
    });

    expect(html).toContain('<link rel="modulepreload" href="/assets/index-abc123.js" crossorigin />');
    expect(html).toContain('<link rel="modulepreload" href="/assets/react-vendor-111.js" crossorigin />');
    expect(html).toContain('<link rel="modulepreload" href="/assets/nostr-222.js" crossorigin />');
    expect(html).toContain('<script type="module" src="/assets/stripSignInCode-333.js"></script>');
    expect(html.indexOf('/assets/stripSignInCode-333.js')).toBeLessThan(
      html.indexOf('<script type="module" src="/assets/index-abc123.js"></script>'),
    );
  });

  it('renders an instant autoplaying faststart video for Card #1 on feed pages with cookie guard and fallback', () => {
    const hash1 = '1'.repeat(64);
    const hash2 = '2'.repeat(64);
    const classicsHtml = renderFeedPage({
      videos: [
        {
          id: 'vid-1',
          title: 'Classic clip',
          thumbnail: 'https://media.divine.video/thumb-1.jpg',
          video_url: `https://media.divine.video/${hash1}`,
          platform: 'vine',
        },
        {
          id: 'vid-2',
          title: 'Second clip',
          thumbnail: 'https://media.divine.video/thumb-2.jpg',
          video_url: `https://media.divine.video/${hash2}`,
        },
      ],
      feedType: 'classics',
      pathname: '/',
    });

    expect(classicsHtml).toContain('id="divine-ssr-video"');
    expect(classicsHtml).toContain(`data-src="https://media.divine.video/${hash1}/480p.mp4"`);
    expect(classicsHtml).toContain(`data-fallback-src="https://media.divine.video/${hash1}"`);
    expect(classicsHtml).toContain('poster="https://media.divine.video/thumb-1.jpg"');
    expect(classicsHtml).toContain('<noscript><img src="https://media.divine.video/thumb-1.jpg"');
    expect(classicsHtml).toContain('(nostr_login|divine_jwt)=');
    // Only Card #1 gets the instant video element; Card #2 stays an image
    expect(classicsHtml.match(/id="divine-ssr-video"/g)).toHaveLength(1);
    expect(classicsHtml).not.toContain(`data-src="https://media.divine.video/${hash2}`);
    expect(classicsHtml).toContain('<img src="https://media.divine.video/thumb-2.jpg"');

    // Modern upload on trending feed prefers 720p.mp4
    const trendingHtml = renderFeedPage({
      videos: [
        {
          id: 'vid-modern',
          title: 'Modern clip',
          thumbnail: 'https://media.divine.video/thumb-modern.jpg',
          video_url: `https://media.divine.video/${hash2}.mp4`,
        },
      ],
      feedType: 'trending',
      pathname: '/discovery/hot',
    });

    expect(trendingHtml).toContain(`data-src="https://media.divine.video/${hash2}/720p.mp4"`);
    expect(trendingHtml).toContain(`data-fallback-src="https://media.divine.video/${hash2}.mp4"`);
  });

  it('never renders #divine-ssr-video or leaks video_url for age-restricted cards or profile grids', () => {
    const hash = '3'.repeat(64);
    const restrictedHtml = renderFeedPage({
      videos: [
        {
          id: 'restricted-1',
          title: 'Gated video',
          thumbnail: 'https://media.divine.video/secret-thumb.jpg',
          video_url: `https://media.divine.video/${hash}`,
          age_restricted: true,
        },
      ],
      feedType: 'trending',
      pathname: '/',
    });

    expect(restrictedHtml).not.toContain('id="divine-ssr-video"');
    expect(restrictedHtml).not.toContain('<video');
    expect(restrictedHtml).not.toContain(hash);

    const profileHtml = renderProfilePage({
      profile: { subdomain: 'alice', apexDomain: 'divine.video', displayName: 'Alice' },
      videos: [
        {
          id: 'profile-vid-1',
          title: 'Profile clip',
          thumbnail: 'https://media.divine.video/thumb-p.jpg',
          video_url: `https://media.divine.video/${hash}`,
        },
      ],
    });

    expect(profileHtml).not.toContain('id="divine-ssr-video"');
    expect(profileHtml).not.toContain('<video');
  });

  it.each([
    [['content-warning']],
    [['l', 'flashing-lights', 'content-warning']],
  ])('does not preview a creator-labeled clip before the viewer reveals it (%j)', (tag) => {
    const warnedVideo = 'https://media.divine.video/warned.mp4';
    const warnedPoster = 'https://media.divine.video/warned.jpg';
    const publicVideo = 'https://media.divine.video/public.mp4';
    const html = renderFeedPage({
      videos: [
        { id: 'warned', video_url: warnedVideo, thumbnail: warnedPoster, tags: [tag] },
        { id: 'public', video_url: publicVideo },
      ],
      feedType: 'trending',
      pathname: '/discovery/hot',
    });

    expect(html).not.toContain(warnedVideo);
    expect(html).not.toContain(warnedPoster);
    expect(html).toContain(`data-src="${publicVideo}"`);
  });

  it('executes the inline #divine-ssr-video script for anonymous visitors, falls back on error, and skips logged-in users', () => {
    const hash = '4'.repeat(64);
    const html = renderFeedPage({
      videos: [
        {
          id: 'vid-run',
          title: 'Runtime test',
          thumbnail: 'https://media.divine.video/thumb-run.jpg',
          video_url: `https://media.divine.video/${hash}`,
          platform: 'vine',
        },
      ],
      feedType: 'classics',
      pathname: '/',
    });

    const scriptMatch = html.match(/<video id="divine-ssr-video"[\s\S]*?<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch).not.toBeNull();
    const bootstrapCode = scriptMatch[1];

    const mountThumb = () => {
      document.body.innerHTML = '';
      const thumbMatch = html.match(/<div class="divine-card-thumb">([\s\S]*?)<\/div>/);
      document.body.innerHTML = thumbMatch[1];
      const video = document.getElementById('divine-ssr-video');
      let playCalls = 0;
      video.play = () => {
        playCalls += 1;
        return Promise.resolve();
      };
      return { video, getPlayCalls: () => playCalls };
    };

    // Anonymous visitor: starts faststart 480p.mp4 immediately and falls back to original on error
    document.cookie = 'nostr_login=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
    document.cookie = 'divine_jwt=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
    localStorage.setItem('nostr:login', '[]');
    localStorage.setItem('keycast_jwt_token', 'null');
    const anon = mountThumb();
    new Function(bootstrapCode)();
    expect(anon.video.src).toBe(`https://media.divine.video/${hash}/480p.mp4`);
    expect(anon.getPlayCalls()).toBe(1);

    anon.video.dispatchEvent(new Event('error'));
    expect(anon.video.src).toBe(`https://media.divine.video/${hash}`);
    expect(anon.getPlayCalls()).toBe(2);

    // Logged-in visitor (nostr_login cookie): skips loading/playing the public feed video
    document.cookie = 'nostr_login=1';
    const loggedIn = mountThumb();
    new Function(bootstrapCode)();
    expect(loggedIn.video.getAttribute('src')).toBeNull();
    expect(loggedIn.getPlayCalls()).toBe(0);

    // A stored session also suppresses playback if the browser dropped its cookie.
    document.cookie = 'nostr_login=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
    for (const [key, value] of [
      ['nostr:login', '[{"type":"extension"}]'],
      ['keycast_jwt_token', '"test-session"'],
    ]) {
      localStorage.setItem(key, value);
      try {
        const storedSession = mountThumb();
        new Function(bootstrapCode)();
        expect(storedSession.video.getAttribute('src')).toBeNull();
        expect(storedSession.getPlayCalls()).toBe(0);
      } finally {
        localStorage.removeItem(key);
      }
    }

    document.body.innerHTML = '';
  });

  it('aligns feed chrome with the real app (sidebar login & badges, ClassicVinersRow, mobile bottom nav, and working pre-hydration mute toggle)', () => {
    const hash = '5'.repeat(64);
    const html = renderFeedPage({
      videos: [
        {
          id: 'vid-align',
          title: 'Aligned clip',
          thumbnail: 'https://media.divine.video/thumb-align.jpg',
          video_url: `https://media.divine.video/${hash}`,
          platform: 'vine',
          author_name: 'SampleCreator',
        },
      ],
      feedType: 'classics',
      pathname: '/',
    });

    // Desktop sidebar matches AppSidebar: top Log in sticker + App Store / Play badges
    expect(html).toContain('class="divine-sidebar-account"');
    expect(html).toContain('/store-badges/app-store-badge.svg');
    expect(html).toContain('/store-badges/google-play-badge.png');
    // Mobile bottom nav matches BottomNav
    expect(html).toContain('class="divine-bottom-nav"');
    // Classics renders ClassicVinersRow with low-priority lazy avatars
    expect(html).toContain('class="divine-viners"');
    expect(html).toContain('Classic Viners');
    expect(html).toContain('fetchpriority="low"');
    // Media box caps height at 70vh matching VideoCard
    expect(html).toContain('max-width:calc(70vh * 1)');
    // Video carries data-video-id for strict DOM adoption matching
    expect(html).toContain('data-video-id="vid-align"');

    // Pre-hydration action controls are inert disabled buttons (never reload links) with accessible names
    expect(html).toContain('<button type="button" class="divine-card-action" disabled aria-label="Like">');
    expect(html).toContain('<button type="button" class="divine-card-action" disabled aria-label="Repost">');
    expect(html).toContain('<button type="button" class="divine-card-action" disabled aria-label="Comment">');
    expect(html).toContain('<button type="button" class="divine-card-action" disabled aria-label="Share">');
    expect(html).toContain('<button type="button" class="divine-card-action" disabled aria-label="Download">');
    expect(html).not.toContain('class="divine-card-action" href=');
    expect(html).not.toMatch(/<a[^>]+class="divine-card-action"/);

    // Pre-hydration Unmute button works before React loads
    const scriptMatch = html.match(/<video id="divine-ssr-video"[\s\S]*?<script>([\s\S]*?)<\/script>/);
    const thumbMatch = html.match(/<div class="divine-card-thumb">([\s\S]*?)<\/div>/);
    expect(scriptMatch).not.toBeNull();
    expect(thumbMatch).not.toBeNull();

    document.cookie = 'nostr_login=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
    document.cookie = 'divine_jwt=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
    localStorage.setItem('nostr:login', '[]');
    localStorage.setItem('keycast_jwt_token', 'null');
    document.body.innerHTML = thumbMatch[1];
    const video = document.getElementById('divine-ssr-video');
    const muteBtn = document.getElementById('divine-ssr-mute-btn');
    video.play = () => Promise.resolve();
    video.muted = true;

    new Function(scriptMatch[1])();
    muteBtn.click();
    expect(video.muted).toBe(false);
    expect(muteBtn.textContent).toContain('Mute');

    // Disarms the bootstrap error fallback once React adopts the element and strips its id
    const adoptedPlayCalls = [];
    video.play = () => {
      adoptedPlayCalls.push(1);
      return Promise.resolve();
    };
    video.removeAttribute('id');
    video.src = 'https://media.divine.video/custom-react-stream.mp4';
    video.dispatchEvent(new Event('error'));
    expect(video.src).toBe('https://media.divine.video/custom-react-stream.mp4');
    expect(adoptedPlayCalls).toHaveLength(0);

    // Logged-in visitor on / hides the mute button when preview playback is skipped
    document.cookie = 'nostr_login=1';
    document.body.innerHTML = thumbMatch[1];
    const loggedInMuteBtn = document.getElementById('divine-ssr-mute-btn');
    new Function(scriptMatch[1])();
    expect(loggedInMuteBtn.style.display).toBe('none');
    document.cookie = 'nostr_login=; expires=Thu, 01 Jan 1970 00:00:00 GMT';

    document.body.innerHTML = '';
  });

  it('defers checked bare media on encoded hex links while keeping public metadata', () => {
    const id = 'a'.repeat(64);
    const video = {
      id, title: 'Test clip', thumbnail: 'https://media.example/poster.jpg',
      video_url: 'https://media.example/video.mp4',
    };
    const html = renderVideoPage({ videoId: '%61' + id.slice(1), video });
    expect(html).toContain('og:image');
    expect(html).not.toContain('<video');
    expect(html).not.toMatch(/<(?:link|img) [^>]*poster\.jpg/);
    expect(renderVideoPage({ videoId: id, author: 'b'.repeat(64), video })).toContain('<video');
  });

  it('renders single video pages with the matching VideoCard layout and instant autoplaying #divine-ssr-video (including for logged-in visitors)', () => {
    const hash = '6'.repeat(64);
    const html = renderVideoPage({
      videoId: 'vid-single',
      video: {
        id: 'vid-single',
        pubkey: 'a'.repeat(64),
        kind: 34236,
        d_tag: 'single-d',
        title: 'Single clip',
        description: 'Clip description',
        thumbnail: 'https://media.divine.video/single-thumb.jpg',
        video_url: `https://media.divine.video/${hash}`,
        author_name: 'Alice',
        reactions: 12,
        comments: 3,
      },
    });

    expect(html).toContain('class="divine-video-page"');
    expect(html).toContain('id="divine-ssr-video"');
    expect(html).toContain('<h1 class="divine-card-title">');
    expect(html).toContain(`data-src="https://media.divine.video/${hash}/720p.mp4"`);
    expect(html).toContain('data-video-id="vid-single"');
    // Direct /video/:id pages play even when logged in
    expect(html).not.toContain('(nostr_login|divine_jwt)=');

    // Legacy /v/:id archive aliases withhold instant autoplay until strict client verification completes
    const legacyHtml = renderVideoPage({
      videoId: 'hBFP5LFKUOU',
      isLegacyAlias: true,
      video: {
        id: 'vid-single',
        title: 'Legacy Vine clip',
        thumbnail: 'https://media.divine.video/single-thumb.jpg',
        video_url: `https://media.divine.video/${hash}`,
      },
    });
    expect(legacyHtml).not.toContain('id="divine-ssr-video"');
    expect(legacyHtml).not.toContain('<video');
  });

  it('points vanity subdomain Log in links at the apex domain and apex Log in links at in-place #signin', () => {
    const subdomainHtml = renderProfilePage({
      profile: { subdomain: 'alice', apexDomain: 'divine.video', displayName: 'Alice' },
      videos: [],
    });

    expect(subdomainHtml).toContain('href="https://divine.video/" class="divine-sticker-btn">Log in on Divine</a>');
    expect(subdomainHtml).not.toContain('href="#signin"');
    expect(subdomainHtml).not.toContain('href="/#login"');

    const apexHtml = renderFeedPage({
      videos: [],
      feedType: 'trending',
      pathname: '/discovery/hot',
    });
    expect(apexHtml).toContain('href="#signin" class="divine-sticker-btn">Log in</a>');
    expect(apexHtml).not.toContain('href="/#login"');
  });

  it('keeps synthetic OG fallback title and og.png out of single-video hydration JSON and poster preloads', () => {
    const html = renderVideoPage({
      videoId: 'untitled-1',
      video: {
        id: 'untitled-1',
        pubkey: 'a'.repeat(64),
        kind: 34236,
        d_tag: 'untitled-1',
        title: 'Video on Divine',
        rawTitle: null,
        thumbnail: 'https://divine.video/og.png',
        rawThumbnail: null,
        video_url: 'https://media.divine.video/clip.mp4',
        created_at: 1700000000,
      },
    });

    // OG tags still receive the fallback metadata
    expect(html).toContain('property="og:image" content="https://divine.video/og.png"');
    expect(html).toContain('<title>Video on Divine - Divine</title>');
    // No poster preload or video poster attribute for synthetic og.png
    expect(html).not.toContain('rel="preload" href="https://divine.video/og.png"');
    expect(html).not.toContain('poster="https://divine.video/og.png"');
    // Hydration JSON omits synthetic og.png and fallback title
    const feedMatch = html.match(/window\.__DIVINE_FEED__=([^;]+);window\.__DIVINE_FEED_TYPE__="single"/);
    expect(feedMatch).not.toBeNull();
    const hydrated = JSON.parse(feedMatch[1]);
    expect(hydrated.videos[0].thumbnail).toBeUndefined();
    expect(hydrated.videos[0].title).toBeUndefined();
  });

  it('marks has_content_warning in single-video hydration JSON and restricts age-gated l tags to content-warning namespace', () => {
    const warnedHtml = renderVideoPage({
      videoId: 'warned-single',
      video: {
        id: 'warned-single',
        pubkey: 'a'.repeat(64),
        kind: 34236,
        d_tag: 'warned-single',
        title: 'Flashing video',
        thumbnail: 'https://media.divine.video/warned-thumb.jpg',
        video_url: 'https://media.divine.video/warned-clip.mp4',
        created_at: 1700000000,
        tags: [['l', 'flashing-lights', 'content-warning']],
      },
    });

    expect(warnedHtml).not.toContain('id="divine-ssr-video"');
    const feedMatch = warnedHtml.match(/window\.__DIVINE_FEED__=([^;]+);window\.__DIVINE_FEED_TYPE__="single"/);
    expect(feedMatch).not.toBeNull();
    expect(JSON.parse(feedMatch[1]).videos[0].has_content_warning).toBe(true);

    const gatedHtml = renderVideoPage({
      videoId: 'gated-label',
      video: {
        id: 'gated-label',
        age_restricted: true,
        tags: [
          ['l', 'nudity', 'content-warning'],
          ['l', 'private-label-value', 'other-namespace'],
        ],
      },
    });
    expect(gatedHtml).toContain('nudity');
    expect(gatedHtml).not.toContain('private-label-value');
  });

  it('does not leak media tags, hashes, or secondary media fields inside window.__DIVINE_FEED__ for age-restricted video pages', () => {
    const secretHash = 'f'.repeat(64);
    const html = renderVideoPage({
      videoId: 'restricted-2',
      video: {
        id: 'restricted-2',
        d_tag: secretHash,
        originExternalId: secretHash,
        title: 'Gated clip',
        thumbnail: 'https://media.divine.video/secret-thumb-2.jpg',
        video_url: 'https://media.divine.video/secret-video-2.mp4',
        hls_url: 'https://media.divine.video/secret-hls.m3u8',
        hlsUrl: 'https://media.divine.video/secret-hls-2.m3u8',
        fallback_urls: ['https://media.divine.video/secret-fallback.mp4'],
        poster: 'https://media.divine.video/secret-poster.jpg',
        age_restricted: true,
        tags: [
          ['d', secretHash],
          ['origin', 'vine', secretHash],
          ['t', 'safe-tag'],
          ['imeta', 'url https://media.divine.video/secret-video-2.mp4', 'image https://media.divine.video/secret-thumb-2.jpg'],
          ['x', secretHash],
          ['ox', secretHash],
          ['fallback', 'https://media.divine.video/secret-fallback-tag.mp4'],
          ['streaming', 'https://media.divine.video/secret-stream.m3u8'],
          ['hls', 'https://media.divine.video/secret-hls-tag.m3u8'],
          ['r', 'https://media.divine.video/secret-r.mp4'],
        ],
      },
    });

    expect(html).not.toContain('secret-thumb-2.jpg');
    expect(html).not.toContain('secret-video-2.mp4');
    expect(html).not.toContain('secret-hls.m3u8');
    expect(html).not.toContain('secret-hls-2.m3u8');
    expect(html).not.toContain('secret-fallback.mp4');
    expect(html).not.toContain('secret-poster.jpg');
    expect(html).not.toContain(secretHash);
    expect(html).not.toContain('secret-fallback-tag.mp4');
    expect(html).not.toContain('secret-stream.m3u8');
    expect(html).not.toContain('secret-hls-tag.m3u8');
    expect(html).not.toContain('secret-r.mp4');
    expect(html).toContain('safe-tag');
    expect(html).not.toContain('id="divine-ssr-video"');
  });

  it('matches React VideoCard 9/16 fallback aspect ratio for modern videos missing dimensions while keeping Classics 1:1', () => {
    const modernHtml = renderFeedPage({
      videos: [
        {
          id: 'modern-no-dim',
          title: 'Modern clip without dim',
          thumbnail: 'https://media.divine.video/modern.jpg',
          video_url: 'https://media.divine.video/modern.mp4',
        },
      ],
      feedType: 'trending',
      pathname: '/discovery/hot',
    });

    expect(modernHtml).toContain('aspect-ratio:0.5625;max-width:calc(70vh * 0.5625);');

    const classicHtml = renderFeedPage({
      videos: [
        {
          id: 'classic-no-dim',
          title: 'Classic clip without dim',
          thumbnail: 'https://media.divine.video/classic.jpg',
          video_url: 'https://media.divine.video/classic.mp4',
          platform: 'vine',
        },
      ],
      feedType: 'classics',
      pathname: '/discovery/classics',
    });

    expect(classicHtml).toContain('aspect-ratio:1;max-width:calc(70vh * 1);');
  });

  it('reveals a keyboard-accessible Play button when pre-hydration autoplay is rejected and starts playback on activation', async () => {
    const hash = '7'.repeat(64);
    const html = renderVideoPage({
      videoId: 'vid-autoplay-blocked',
      video: {
        id: 'vid-autoplay-blocked',
        pubkey: 'a'.repeat(64),
        kind: 34236,
        d_tag: 'vid-autoplay-blocked',
        title: 'Blocked autoplay clip',
        thumbnail: 'https://media.divine.video/blocked-thumb.jpg',
        video_url: `https://media.divine.video/${hash}`,
        created_at: 1700000000,
      },
    });

    const scriptMatch = html.match(/<video id="divine-ssr-video"[\s\S]*?<script>([\s\S]*?)<\/script>/);
    const thumbMatch = html.match(/<div class="divine-card-thumb">([\s\S]*?)<\/div>/);
    expect(scriptMatch).not.toBeNull();
    expect(thumbMatch).not.toBeNull();

    document.body.innerHTML = thumbMatch[1];
    const video = document.getElementById('divine-ssr-video');
    const playBtn = document.getElementById('divine-ssr-play-btn');
    expect(playBtn?.tagName).toBe('BUTTON');
    expect(playBtn?.getAttribute('type')).toBe('button');
    expect(playBtn?.getAttribute('aria-label')).toBe('Play video');
    expect(playBtn?.hidden).toBe(true);

    let playCalls = 0;
    let isPaused = true;
    Object.defineProperty(video, 'paused', { get: () => isPaused, configurable: true });
    video.play = () => {
      playCalls += 1;
      if (playCalls === 1) {
        return Promise.reject(new DOMException('Autoplay blocked', 'NotAllowedError'));
      }
      isPaused = false;
      return Promise.resolve();
    };

    new Function(scriptMatch[1])();
    await Promise.resolve();
    await Promise.resolve();

    expect(playCalls).toBe(1);
    expect(playBtn?.hidden).toBe(false);

    // Activating the keyboard-accessible button retries play() and hides the Play overlay
    playBtn.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(playCalls).toBe(2);
    expect(playBtn?.hidden).toBe(true);
    document.body.innerHTML = '';
  });
});

describe('creator links', () => {
  const pubkey = 'a'.repeat(64);
  const video = { id: 'vid-1', pubkey, title: 'Clip', authorName: 'Alice', video_url: 'https://media.example/a.mp4' };

  it('links the author name to the creator, on the card and in the structured data', () => {
    const html = renderVideoPage({ videoId: 'vid-1', video });
    const npub = hexToNpub(pubkey);

    expect(html).toContain(`<a href="/profile/${npub}" class="divine-card-author-name">Alice</a>`);
    expect(html).toContain(`"url":"https://divine.video/profile/${npub}"`);
  });

  it.each([undefined, '', 'not-a-pubkey'])('keeps the video link when the pubkey is %s', (badPubkey) => {
    const html = renderVideoPage({ videoId: 'vid-1', video: { ...video, pubkey: badPubkey } });

    expect(html).toContain('<a href="/video/vid-1" class="divine-card-author-name">Alice</a>');
    expect(html).not.toContain('/profile/npub');
  });
});

describe('renderCategoryPage', () => {
  it('escapes names from the API', () => {
    const html = renderCategoryPage({
      category: { name: '<b>x', video_count: 3 },
      categories: [{ name: '"><script>', video_count: 1 }],
      videos: [{ id: 'v', title: '<i>t' }],
    });

    expect(html).not.toContain('<b>x');
    expect(html).not.toContain('"><script>');
    expect(html).toContain('href="/category/%22%3E%3Cscript%3E"');
  });
});
