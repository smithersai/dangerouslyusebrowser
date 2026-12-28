// Run from the Dub checkout: node site/sync-paper.mjs /path/to/smithers [--write]
// Sources: https://github.com/smithersai/smithers/blob/main/packages/smithers/ui/design/README.md
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [, , repo, mode] = process.argv;
const design = join(repo, 'packages/smithers/ui/design');
const ci = join(repo, 'packages/ci/scripts/site');
const css = readFileSync(join(design, 'paper.css'), 'utf8');
const end = css.indexOf('.sm-paper {\n  background:');
if (end < 0) throw new Error('Review the Paper token boundary');
const tokens = css.slice(0, end).trimEnd().replaceAll('.sm-paper', ':root');
const type = readFileSync(join(design, 'type.css'), 'utf8')
  .replaceAll('../../../ci/scripts/site/fonts/', './fonts/');

function sync(path, expected) {
  const file = new URL(path, import.meta.url);
  if (mode === '--write') writeFileSync(file, expected);
  else if (!readFileSync(file).equals(expected)) throw new Error('Paper drift in ' + path);
}

sync('paper.css', Buffer.from(tokens + '\n' + type));
sync('mark.svg', readFileSync(join(design, 'logos/primary/mark-light.svg')));
sync('mark-dark.svg', readFileSync(join(design, 'logos/primary/mark-dark.svg')));
sync('favicon.svg', readFileSync(join(ci, 'symbol.svg')));
if (mode === '--write') mkdirSync(new URL('./fonts/', import.meta.url), { recursive: true });
for (const filename of ['Geist.woff2', 'GeistMono.woff2', 'OFL.txt']) {
  sync('fonts/' + filename, readFileSync(join(ci, 'fonts', filename)));
}
