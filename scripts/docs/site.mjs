import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const siteRoot = fileURLToPath(new URL('../../site/', import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

// The current Wrangler exclusions are literal file and directory names.
// Fail closed if new rules need glob or negation support.
export function readSite(root = siteRoot) {
  const rules = readFileSync(join(root, '.assetsignore'), 'utf8').split(/\r?\n/).filter(Boolean);
  if (rules.some(rule => !/^[A-Za-z0-9_.-]+$/.test(rule))) {
    throw new Error('Unsupported site/.assetsignore pattern. Update the docs snapshot reader.');
  }
  const files = new Map();
  function visit(dir) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (rules.includes(entry.name)) continue;
      const path = dir + entry.name;
      if (entry.isDirectory()) visit(path + '/');
      else if (entry.isFile()) files.set(path, readFileSync(join(root, path)));
      else throw new Error('Expected a regular docs asset at ' + path);
    }
  }
  visit('');
  return files;
}

export function digest(files) {
  if (!files.size) throw new Error('Empty docs site');
  const entries = [...files.keys()].sort().map(path => [path, hash(files.get(path))]);
  return hash(JSON.stringify(entries));
}

if (import.meta.main) console.log(digest(readSite()));
