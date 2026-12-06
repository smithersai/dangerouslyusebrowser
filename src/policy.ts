/**
 * Pure, dependency-free security decisions for Dub's auth, HTTP and native-bridge seams.
 *
 * Every function here is total, synchronous and free of I/O, clocks and randomness, so that:
 * - `verify/lean/DubVerify/*.lean` models each one and proves its invariants,
 * - `verify/oracle/differential.mjs` replays random vectors through this module and the
 *   compiled Lean oracle and requires identical answers,
 * - `verify/smt/run_smt_suite.py` pins the exact source text (`verify/smt/model_pins.json`),
 *   so editing a function here fails CI until the models are re-reviewed.
 *
 * `src/auth.ts`, `src/http.ts`, `src/native.ts` and `src/triggers.ts` call these functions on
 * their production paths. Keep decisions here; keep effects there.
 */

export type TrustLevel = 'trusted' | 'untrusted';
export type PrincipalRole = 'maintainer' | 'contributor' | 'sandbox' | 'agent' | 'viewer';
export type AuthScope =
  | 'mcp:read'
  | 'mcp:write'
  | 'mcp:admin'
  | 'auth:mint'
  | 'cache:read'
  | 'cache:write'
  | 'plugin:manage'
  | 'profile:attach';

export const ROLES: readonly PrincipalRole[] = ['maintainer', 'contributor', 'sandbox', 'agent', 'viewer'];
export const ALL_SCOPES: readonly AuthScope[] = [
  'mcp:read',
  'mcp:write',
  'mcp:admin',
  'auth:mint',
  'cache:read',
  'cache:write',
  'plugin:manage',
  'profile:attach',
];
export const PRIVILEGED_SCOPES: ReadonlySet<AuthScope> = new Set<AuthScope>([
  'mcp:admin',
  'auth:mint',
  'cache:write',
  'plugin:manage',
  'profile:attach',
]);

export const MIN_TTL_MS = 1_000;
export const MAX_OTT_TTL_MS = 15 * 60_000;
export const MAX_SESSION_TTL_MS = 24 * 60 * 60_000;
export const MAX_PRINCIPAL_LENGTH = 128;
export const MAX_AUDIT_ENTRIES = 128;
export const OTT_PRUNE_GRACE_MS = 60_000;

/** Largest framed native message, mirrored by `kMaxMessage` in `native/dub_limits.h`. */
export const MAX_FRAME_BYTES = 16 * 1024 * 1024;
export const MAX_TIMEOUT_MS = 300_000;

/**
 * MCP tools an untrusted principal may never invoke: host profile access, plugin filesystem
 * loading, process termination, host process configuration (`agent_configure` selects the CLI
 * that `agent_turn` spawns), host file reads (`net_rewrite` serves a server-side file) and
 * host download-directory selection.
 */
export const UNTRUSTED_FORBIDDEN_TOOLS: ReadonlySet<string> = new Set([
  'profile_attach',
  'plugin_load',
  'plugin_unload',
  'plugin_reload',
  'quit',
  'agent_configure',
  'net_rewrite',
  'downloads_config',
]);

/**
 * Per-tool arguments that name a path on the Dub host. An untrusted principal may call the
 * tool, but never with one of these arguments present.
 */
export const UNTRUSTED_FORBIDDEN_ARGUMENTS: Readonly<Record<string, readonly string[]>> = {
  code_eval: ['file'],
  exec: ['file'],
  scripts_add: ['file'],
  screenshot: ['out'],
  trace_export: ['out'],
};

export function isLoopback(host: string): boolean {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost';
}

/** A listener may start without authentication only on a loopback bind. */
export function listenerStartupAllowed(host: string, authRequired: boolean): boolean {
  return isLoopback(host) || authRequired;
}

/** Fail closed: only the exact string `trusted` is trusted; every other value is untrusted. */
export function effectiveTrust(trust: unknown): TrustLevel {
  return trust === 'trusted' ? 'trusted' : 'untrusted';
}

export function defaultTrustForRole(role: string): TrustLevel {
  return role === 'maintainer' || role === 'sandbox' ? 'trusted' : 'untrusted';
}

export type MintDecision =
  | 'ok'
  | 'bad_principal'
  | 'bad_role'
  | 'bad_trust'
  | 'role_trust_conflict'
  | 'bad_ttl'
  | 'bad_session_ttl'
  | 'bad_scope';

/**
 * Validates one-time-token mint options. `trust` is `undefined` when the caller omitted it.
 * `scopesKnown` is false when any requested scope is not a member of `ALL_SCOPES`.
 */
export function mintDecision(
  principalLength: number,
  role: string,
  trust: string | undefined,
  ttlMs: number,
  sessionTtlMs: number,
  scopesKnown: boolean
): MintDecision {
  if (principalLength < 1 || principalLength > MAX_PRINCIPAL_LENGTH) return 'bad_principal';
  if (!(ROLES as readonly string[]).includes(role)) return 'bad_role';
  if (trust !== undefined && trust !== 'trusted' && trust !== 'untrusted') return 'bad_trust';
  const resolved = trust ?? defaultTrustForRole(role);
  if (resolved === 'trusted' && (role === 'viewer' || role === 'contributor')) return 'role_trust_conflict';
  if (!Number.isFinite(ttlMs) || ttlMs < MIN_TTL_MS || ttlMs > MAX_OTT_TTL_MS) return 'bad_ttl';
  if (!Number.isFinite(sessionTtlMs) || sessionTtlMs < MIN_TTL_MS || sessionTtlMs > MAX_SESSION_TTL_MS) {
    return 'bad_session_ttl';
  }
  if (!scopesKnown) return 'bad_scope';
  return 'ok';
}

/**
 * Scopes a minted token actually carries. Untrusted principals lose every privileged scope;
 * duplicates collapse; an empty result falls back to the read-only `mcp:read`.
 */
export function attenuateScopes(trust: TrustLevel, requested: readonly AuthScope[]): AuthScope[] {
  const kept: AuthScope[] = [];
  for (const scope of requested) {
    if (trust !== 'trusted' && PRIVILEGED_SCOPES.has(scope)) continue;
    if (!kept.includes(scope)) kept.push(scope);
  }
  if (kept.length === 0) kept.push('mcp:read');
  return kept;
}

export type RedeemDecision = 'ok' | 'invalid' | 'replay' | 'expired';

/**
 * One-time-token redemption. `ok` and `expired` both consume the token (the caller sets
 * `used = true`), so no token ever yields more than one session.
 */
export function redeemDecision(
  wellFormed: boolean,
  matched: boolean,
  used: boolean,
  nowMs: number,
  expiresAtMs: number
): RedeemDecision {
  if (!wellFormed || !matched) return 'invalid';
  if (used) return 'replay';
  if (nowMs > expiresAtMs) return 'expired';
  return 'ok';
}

/** A session bearer authenticates only when it matched, is not revoked and has not expired. */
export function sessionAccepts(matched: boolean, revoked: boolean, nowMs: number, expiresAtMs: number): boolean {
  return matched && !revoked && nowMs <= expiresAtMs;
}

/** A one-time-token record may be pruned only after its expiry plus the replay-audit grace. */
export function ottPrunable(nowMs: number, expiresAtMs: number): boolean {
  return expiresAtMs + OTT_PRUNE_GRACE_MS < nowMs;
}

export type BoundaryDecision = 'ok' | 'host_denied' | 'origin_denied';

/**
 * Host/Origin confinement. `host` is the raw Host header. `originPresent` says whether an
 * Origin header was sent; `originHost` is its lower-cased host when it parsed as http(s),
 * else `null` (malformed, `null`, `file:`, `javascript:`, ...).
 */
export function boundaryDecision(
  allowedHosts: ReadonlySet<string>,
  host: string | undefined,
  originPresent: boolean,
  originHost: string | null
): BoundaryDecision {
  if (!host || !allowedHosts.has(host.toLowerCase())) return 'host_denied';
  if (originPresent && (originHost === null || !allowedHosts.has(originHost))) return 'origin_denied';
  return 'ok';
}

export type AccessDecision = 'ok' | 'unauthorized' | 'forbidden';

/** Proxied routes (`/mcp`, `/health`, command routes) need a principal whenever auth is on. */
export function requestAuthDecision(authRequired: boolean, principalPresent: boolean): AccessDecision {
  return authRequired && !principalPresent ? 'unauthorized' : 'ok';
}

/** `/auth/one-time-tokens` and `/auth/audit` need a trusted principal holding `auth:mint`. */
export function privilegedAuthRouteDecision(
  authRequired: boolean,
  principalPresent: boolean,
  trust: unknown,
  hasMintScope: boolean
): AccessDecision {
  if (!authRequired) return 'ok';
  if (!principalPresent) return 'unauthorized';
  return effectiveTrust(trust) === 'trusted' && hasMintScope ? 'ok' : 'forbidden';
}

/** Path segments with empty segments removed: `/mcp/`, `//mcp` and `/mcp` all yield `['mcp']`. */
export function pathSegments(pathname: string): string[] {
  return pathname.split('/').filter(segment => segment.length > 0);
}

export type GateCall = { method: unknown; name: unknown; argumentKeys: readonly string[] };

/** Returns the forbidden tool one JSON-RPC call names for an untrusted principal, else null. */
export function forbiddenToolCall(call: GateCall): string | null {
  if (call.method !== 'tools/call' || typeof call.name !== 'string') return null;
  if (UNTRUSTED_FORBIDDEN_TOOLS.has(call.name)) return call.name;
  const hostPathArguments = Object.hasOwn(UNTRUSTED_FORBIDDEN_ARGUMENTS, call.name)
    ? UNTRUSTED_FORBIDDEN_ARGUMENTS[call.name]!
    : [];
  for (const key of hostPathArguments) {
    if (call.argumentKeys.includes(key)) return call.name;
  }
  return null;
}

export type GateDecision =
  | { blocked: false }
  | { blocked: true; reason: 'route'; index: -1; tool: string }
  | { blocked: true; reason: 'tool'; index: number; tool: string };

/**
 * Untrusted-principal gate for every proxied request. Trusted principals and anonymous
 * loopback requests pass. For anyone else:
 * - only the MCP endpoint (`/mcp`, however its slashes are written) is reachable, so the REST
 *   command routes incur also serves (`/plugin/load`, `/quit`, ...) cannot bypass inspection;
 * - on the MCP endpoint every JSON-RPC message, single or batched, is checked with
 *   `forbiddenToolCall`, and the first forbidden call blocks the whole request.
 */
export function untrustedGateDecision(
  principalPresent: boolean,
  trust: unknown,
  pathname: string,
  calls: readonly GateCall[]
): GateDecision {
  if (!principalPresent || effectiveTrust(trust) === 'trusted') return { blocked: false };
  const segments = pathSegments(pathname);
  if (segments.length !== 1 || segments[0] !== 'mcp') {
    return { blocked: true, reason: 'route', index: -1, tool: segments.join('_') };
  }
  for (let index = 0; index < calls.length; index++) {
    const tool = forbiddenToolCall(calls[index]!);
    if (tool !== null) return { blocked: true, reason: 'tool', index, tool };
  }
  return { blocked: false };
}

/** A native reply envelope carries exactly one of `result` or `error`. */
export function envelopeShapeValid(hasResult: boolean, hasError: boolean): boolean {
  return hasResult !== hasError;
}

/** Native method names are lower-case dotted identifiers; nothing that needs JSON escaping. */
export function nativeMethodNameValid(method: string): boolean {
  return /^[a-z][a-z0-9_.]*$/.test(method);
}

/** Bridge timeouts are whole milliseconds in `[1, MAX_TIMEOUT_MS]`. */
export function timeoutValid(timeoutMs: number): boolean {
  return Number.isInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= MAX_TIMEOUT_MS;
}

/** A framed native message body is `1..MAX_FRAME_BYTES` bytes. */
export function frameLengthValid(length: number): boolean {
  return Number.isInteger(length) && length >= 1 && length <= MAX_FRAME_BYTES;
}

export type CallbackKind = 'net.request' | 'net.response' | 'dialog' | 'ws.message' | 'page.exposed';
export type FaultFallback = 'block' | 'continue' | 'dialog_deny' | 'exposed_error';

/**
 * Reply sent to Chromium when a callback handler throws or times out. Dialogs always deny,
 * exposed functions always surface an error, and a network callback blocks unless the rule
 * opted into fail-open (`failOpen !== false`).
 */
export function faultFallback(kind: CallbackKind, failOpen: boolean | undefined): FaultFallback {
  if (kind === 'dialog') return 'dialog_deny';
  if (kind === 'page.exposed') return 'exposed_error';
  if (kind === 'ws.message') return 'continue';
  return failOpen === false ? 'block' : 'continue';
}

/** A direct callback fires for its own kind, and a `stage: 'both'` rule fires for both network stages. */
export function stageMatches(callbackKind: string, stage: string | undefined, messageKind: string): boolean {
  return callbackKind === messageKind || (stage === 'both' && (messageKind === 'net.request' || messageKind === 'net.response'));
}
