// ABOUTME: Critical inline CSS for edge-templated HTML pages
// ABOUTME: Mirrors AppLayout, AppSidebar, AppHeader, BottomNav, DiscoveryPage, ClassicVinersRow, and VideoCard before React mounts

/**
 * Critical CSS inlined in <style> tags for edge-rendered pages.
 * Matches the real Divine brand system (off-white #F9F7F6 / dark green #07241B,
 * Bricolage Grotesque + Inter, 240px desktop sidebar, max-w-2xl single-column
 * feed, max-h-[70vh] media box, chunky brand cards with offset shadows, zero layout gradients).
 */
export const CRITICAL_CSS = `
:root {
  --dv-bg: #F9F7F6;
  --dv-surface: #F9F7F6;
  --dv-muted: #F1ECE9;
  --dv-fg: #07241B;
  --dv-fg-muted: rgba(7, 36, 27, 0.72);
  --dv-border: #E5DFDC;
  --dv-brand: #27C58B;
  --dv-brand-text: #0D7A50;
  --dv-brand-ink: #07241B;
  --dv-brand-light-green: #D0FBCB;
  --dv-sticker-ink: #07241B;
  --dv-accent-green: #27C58B;
  --dv-accent-pink: #FF7FAF;
  --dv-accent-violet: #A3A9FF;
}
:root.dark {
  --dv-bg: #07241B;
  --dv-surface: #07241B;
  --dv-muted: #0D3226;
  --dv-fg: #F9F7F6;
  --dv-fg-muted: rgba(249, 247, 246, 0.72);
  --dv-border: #1D4D3D;
  --dv-brand-text: #27C58B;
  --dv-brand-light-green: #0E3A2C;
  --dv-sticker-ink: #F9F7F6;
}
@media (prefers-color-scheme: dark) {
  :root:not(.light) {
    --dv-bg: #07241B;
    --dv-surface: #07241B;
    --dv-muted: #0D3226;
    --dv-fg: #F9F7F6;
    --dv-fg-muted: rgba(249, 247, 246, 0.72);
    --dv-border: #1D4D3D;
    --dv-brand-text: #27C58B;
    --dv-brand-light-green: #0E3A2C;
    --dv-sticker-ink: #F9F7F6;
  }
}

*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
html, body { min-height: 100vh; font-family: 'Inter Variable', 'Inter', system-ui, -apple-system, sans-serif; }
body { background-color: var(--dv-bg); color: var(--dv-fg); -webkit-font-smoothing: antialiased; }
a { color: inherit; text-decoration: none; }
button { font: inherit; color: inherit; background: transparent; border: 0; cursor: pointer; }
img, video { max-width: 100%; display: block; }

/* App shell: 240px fixed desktop sidebar + offset main column */
.divine-shell { min-height: 100vh; display: flex; flex-direction: column; }

.divine-sidebar {
  display: none;
  position: fixed; left: 0; top: 0; bottom: 0; width: 240px; height: 100svh; z-index: 40;
  flex-direction: column;
  background: var(--dv-bg);
  border-right: 1px solid var(--dv-border);
}
.divine-sidebar-logo {
  display: flex; align-items: center; height: 56px; padding: 0 20px; flex-shrink: 0;
}
.divine-sidebar-logo img { height: 22px; width: auto; }
.divine-sidebar-scroll {
  flex: 1; overflow-y: auto; overflow-x: hidden;
}
.divine-sidebar-account {
  padding: 6px 16px 16px;
}
.divine-sticker-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  width: 100%; height: 44px; padding: 0 16px;
  background: var(--dv-brand); color: var(--dv-brand-ink);
  border: 2px solid var(--dv-sticker-ink); border-radius: 14px;
  box-shadow: 4px 4px 0 0 var(--dv-sticker-ink);
  font-size: 15px; font-weight: 600;
}
.divine-sidebar-badges {
  display: flex; flex-direction: column; gap: 8px; padding: 0 20px 8px;
}
.divine-sidebar-badge-apple img { height: 40px; width: auto; }
.divine-sidebar-badge-play img { height: 58px; width: auto; margin-left: -10px; }
.divine-sidebar-nav {
  display: flex; flex-direction: column; gap: 2px; padding: 8px 12px 16px;
}
.divine-nav-link {
  display: flex; align-items: center; gap: 12px;
  padding: 10px 12px; border-radius: 8px;
  font-size: 15px; font-weight: 400; color: var(--dv-fg-muted);
}
.divine-nav-link svg { width: 18px; height: 18px; flex-shrink: 0; }
.divine-nav-link--active {
  background: var(--dv-brand); color: var(--dv-brand-ink); font-weight: 500;
  box-shadow: 3px 3px 0 0 #07241B;
}

/* Mobile top header (matches AppHeader: h-16 sticky) */
.divine-mobile-header {
  display: flex; align-items: center; justify-content: space-between;
  height: 64px; padding: 0 16px;
  background: var(--dv-bg); border-bottom: 1px solid var(--dv-border);
  position: sticky; top: 0; z-index: 50;
}
.divine-mobile-header img { height: 24px; width: auto; }
.divine-mobile-actions {
  display: flex; align-items: center; gap: 8px;
}
.divine-mobile-login {
  display: inline-flex; align-items: center; justify-content: center;
  height: 36px; padding: 0 14px;
  background: var(--dv-brand); color: var(--dv-brand-ink);
  border: 2px solid var(--dv-sticker-ink); border-radius: 14px;
  box-shadow: 3px 3px 0 0 var(--dv-sticker-ink);
  font-size: 14px; font-weight: 600;
}

/* Mobile bottom nav (matches BottomNav: h-16 fixed) */
.divine-bottom-nav {
  position: fixed; left: 0; right: 0; bottom: 0; z-index: 50;
  height: 64px; padding: 0 8px;
  display: flex; align-items: center; justify-content: space-around;
  background: var(--dv-bg);
  border-top: 1px solid var(--dv-brand-light-green);
}
.divine-bottom-nav-item {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 4px; flex: 1; height: 100%;
  font-size: 12px; color: var(--dv-fg-muted);
}
.divine-bottom-nav-item svg { width: 20px; height: 20px; }
.divine-bottom-nav-item--active { color: var(--dv-brand-text); font-weight: 600; }

.divine-content {
  display: flex; flex-direction: column; flex: 1; min-height: 100vh;
  padding-bottom: 64px;
}
.divine-main {
  flex: 1; width: 100%; max-width: 1400px; margin: 0 auto; padding: 24px 16px;
}
.divine-feed-column { max-width: 672px; margin: 0 auto; }

@media (min-width: 768px) {
  .divine-sidebar { display: flex; }
  .divine-mobile-header { display: none; }
  .divine-bottom-nav { display: none; }
  .divine-content { margin-left: 240px; padding-bottom: 0; }
}

/* Discovery page header (matches DiscoveryPage) */
.divine-page-header {
  display: flex; flex-direction: column; gap: 16px; margin-bottom: 24px;
}
.divine-page-title {
  font-family: 'Bricolage Grotesque', sans-serif;
  font-size: 24px; font-weight: 700; line-height: 1.33; color: var(--dv-fg);
}
.divine-page-subtitle { font-size: 16px; color: var(--dv-fg-muted); margin-top: 2px; }
.divine-page-filters {
  display: flex; flex-direction: column; gap: 8px;
}
.divine-filter-row {
  display: flex; flex-wrap: wrap; align-items: center; gap: 12px 16px;
}
.divine-filter-item {
  display: inline-flex; align-items: center; gap: 8px;
  font-size: 14px; color: var(--dv-fg);
}
.divine-switch {
  display: inline-flex; align-items: center; width: 44px; height: 24px; padding: 2px;
  border-radius: 9999px; background: var(--dv-border); flex-shrink: 0;
}
.divine-switch-thumb {
  width: 20px; height: 20px; border-radius: 9999px; background: var(--dv-bg);
}
.divine-filter-hint {
  font-size: 12px; color: var(--dv-fg-muted); line-height: 1.33;
}
@media (min-width: 640px) {
  .divine-page-header {
    flex-direction: row; align-items: flex-start; justify-content: space-between;
  }
  .divine-page-filters { width: 240px; flex-shrink: 0; }
  .divine-filter-row { flex-direction: column; align-items: flex-start; gap: 12px; }
}

/* Discovery tabs (matches Radix TabsList in DiscoveryPage) */
.divine-tabs {
  display: flex; gap: 4px; padding: 4px; margin-bottom: 24px;
  background: var(--dv-muted); border-radius: 10px;
}
.divine-tab {
  flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  padding: 6px 8px; border-radius: 8px; min-height: 36px;
  font-size: 14px; font-weight: 500; color: var(--dv-fg-muted); white-space: nowrap;
}
.divine-tab svg { width: 16px; height: 16px; flex-shrink: 0; }
.divine-tab-label { display: none; }
@media (min-width: 640px) {
  .divine-tab { gap: 8px; padding: 6px 16px; }
  .divine-tab-label { display: inline; }
}
.divine-tab--active {
  background: var(--dv-brand); color: var(--dv-brand-ink); font-weight: 600;
  box-shadow: 3px 3px 0 0 #07241B;
}

/* Classic Viners horizontal row (matches ClassicVinersRow.tsx) */
.divine-viners { margin-bottom: 24px; }
.divine-viners-header {
  display: flex; align-items: center; gap: 8px; margin-bottom: 12px;
}
.divine-viners-header svg { width: 16px; height: 16px; color: var(--dv-brand); }
.divine-viners-title { font-size: 14px; font-weight: 500; color: var(--dv-fg); }
.divine-viners-list {
  display: flex; gap: 12px; overflow-x: auto; padding: 2px 4px 8px;
  margin: 0 -4px; scrollbar-width: none;
}
.divine-viners-list::-webkit-scrollbar { display: none; }
.divine-viner-item {
  display: flex; flex-direction: column; align-items: center; gap: 6px;
  min-width: 72px; flex-shrink: 0;
}
.divine-viner-avatar {
  width: 56px; height: 56px; border-radius: 22px; overflow: hidden;
  border: 2px solid var(--dv-brand-light-green); background: var(--dv-muted);
}
.divine-viner-avatar img { width: 100%; height: 100%; object-fit: cover; }
.divine-viner-name {
  font-size: 12px; color: var(--dv-fg-muted); max-width: 70px;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-align: center;
}

/* Single-column vertical feed (matches VideoFeed) */
.divine-feed { display: flex; flex-direction: column; gap: 24px; }

/* Brand VideoCard (thick dark-green border, 22px radius, chunky offset shadow) */
.divine-card {
  display: block; overflow: hidden;
  background: var(--dv-surface);
  border: 2px solid #07241B;
  border-radius: 22px;
  box-shadow: 6px 6px 0 0 var(--dv-accent-green);
}
.divine-card--pink { box-shadow: 6px 6px 0 0 var(--dv-accent-pink); }
.divine-card--violet { box-shadow: 6px 6px 0 0 var(--dv-accent-violet); }

.divine-card-header {
  display: flex; align-items: center; gap: 12px; padding: 16px 16px 8px;
}
.divine-card-avatar {
  width: 40px; height: 40px; border-radius: 16px; object-fit: cover;
  background: var(--dv-muted); flex-shrink: 0;
}
.divine-card-author-meta { min-width: 0; flex: 1; }
.divine-card-author-name {
  display: block; font-size: 15px; font-weight: 600; color: var(--dv-fg);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.divine-card-time {
  display: block; font-size: 13px; color: var(--dv-fg-muted); margin-top: 1px;
}

.divine-card-media {
  position: relative; width: 100%; max-height: 70vh;
  border-radius: 8px; overflow: hidden; background: #000;
}
.divine-card-thumb {
  position: relative; width: 100%; height: 100%;
  background: #000; overflow: hidden;
}
.divine-card-thumb > a { display: block; width: 100%; height: 100%; }
.divine-card-thumb img,
.divine-ssr-video { width: 100%; height: 100%; object-fit: cover; display: block; background: #000; }
.divine-card-play {
  position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
  background: rgba(7, 36, 27, 0.18);
}
.divine-card-play svg { width: 52px; height: 52px; fill: #F9F7F6; }

/* Pre-hydration player overlay buttons (play fallback + unmute pill) */
.divine-ssr-play-btn {
  position: absolute; inset: 0; z-index: 25;
  display: flex; align-items: center; justify-content: center;
  width: 100%; height: 100%; border: 0; padding: 0;
  background: rgba(7, 36, 27, 0.28); color: #F9F7F6; cursor: pointer;
}
.divine-ssr-play-btn[hidden] { display: none; }
.divine-ssr-play-btn svg { width: 56px; height: 56px; fill: #F9F7F6; }
.divine-ssr-play-btn:focus-visible { outline: 3px solid var(--dv-brand); outline-offset: -3px; }
.divine-ssr-mute-btn {
  position: absolute; right: 12px; bottom: 12px; z-index: 30;
  display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  height: 44px; min-width: 44px; padding: 0 12px; border-radius: 6px;
  background: rgba(0, 0, 0, 0.75); color: #fff; font-size: 14px; font-weight: 500;
}
.divine-ssr-mute-btn svg { width: 16px; height: 16px; flex-shrink: 0; }

.divine-card-body { padding: 16px; display: flex; flex-direction: column; gap: 8px; }
.divine-card-title {
  font-size: 18px; font-weight: 600; line-height: 1.35;
  color: var(--dv-fg);
}
.divine-card-description {
  font-size: 14px; line-height: 1.45; color: var(--dv-fg);
  white-space: pre-wrap; word-break: break-word;
}
.divine-card-meta {
  display: flex; align-items: center; gap: 6px; padding: 8px 16px;
  font-size: 14px; color: var(--dv-fg-muted);
}
.divine-card-meta svg { width: 12px; height: 12px; flex-shrink: 0; }
.divine-card-actions {
  display: flex; flex-wrap: wrap; align-items: center; gap: 4px; padding: 0 16px 16px;
  color: var(--dv-fg-muted);
}
.divine-card-action {
  display: inline-flex; align-items: center; gap: 4px;
  height: 36px; padding: 0 8px; border-radius: 6px;
  border: 0; background: transparent; font: inherit;
  font-size: 12px; color: var(--dv-fg-muted); cursor: default;
}
.divine-card-action svg { width: 16px; height: 16px; flex-shrink: 0; }

/* Profile / search video grid (matches VideoGrid) */
.divine-grid {
  display: grid; gap: 16px; padding: 16px 0;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
}
@media (max-width: 640px) { .divine-grid { grid-template-columns: 1fr 1fr; gap: 10px; } }
.divine-grid .divine-card { border-radius: 16px; box-shadow: 4px 4px 0 0 var(--dv-accent-green); }
.divine-grid .divine-card-header { padding: 10px 12px; }
.divine-grid .divine-card-body { padding: 10px 12px; }
.divine-grid .divine-card-title { font-size: 14px; }
.divine-grid .divine-card-actions { display: none; }

/* Category pages */
.divine-category-links ul { display: flex; flex-wrap: wrap; gap: 8px 16px; padding: 16px 0; list-style: none; }

/* Single video page (matches VideoPage max-w-xl mx-auto) */
.divine-video-page { max-width: 576px; margin: 0 auto; }

/* Profile page */
.divine-profile { max-width: 960px; margin: 0 auto; }
.divine-profile-banner { width: 100%; height: 180px; object-fit: cover; background: var(--dv-brand); border-radius: 16px; border: 2px solid #07241B; }
.divine-profile-header { display: flex; gap: 16px; align-items: flex-end; margin-top: -40px; padding: 0 16px; position: relative; z-index: 1; }
.divine-profile-avatar { width: 80px; height: 80px; border-radius: 20px; border: 3px solid var(--dv-bg); object-fit: cover; background: var(--dv-muted); flex-shrink: 0; }
.divine-profile-info { padding-bottom: 8px; }
.divine-profile-name { font-family: 'Bricolage Grotesque', sans-serif; font-size: 22px; font-weight: 800; }
.divine-profile-nip05 { font-size: 13px; color: var(--dv-fg-muted); }
.divine-profile-bio { font-size: 14px; color: var(--dv-fg-muted); line-height: 1.5; padding: 14px 16px; max-width: 600px; }
.divine-profile-stats-bar { display: flex; gap: 24px; padding: 10px 16px; font-size: 14px; }
.divine-profile-stat-value { font-weight: 700; }
.divine-profile-stat-label { color: var(--dv-fg-muted); margin-left: 4px; }
.divine-follow-btn {
  padding: 8px 22px; border-radius: 14px; font-size: 14px; font-weight: 700;
  background: var(--dv-brand); color: var(--dv-brand-ink);
  border: 2px solid var(--dv-sticker-ink); box-shadow: 4px 4px 0 0 var(--dv-sticker-ink);
  cursor: pointer; margin-left: auto; align-self: center;
}

/* Footer */
.divine-footer { padding: 24px 16px; text-align: center; font-size: 13px; color: var(--dv-fg-muted); border-top: 1px solid var(--dv-border); margin-top: 32px; }
`;
