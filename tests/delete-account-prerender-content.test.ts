import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createElement, type ReactNode } from 'react';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { DeleteAccountPage } from '@/pages/DeleteAccountPage';

vi.mock('@/components/MarketingLayout', () => ({
  MarketingLayout: ({ children }: { children: ReactNode }) => children,
}));

const REPO_ROOT = resolve(__dirname, '..');

// The instructions a store reviewer or crawler must find in the raw HTML.
const DELETION_STEPS = [
  'Open Nostr settings, then tap Delete Account and Data.',
  'Go to Support and create a request.',
  'Say that you want to delete your Divine account.',
  'Divine can delete from Divine-controlled services',
  'Divine cannot delete data from servers, apps, archives, screenshots, downloads, caches, search indexes, or backups run by other people.',
];

const SUPPORT_REQUEST_URL = 'https://help.divine.video/hc/en-gb/requests/new?ticket_form_id=14332938774671';

const normalize = (text: string) => text.replace(/’/g, "'").replace(/\s+/g, ' ').trim();

/**
 * Runs the real prerender script against a fixture dist/ in a temp directory
 * and returns the generated /delete-account document. The script resolves its
 * content partials and SEO rows relative to its own location, so those are
 * copied in. A missing output file means /delete-account fell out of PAGES.
 */
function prerenderDeleteAccountPage(): string {
  const tmp = mkdtempSync(join(tmpdir(), 'delete-account-prerender-'));

  try {
    mkdirSync(join(tmp, 'scripts'), { recursive: true });
    mkdirSync(join(tmp, 'dist'), { recursive: true });
    copyFileSync(resolve(REPO_ROOT, 'scripts/prerender-legal.mjs'), join(tmp, 'scripts/prerender-legal.mjs'));
    cpSync(resolve(REPO_ROOT, 'scripts/lib'), join(tmp, 'scripts/lib'), { recursive: true });
    cpSync(resolve(REPO_ROOT, 'scripts/prerender-content'), join(tmp, 'scripts/prerender-content'), {
      recursive: true,
    });
    cpSync(resolve(REPO_ROOT, 'src/seo'), join(tmp, 'src/seo'), { recursive: true });
    mkdirSync(join(tmp, 'src/config'), { recursive: true });
    copyFileSync(resolve(REPO_ROOT, 'src/config/feed.ts'), join(tmp, 'src/config/feed.ts'));
    mkdirSync(join(tmp, 'src/lib/i18n'), { recursive: true });
    for (const file of ['index.ts', 'config.ts']) {
      copyFileSync(resolve(REPO_ROOT, 'src/lib/i18n', file), join(tmp, 'src/lib/i18n', file));
    }
    cpSync(resolve(REPO_ROOT, 'src/lib/i18n/locales/en'), join(tmp, 'src/lib/i18n/locales/en'), {
      recursive: true,
    });
    symlinkSync(resolve(REPO_ROOT, 'node_modules'), join(tmp, 'node_modules'), 'dir');
    writeFileSync(join(tmp, 'package.json'), '{"type":"module"}');
    writeFileSync(
      join(tmp, 'vite.config.mjs'),
      `export default { resolve: { alias: { '@': ${JSON.stringify(join(tmp, 'src'))} } } };`,
    );
    writeFileSync(
      join(tmp, 'dist', 'index.html'),
      '<!DOCTYPE html><html><head></head><body><div id="root"></div>' +
        '<script type="module" crossorigin src="/assets/index-TEST.js"></script>' +
        '</body></html>',
    );

    execFileSync(process.execPath, [join(tmp, 'scripts', 'prerender-legal.mjs')], { stdio: 'pipe' });

    return readFileSync(join(tmp, 'dist', 'delete-account', 'index.html'), 'utf8');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Visible text of each heading, paragraph and list item, numbering stripped. */
function textBlocks(root: ParentNode): string[] {
  return [...root.querySelectorAll('h1, h2, h3, p, li')]
    .map((element) => normalize(element.textContent ?? '').replace(/^\d+\.\s*/, ''))
    .filter(Boolean);
}

function renderPageRoot(): HTMLElement {
  return render(createElement(MemoryRouter, null, createElement(DeleteAccountPage))).container;
}

function readPartialRoot(): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = readFileSync(resolve(REPO_ROOT, 'scripts/prerender-content/delete-account-content.html'), 'utf8');
  return root;
}

describe('prerendered delete-account page', () => {
  let html: string;

  beforeAll(() => {
    html = prerenderDeleteAccountPage();
  });

  it('ships the deletion steps as static text with no JavaScript', () => {
    expect(html).toContain('<title>Delete Your Divine Account</title>');
    // Body only: the deletion copy must not be satisfied by the head's description.
    const body = new DOMParser().parseFromString(html, 'text/html').body;
    const bodyText = normalize(body.textContent ?? '');
    for (const step of DELETION_STEPS) {
      expect(bodyText, `prerendered /delete-account must contain: ${step}`).toContain(step);
    }
    const supportLink = [...body.querySelectorAll('a')].find((a) => a.getAttribute('href') === SUPPORT_REQUEST_URL);
    expect(normalize(supportLink?.textContent ?? '')).toBe('Open a Support request');
  });

  it('links to the same places as the React page', () => {
    const links = (root: ParentNode) =>
      [...root.querySelectorAll('a')].map((a) => `${a.getAttribute('href')} ${normalize(a.textContent ?? '')}`).sort();
    const pageLinks = links(renderPageRoot());
    expect(pageLinks).toContain(`${SUPPORT_REQUEST_URL} Open a Support request`);
    expect(links(readPartialRoot())).toEqual(pageLinks);
  });

  it('keeps every link readable before React loads', () => {
    // The prerender shell colors links #27C58B unless they carry text-foreground,
    // and that green fails AA contrast against the light page background.
    for (const link of readPartialRoot().querySelectorAll('a')) {
      expect(link.classList.contains('text-foreground'), `${link.getAttribute('href')} needs text-foreground`).toBe(true);
    }
  });

  it('keeps every block of the React page in the prerendered copy', () => {
    const prerendered = normalize(readPartialRoot().textContent ?? '');
    for (const block of textBlocks(renderPageRoot())) {
      expect(prerendered, `prerendered copy is missing: ${block}`).toContain(block);
    }
  });

  it('keeps nothing in the prerendered copy that the React page no longer says', () => {
    const page = normalize(renderPageRoot().textContent ?? '');
    for (const block of textBlocks(readPartialRoot())) {
      expect(page, `DeleteAccountPage no longer says: ${block}`).toContain(block);
    }
  });

  it('keeps the section anchors the React page links to', () => {
    const pageIds = [...renderPageRoot().querySelectorAll('[id]')].map((element) => element.id).sort();
    const partialIds = [...readPartialRoot().querySelectorAll('section[id]')].map((element) => element.id).sort();
    expect(pageIds.length).toBeGreaterThan(0);
    expect(partialIds).toEqual(pageIds);
  });
});
