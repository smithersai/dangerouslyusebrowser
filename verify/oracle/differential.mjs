#!/usr/bin/env node
/**
 * Lean <-> TypeScript differential oracle fuzzer.
 *
 * Generates seeded random inputs for every pure decision in `src/policy.ts`, evaluates them with
 * the compiled production module (`dist/policy.js`) and with the Lean model compiled to the
 * `dub_oracle` executable (`verify/lean/Oracle.lean`), and requires byte-identical answers.
 * Any disagreement means the proved model and the shipped code have drifted apart.
 *
 * Usage:
 *   node verify/oracle/differential.mjs [--iterations 20000] [--seed 0xD0B] [--oracle <path>]
 *
 * Exit status is non-zero on any mismatch, on an oracle `ERR`, or when the oracle binary is
 * missing (build it with `lake --dir verify/lean build`). There is no skip path.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { policy } from '../../dist/index.js';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(name);
  return at >= 0 && args[at + 1] !== undefined ? args[at + 1] : fallback;
};
const iterations = Number(option('--iterations', '20000'));
const seed = Number(option('--seed', '0xD0B')) >>> 0;
const oraclePath = option('--oracle', fileURLToPath(new URL('../lean/.lake/build/bin/dub_oracle', import.meta.url)));

if (!Number.isInteger(iterations) || iterations < 1) throw new Error('--iterations must be a positive integer');
if (!existsSync(oraclePath)) {
  console.error(`Lean oracle not found at ${oraclePath}. Run: lake --dir verify/lean build`);
  process.exit(2);
}

function mulberry32(start) {
  let a = start >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(seed);
const int = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = list => list[int(0, list.length - 1)];
const chance = p => rng() < p;
const bit = value => (value ? '1' : '0');

/** Dot-separated code points; `-` is the empty string. */
const codes = text => (text === '' ? '-' : [...text].map(ch => ch.codePointAt(0)).join('.'));
const list = (items, sep = ',') => (items.length === 0 ? '~' : items.map(codes).join(sep));

/** Random scalar values only: lone surrogates have no Lean `Char`. */
function randomText(maxLength, alphabet) {
  let out = '';
  const length = int(0, maxLength);
  for (let i = 0; i < length; i++) {
    if (alphabet && chance(0.85)) out += pick(alphabet);
    else {
      let point = chance(0.7) ? int(0, 0x7f) : int(0x80, 0x10ffff);
      if (point >= 0xd800 && point <= 0xdfff) point = 0x41;
      out += String.fromCodePoint(point);
    }
  }
  return out;
}
const asciiText = maxLength => {
  let out = '';
  const length = int(0, maxLength);
  for (let i = 0; i < length; i++) out += String.fromCharCode(int(0x21, 0x7e));
  return out;
};

const TRUST_STRINGS = ['trusted', 'untrusted', 'Trusted', 'TRUSTED', 'trusted ', ' trusted', '', 'admin', 'true', 'trustedx', 'trust'];
const trustString = () => (chance(0.8) ? pick(TRUST_STRINGS) : randomText(9, [...'trusted']));
const ROLE_NAMES = ['maintainer', 'contributor', 'sandbox', 'agent', 'viewer'];
const KINDS = ['net.request', 'net.response', 'dialog', 'ws.message', 'page.exposed'];
const STAGES = ['request', 'response', 'both', undefined];
const TOOL_NAMES = [
  ...policy.UNTRUSTED_FORBIDDEN_TOOLS,
  ...Object.keys(policy.UNTRUSTED_FORBIDDEN_ARGUMENTS),
  'tabs_list', 'status', 'Quit', 'quit ', 'plugin_loads', 'net_mock', 'code_evaluate', '',
];
const ARGUMENT_KEYS = ['file', 'out', 'code', 'tab', 'File', 'OUT', 'path', 'source', 'file ', ''];
const METHODS = ['tools/call', 'tools/list', 'Tools/Call', 'tools/call ', 'tools/', 'initialize', ''];
const PATHS = ['/mcp', '/mcp/', '//mcp', '/mcp//', '/', '', 'mcp', '/MCP', '/mcp/x', '/x/mcp', '/plugin/load', '/quit', '/m/c/p', '/mcp ', '/ mcp', '/%6dcp'];
const edge = (...anchors) => pick(anchors) + int(-2, 2);
const timeMs = () => (chance(0.5) ? int(-5, 20) : int(0, 2 ** 40));

const generators = {
  trust() {
    const s = trustString();
    return [`trust ${codes(s)}`, policy.effectiveTrust(s)];
  },
  mint() {
    const length = chance(0.5) ? edge(0, 1, 128, 129, 60) : int(0, 300);
    const n = Math.max(0, length);
    const roleIndex = chance(0.85) ? int(0, 4) : 9;
    const trustIndex = pick([0, 0, 1, 2, 9]);
    const ttlPick = () => (chance(0.08) ? 'nan' : chance(0.6) ? edge(1000, 900000, 86400000, 0) : int(-10, 90000000));
    const ttl = ttlPick();
    const sttl = ttlPick();
    const known = chance(0.85);
    const number = v => (v === 'nan' ? pick([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) : v);
    const got = policy.mintDecision(
      n,
      roleIndex === 9 ? pick(['root', '', 'Maintainer', 'sandbox ']) : ROLE_NAMES[roleIndex],
      [undefined, 'trusted', 'untrusted'][trustIndex] ?? (trustIndex === 9 ? pick(['admin', 'TRUSTED', '']) : undefined),
      number(ttl),
      number(sttl),
      known
    );
    return [`mint ${n} ${roleIndex} ${trustIndex} ${ttl} ${sttl} ${bit(known)}`, got];
  },
  scopes() {
    const trusted = chance(0.5);
    const requested = Array.from({ length: int(0, 12) }, () => int(0, 7));
    const got = policy.attenuateScopes(trusted ? 'trusted' : 'untrusted', requested.map(i => policy.ALL_SCOPES[i]));
    const rendered = got.map(scope => policy.ALL_SCOPES.indexOf(scope)).join('.');
    return [`scopes ${trusted ? 1 : 2} ${requested.length ? requested.join('.') : '-'}`, rendered === '' ? '-' : rendered];
  },
  redeem() {
    const [w, m, u] = [chance(0.8), chance(0.8), chance(0.3)];
    const exp = timeMs();
    const now = chance(0.6) ? exp + int(-2, 2) : timeMs();
    return [`redeem ${bit(w)} ${bit(m)} ${bit(u)} ${now} ${exp}`, policy.redeemDecision(w, m, u, now, exp)];
  },
  session() {
    const [m, r] = [chance(0.8), chance(0.3)];
    const exp = timeMs();
    const now = chance(0.6) ? exp + int(-2, 2) : timeMs();
    return [`session ${bit(m)} ${bit(r)} ${now} ${exp}`, bit(policy.sessionAccepts(m, r, now, exp))];
  },
  prune() {
    const exp = timeMs();
    const now = chance(0.7) ? exp + 60000 + int(-2, 2) : timeMs();
    return [`prune ${now} ${exp}`, bit(policy.ottPrunable(now, exp))];
  },
  boundary() {
    const allowed = Array.from({ length: int(0, 4) }, () => (chance(0.7) ? pick(['127.0.0.1:7777', 'localhost:7777', '[::1]:7777', 'dub.internal:443']) : asciiText(8)));
    const hostChoice = int(0, 4);
    const host =
      hostChoice === 0 ? undefined
      : hostChoice === 1 ? ''
      : hostChoice === 2 && allowed.length ? pick(allowed)
      : hostChoice === 3 && allowed.length ? pick(allowed).toUpperCase()
      : asciiText(10);
    const originPresent = chance(0.6);
    const originChoice = int(0, 2);
    const originHost = originChoice === 0 ? null : originChoice === 1 && allowed.length ? pick(allowed) : asciiText(10);
    const got = policy.boundaryDecision(new Set(allowed), host, originPresent, originHost);
    return [
      `boundary ${list(allowed)} ${host === undefined ? '_' : codes(host)} ${bit(originPresent)} ${originHost === null ? '_' : codes(originHost)}`,
      got,
    ];
  },
  authreq() {
    const [a, p] = [chance(0.5), chance(0.5)];
    return [`authreq ${bit(a)} ${bit(p)}`, policy.requestAuthDecision(a, p)];
  },
  privroute() {
    const [a, p, m] = [chance(0.8), chance(0.7), chance(0.6)];
    const s = trustString();
    return [`privroute ${bit(a)} ${bit(p)} ${codes(s)} ${bit(m)}`, policy.privilegedAuthRouteDecision(a, p, s, m)];
  },
  gate() {
    const present = chance(0.9);
    const trust = trustString();
    const path = chance(0.75) ? pick(PATHS) : randomText(10, [...'/mcp/']);
    const calls = Array.from({ length: int(0, 5) }, () => ({
      method: chance(0.8) ? pick(METHODS) : randomText(10, [...'tools/call']),
      name: chance(0.1) ? null : chance(0.85) ? pick(TOOL_NAMES) : randomText(12, [...'plugin_load']),
      argumentKeys: Array.from({ length: int(0, 3) }, () => (chance(0.9) ? pick(ARGUMENT_KEYS) : randomText(5))),
    }));
    const decision = policy.untrustedGateDecision(
      present,
      trust,
      path,
      calls.map(c => ({ method: c.method, name: c.name === null ? pick([undefined, 7, null, {}]) : c.name, argumentKeys: c.argumentKeys }))
    );
    const got = !decision.blocked ? 'pass' : decision.reason === 'route' ? 'route' : `tool ${decision.index} ${codes(decision.tool)}`;
    const wire = calls.length === 0
      ? '~'
      : calls.map(c => `${codes(c.method)}:${c.name === null ? '_' : codes(c.name)}:${list(c.argumentKeys)}`).join(';');
    return [`gate ${bit(present)} ${codes(trust)} ${codes(path)} ${wire}`, got];
  },
  envelope() {
    const [a, b] = [chance(0.5), chance(0.5)];
    return [`envelope ${bit(a)} ${bit(b)}`, bit(policy.envelopeShapeValid(a, b))];
  },
  method() {
    const s = chance(0.3)
      ? pick(['browser.info', 'tabs.list', 'a', 'a\n', '\na', 'A', '1a', 'a_b.c9', 'a"b', 'a\\b', 'events.subscribe', '.a', '_a', 'a b', 'é'])
      : randomText(8, [...'abz019_.']);
    return [`method ${codes(s)}`, bit(policy.nativeMethodNameValid(s))];
  },
  timeout() {
    const t = chance(0.7) ? edge(0, 1, 300000, 300001) : int(-10, 2 ** 33);
    return [`timeout ${t}`, bit(policy.timeoutValid(t))];
  },
  frame() {
    const n = chance(0.7) ? edge(0, 1, 16777216, 16777217) : int(-10, 2 ** 33);
    return [`frame ${n}`, bit(policy.frameLengthValid(n))];
  },
  fault() {
    const kind = int(0, 4);
    const failOpen = int(0, 2);
    return [`fault ${kind} ${failOpen}`, policy.faultFallback(KINDS[kind], [false, true, undefined][failOpen])];
  },
  stage() {
    const [ck, st, mk] = [int(0, 4), int(0, 3), int(0, 4)];
    return [`stage ${ck} ${st} ${mk}`, bit(policy.stageMatches(KINDS[ck], STAGES[st], KINDS[mk]))];
  },
};

const names = Object.keys(generators);
const queries = [];
const expected = [];
const kinds = [];
for (let i = 0; i < iterations; i++) {
  const name = names[i % names.length];
  const [query, answer] = generators[name]();
  queries.push(query);
  expected.push(String(answer));
  kinds.push(name);
}

const run = spawnSync(oraclePath, [], { input: `${queries.join('\n')}\n`, encoding: 'utf8', maxBuffer: 1 << 30 });
if (run.error) throw run.error;
if (run.status !== 0) {
  console.error(`Lean oracle exited with status ${run.status}: ${run.stderr}`);
  process.exit(2);
}
const answers = run.stdout.split('\n');
if (answers.at(-1) === '') answers.pop();

function compare(want, got) {
  const mismatches = [];
  if (got.length !== want.length) mismatches.push({ index: -1, detail: `oracle answered ${got.length} of ${want.length} queries` });
  for (let i = 0; i < want.length; i++) {
    if (got[i] !== want[i]) mismatches.push({ index: i, detail: `${kinds[i]}: query "${queries[i]}" typescript="${want[i]}" lean="${got[i]}"` });
  }
  return mismatches;
}

const mismatches = compare(expected, answers);

// Negative control: a comparison that cannot fail proves nothing. Corrupt one TypeScript answer
// and require the comparer to notice.
const corrupted = [...expected];
corrupted[Math.floor(iterations / 2)] += '!';
const controlCaught = compare(corrupted, answers).length === 1 + mismatches.length;

const perKind = Object.fromEntries(names.map(name => [name, 0]));
for (const kind of kinds) perKind[kind]++;
const errs = answers.filter(a => a === 'ERR').length;

console.log(`dub lean<->typescript differential oracle (seed=0x${seed.toString(16)})`);
console.log(`  decisions compared : ${iterations}`);
console.log(`  decision functions : ${names.length} (${names.join(', ')})`);
console.log(`  per function       : ${Object.values(perKind).join('/')}`);
console.log(`  oracle ERR answers : ${errs}`);
console.log(`  negative control   : ${controlCaught ? 'caught' : 'MISSED'}`);
console.log(`  mismatches         : ${mismatches.length}`);
for (const m of mismatches.slice(0, 20)) console.log(`    ${m.detail}`);
if (mismatches.length > 0 || errs > 0 || !controlCaught) process.exit(1);
