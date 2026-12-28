import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  Browser, NativeBridge, createCommands, listen,
  UNTRUSTED_FORBIDDEN_ARGUMENTS, UNTRUSTED_FORBIDDEN_TOOLS,
} from '../dist/index.js';

const root = resolve(import.meta.dirname, '..');
const read = path => readFileSync(resolve(root, path), 'utf8');
const skill = read('skills/dub/SKILL.md');

/** Tool names in the skill's "Tools" table, in table order. */
function documentedTools(markdown) {
  const start = markdown.indexOf('\n## Tools\n');
  const table = markdown.slice(start, markdown.indexOf('\n## ', start + 1));
  return table.split('\n').filter(line => line.startsWith('| ') && !line.startsWith('| Group') && !line.startsWith('| ---'))
    .flatMap(line => [...line.split('|')[2].matchAll(/`([a-z_]+)`/g)].map(m => m[1]));
}

/** Every tool a full-capability Dub build serves over MCP, read from a real MCP client. */
async function servedTools(t) {
  // The bridge socket is never dialed: tools/list does not touch the browser.
  const server = await listen(createCommands(new Browser(new NativeBridge('/nonexistent/dub.sock'))).fetch, { port: 0 });
  t.after(() => server.close());
  const client = new Client({ name: 'dub-skill-test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`)));
  t.after(() => client.close());
  return (await client.listTools()).tools.map(tool => tool.name);
}

test('skill frontmatter names the skill and says when to use it', () => {
  const frontmatter = skill.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? '';
  assert.match(frontmatter, /^name: dub$/m);
  assert.ok((frontmatter.match(/^description: (.+)$/m)?.[1].length ?? 0) > 80);
});

test('the skill lists exactly the MCP tools Dub serves, each once', async t => {
  const documented = documentedTools(skill);
  const served = await servedTools(t);
  assert.equal(new Set(documented).size, documented.length, 'a tool is listed twice');
  assert.deepEqual([...documented].sort(), [...served].sort());
  assert.match(skill, new RegExp(`the ${served.length} MCP tools`));
  const counts = [...read('README.md').matchAll(/\b(\d+) (?:MCP )?tools\b/g)].map(m => Number(m[1]));
  assert.deepEqual(counts, [served.length, served.length], 'README tool counts');
});

test('the skill states the untrusted limits the policy enforces', () => {
  const paragraph = skill.split('\n').find(line => line.includes('tokens are untrusted')) ?? '';
  // `quit` is forbidden by policy but is not an MCP tool, so the skill does not teach it.
  for (const tool of [...UNTRUSTED_FORBIDDEN_TOOLS].filter(name => name !== 'quit')) {
    assert.ok(paragraph.includes(`\`${tool}\``), `skill omits forbidden tool ${tool}`);
  }
  for (const tool of Object.keys(UNTRUSTED_FORBIDDEN_ARGUMENTS)) {
    assert.ok(paragraph.includes(`\`${tool}\``), `skill omits path-restricted tool ${tool}`);
  }
});

test('the site serves the skill unchanged at /SKILL.md and llms.txt links it', () => {
  assert.equal(read('site/SKILL.md'), skill);
  assert.match(read('site/llms.txt'), /^- \[Agent skill\]\(https:\/\/dangerouslyusebrowser\.smithers\.sh\/SKILL\.md\): /m);
});

test('the README documents skill-only and MCP-only setup', () => {
  const readme = read('README.md');
  for (const needle of [
    'npx skills add smithersai/dangerouslyusebrowser',
    'https://dangerouslyusebrowser.smithers.sh/SKILL.md',
    'claude mcp add --transport http dub http://127.0.0.1:7777/mcp',
    'codex mcp add dub --url http://127.0.0.1:7777/mcp',
    '"mcpServers"',
  ]) {
    assert.ok(readme.includes(needle), `README omits: ${needle}`);
  }
});
