import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');
const script = html.split('<script>')[1].split('</script>')[0];

// Run the page's own handlers with local clipboard, selection and audit fixtures.
function page(clipboard) {
  let selected;
  const groups = {};
  const document = {
    createElement: () => element(''),
    querySelectorAll: selector => groups[selector],
    getElementById: id => id === 'connect-snippet' ? snippet : scopes,
  };
  function element(tag) {
    const attrs = Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k, v]));
    const classes = new Set(attrs.class?.split(' '));
    return {
      attrs, classes, dataset: {}, hidden: tag.includes(' hidden'), tabIndex: Number(attrs.tabindex ?? 0),
      classList: { toggle: (key, on) => on ? classes.add(key) : classes.delete(key) },
      setAttribute(key, value) { attrs[key] = value; },
      addEventListener(type, fn) { this[type] = fn; },
      focus() { document.activeElement = this; },
      after(status) { this.status = status; },
    };
  }
  for (const key of ['persona', 'panel', 'client', 'trust']) {
    groups[`[data-${key}]`] = [...html.matchAll(new RegExp(`<[^>]+ data-${key}="([^"]+)"[^>]*>`, 'g'))]
      .map(([tag, value]) => Object.assign(element(tag), { dataset: { [key]: value } }));
  }
  const copies = groups['[data-copy]'] = [];
  for (const [, content] of html.matchAll(/<pre><code[^>]*>([\s\S]*?)<\/code><\/pre>\s*<button [^>]*data-copy/g)) {
    const btn = element('');
    const code = { textContent: content.replace(/<\/?span[^>]*>/g, '') };
    code.closest = () => ({ querySelector: () => btn.status });
    btn.previousElementSibling = { querySelector: () => code };
    copies.push(btn);
  }
  const snippet = copies[0].previousElementSibling.querySelector('code');
  const scopes = {};
  const selection = { selectAllChildren(code) { selected = code; } };
  runInNewContext(script, {
    document, navigator: { clipboard }, window: { getSelection: () => selection },
    fetch: async () => ({ ok: false }), setTimeout() {}, clearTimeout() {},
  });
  return {
    document, copies, snippet, selected: () => selected,
    tabs: groups['[data-persona]'], panels: groups['[data-panel]'],
    clients: groups['[data-client]'], trusts: groups['[data-trust]'],
  };
}

for (const [reason, clipboard] of [
  ['unavailable', undefined],
  ['denied', { writeText: async () => { throw new Error('denied'); } }],
  ['throwing', { writeText() { throw new Error('blocked'); } }],
]) {
  test(`copy selects the exact snippet and announces manual copying when the clipboard is ${reason}`, async () => {
    const { copies, selected } = page(clipboard);
    assert.equal(copies.length, (html.match(/<button [^>]*data-copy/g) ?? []).length);
    for (const btn of copies) {
      btn.focus();
      await btn.click();
      assert.equal(selected(), btn.previousElementSibling.querySelector('code'));
      assert.equal(btn.status.attrs.role, 'status');
      assert.match(btn.status.textContent, /Ctrl\+C or Command\+C/);
    }
  });
}

test('copy preserves multiline commands, including comments, without selecting the page', async () => {
  const writes = [];
  const { copies, selected } = page({ writeText: async text => writes.push(text) });
  for (const btn of copies) {
    await btn.click();
    assert.equal(writes.at(-1), btn.previousElementSibling.querySelector('code').textContent);
    assert.match(btn.status.textContent, /Copied/);
  }
  assert.match(writes[2], /\n# Serves MCP/);
  assert.equal(selected(), undefined);
});

test('persona tabs wrap and synchronize focus, tab stops and labelled panels', () => {
  const { document, tabs, panels } = page();
  const check = index => {
    assert.equal(document.activeElement, tabs[index]);
    assert.deepEqual(tabs.filter(t => t.tabIndex === 0), [tabs[index]]);
    assert.deepEqual(tabs.filter(t => t.attrs['aria-selected'] === 'true'), [tabs[index]]);
    assert.deepEqual(panels.filter(p => !p.hidden && p.classes.has('active')), [panels[index]]);
    assert.equal(tabs[index].attrs['aria-controls'], panels[index].attrs.id);
    assert.equal(panels[index].attrs['aria-labelledby'], tabs[index].attrs.id);
  };
  tabs[0].focus();
  check(0);
  for (const [key, index] of [['ArrowRight', 1], ['End', 2], ['ArrowRight', 0], ['ArrowLeft', 2], ['Home', 0]]) {
    let prevented = false;
    document.activeElement.keydown({ key, preventDefault() { prevented = true; } });
    assert.ok(prevented);
    check(index);
  }
  tabs[2].click();
  check(2);
});

test('client and trust buttons expose the choices used in the generated command', () => {
  const { clients, trusts, snippet } = page();
  const pressed = group => group.filter(b => b.attrs['aria-pressed'] === 'true');
  assert.deepEqual(pressed(clients), [clients[0]]);
  assert.deepEqual(pressed(trusts), [trusts[0]]);
  assert.match(snippet.textContent, /claude mcp add/);
  assert.match(snippet.textContent, /--token-role sandbox/);
  clients[1].click();
  trusts[1].click();
  assert.deepEqual(pressed(clients), [clients[1]]);
  assert.deepEqual(pressed(trusts), [trusts[1]]);
  assert.match(snippet.textContent, /codex mcp add/);
  assert.match(snippet.textContent, /--token-role contributor --token-trust untrusted/);
});
