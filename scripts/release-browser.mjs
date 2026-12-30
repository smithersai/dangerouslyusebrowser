// The package must install its browser from the same public tag that dub install uses.
import { bundleNameFor, DEFAULT_RELEASE_TAG, DEFAULT_REPO, parseSha256Sums } from '../src/download.ts';
import { readFileSync } from 'node:fs';

export async function browserChecksums(tag, request = fetch) {
  if (tag !== DEFAULT_RELEASE_TAG) throw new Error(`Update DEFAULT_RELEASE_TAG to ${tag} before publishing`);
  const release = await request(`https://api.github.com/repos/${DEFAULT_REPO}/releases/tags/${tag}`);
  if (release.status === 404) return;
  if (!release.ok) throw new Error(`Release lookup failed (HTTP ${release.status})`);
  const { assets, draft } = await release.json();
  const linux = `${bundleNameFor('linux', 'x64')}.tar.gz`;
  if (draft || !assets.some(a => a.name === linux) || !assets.some(a => a.name === 'SHA256SUMS.txt')) return;

  const manifest = await request(`https://github.com/${DEFAULT_REPO}/releases/download/${tag}/SHA256SUMS.txt`);
  if (!manifest.ok) throw new Error(`Checksum lookup failed (HTTP ${manifest.status})`);
  const text = await manifest.text();
  const sums = parseSha256Sums(text);
  for (const asset of assets.filter(a => /^dub-chromium-.*\.tar\.gz$/.test(a.name))) {
    const sha = sums.get(asset.name);
    if (!sha || asset.digest !== `sha256:${sha}`) throw new Error(`Missing or incorrect checksum for ${asset.name}`);
  }
  return text;
}

if (import.meta.main) {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
  const tag = `v${version}`;
  const sums = await browserChecksums(tag);
  if (!sums) {
    const message = `Holding ${tag} until the public Linux x64 browser and SHA256SUMS.txt are available`;
    if (process.argv[2] !== '--plan') throw new Error(message);
    console.error(message);
  }
  if (process.argv[2] === '--plan') console.log(Boolean(sums));
  // npm's package checksum is generated separately from the rehearsed archive.
  else process.stdout.write(sums);
}
