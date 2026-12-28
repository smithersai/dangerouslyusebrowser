import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { pageMetadata } from '../scripts/site-brand.mjs';

const asset = path => readFileSync(new URL('../site/' + path, import.meta.url), 'utf8');

for (const name of ['index', 'audit', 'wiki', 'history']) {
  test(name + ' serves the Dub preview and brand link in static HTML', () => {
    const html = asset(name + '.html');
    const path = name === 'index' ? '/' : '/' + name;
    const [, title] = html.match(/<title>([^<]+)<\/title>/);
    const [, description] = html.match(/<meta name="description" content="([^"]+)">/);
    assert.ok(html.includes(pageMetadata(path, title, description)));
    assert.ok(html.includes('<span class="brand-name">Dub</span>'));
    assert.ok(html.includes('<a href="https://smithers.sh/brand">Brand assets</a>'));
    const card = 'https://smithers.sh/brand-assets/smithers-dub.png';
    assert.ok(html.includes(`<meta property="og:image" content="${card}">`));
    assert.ok(html.includes(`<meta name="twitter:image" content="${card}">`));
    assert.ok(html.includes('<meta property="og:image:width" content="1200">'));
    assert.ok(html.includes('<meta property="og:image:height" content="630">'));
    assert.equal(html.match(/property="og:image"/g)?.length, 1);
    // The browser's toolbar matches the page background in both color schemes.
    const [light, dark] = [...asset('paper.css').matchAll(/--sm-paper: (#[0-9a-f]{6})/g)].map(match => match[1]);
    const tint = mode => html.match(new RegExp(`<meta name="theme-color" media="\\(prefers-color-scheme: ${mode}\\)" content="([^"]+)"`))?.[1];
    assert.deepEqual([tint('light'), tint('dark')], [light, dark]);
  });
}

test('Dub packages both Agent symbols, the compact favicon and the licensed fonts', () => {
  const css = asset('styles.css');
  const paper = asset('paper.css');
  assert.match(asset('mark.svg'), /#6146ca/);
  assert.match(asset('mark-dark.svg'), /#bdaaff/);
  assert.match(asset('favicon.svg'), /max-width: 24px/);
  assert.match(css, /--symbol: url\('\.\/mark\.svg'\)/);
  assert.match(css, /\[data-theme="dark"\].*mark-dark\.svg/);
  assert.match(css, /\.cta-btn\.primary\s*{\s*background: var\(--sm-signal\)/);
  assert.match(paper, /--sm-signal: #ffdc3d/);
  assert.match(css, /:where\(code, pre, svg text\) {\s*font-variant-ligatures: none;/);
  assert.match(asset('fonts/OFL.txt'), /SIL OPEN FONT LICENSE/i);
  for (const name of ['Geist', 'GeistMono']) {
    const path = 'fonts/' + name + '.woff2';
    assert.ok(paper.includes('url("./' + path + '")'));
    assert.equal(asset(path).slice(0, 4), 'wOF2');
  }
});
