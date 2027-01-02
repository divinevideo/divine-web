// ABOUTME: Pure static asset extraction and cache-key helpers shared across Fastly and Cloudflare runtimes.
// ABOUTME: Has no runtime-specific imports so it can be bundled cleanly by both Fastly Compute and Wrangler.

export function hasViteEntryScript(html) {
  return /\/assets\/index-[^"']+\.js/.test(html);
}

function extractHtmlAttribute(tag, attributeName) {
  const match = tag.match(new RegExp(`\\b${attributeName}=(["'])([^"']+)\\1`, 'i'));
  return match ? match[2] : null;
}

export function extractStaticAssetsFromHtml(html) {
  const source = String(html);
  const scriptTags = [...source.matchAll(/<script\b[^>]*>/gi)].map(match => match[0]);
  const scriptEntries = scriptTags
    .map(tag => ({
      src: extractHtmlAttribute(tag, 'src'),
      isModule: /\btype=(["'])module\1/i.test(tag),
    }))
    .filter(({ src }) => src && /\.js$/i.test(src));

  const mainJs = scriptEntries.find(({ src }) => /\/assets\/index-[^/"']+\.js$/.test(src))?.src || null;
  if (!mainJs) return null;

  const extraScripts = [...new Set(
    scriptEntries
      .filter(({ isModule, src }) => isModule && src !== mainJs)
      .map(({ src }) => src),
  )];

  const linkTags = [...source.matchAll(/<link\b[^>]*>/gi)].map(match => match[0]);
  const cssSources = linkTags
    .map(tag => extractHtmlAttribute(tag, 'href'))
    .filter(href => href && /\.css$/i.test(href));

  const modulePreloads = [...new Set(
    linkTags
      .filter(tag => /\brel=(["'])modulepreload\1/i.test(tag))
      .map(tag => extractHtmlAttribute(tag, 'href'))
      .filter(href => href && /\.js$/i.test(href) && href !== mainJs),
  )];

  return {
    mainJs,
    mainCss: cssSources[0] || '',
    modulePreloads,
    extraScripts,
  };
}

export function getStaticAssetCacheKey({ mainJs, mainCss = '', modulePreloads = [], extraScripts = [] }) {
  return JSON.stringify([mainJs, mainCss, modulePreloads, extraScripts]);
}
