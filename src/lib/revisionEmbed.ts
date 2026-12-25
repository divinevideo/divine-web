// ABOUTME: Keep a published embed usable when only the browser can verify an edited video.
// ABOUTME: The frame must not contain unverified media, titles or thumbnail URLs.

export function revisionEmbed(id: string): Response {
  if (!/^[0-9a-f]{64}$/i.test(id)) throw new Error('Invalid video ID');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Watch on Divine</title>
<style>body{margin:0;display:grid;place-items:center;min-height:100vh;background:#072b21}
a{color:white;font:600 1rem system-ui;padding:1rem}</style></head>
<body><a href="https://divine.video/video/${id}" target="_blank" rel="noopener noreferrer">Watch on Divine</a></body></html>`;
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors *",
      'X-Robots-Tag': 'noindex',
    },
  });
}
