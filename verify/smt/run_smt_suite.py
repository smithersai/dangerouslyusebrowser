#!/usr/bin/env python3
"""
Dub standalone SMT-LIB2 verification suite.

Generates one self-contained `.smt2` file per theorem into `verify/smt/proofs/`, solves each
with Z3, and audits the numeric constants the models rely on against the production sources.

Every theorem file asserts its hypotheses and the NEGATION of its claim, so the expected answer
is `unsat`: no counterexample exists. Every theorem with hypotheses also gets a file in
`proofs/vacuity/` that asserts only the hypotheses; its expected answer is `sat`, which proves
the hypotheses are not contradictory (contradictory hypotheses would make any claim `unsat`).

Replay any proof by hand:
    z3 verify/smt/proofs/ott_redeem_single_use.smt2

Model drift guard: the source text of every modeled function, struct and constant is hashed and
compared with `verify/smt/model_pins.json`. A changed span fails the suite until a human
re-reviews the SMT model and runs `--update-pins`. A missing pin file also fails; only
`--update-pins` creates it.

Modes:
    run_smt_suite.py                 pins + constants audit + generated-file drift + solve
    run_smt_suite.py --check         pins + constants audit + generated-file drift, no solver
    run_smt_suite.py --update-pins   rewrite model_pins.json and proofs/ after review
    run_smt_suite.py --self-test     prove the guards fail closed (mutated pin, false theorem)
    run_smt_suite.py --list          list theorems

The suite fails closed: a missing solver, a timeout, `unknown`, a stale pin, an unpinned source,
a stray or edited `.smt2` file, or a constant mismatch all exit non-zero.

Dependencies: Python 3 standard library and `z3` on PATH.
"""

from __future__ import annotations

import argparse
import dataclasses
import hashlib
import json
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
PROOFS = HERE / "proofs"
VACUITY = PROOFS / "vacuity"
PINS_FILE = HERE / "model_pins.json"

POLICY = "src/policy.ts"
AUTH = "src/auth.ts"
HTTP = "src/http.ts"
NATIVE_TS = "src/native.ts"
TRIGGERS = "src/triggers.ts"
LIMITS = "native/dub_limits.h"
DUB_CC = "native/dub.cc"
ADDON = "native/addon.cc"
LEAN_DISPATCH = "verify/lean/DubVerify/Dispatch.lean"

# ---------------------------------------------------------------------------
# Source extraction (read-only)
# ---------------------------------------------------------------------------

_source_cache: Dict[str, str] = {}


def read_source(rel: str) -> str:
    if rel not in _source_cache:
        _source_cache[rel] = (REPO / rel).read_text()
    return _source_cache[rel]


def _body_span(text: str, start: int, after_name: int, where: str) -> str:
    """Text from `start` through the brace closing the body that follows `after_name`.

    The body opens at the first `{` that ends its line, which skips braces inside parameter
    and return types such as `options: { staticToken?: string } = {}`.
    """
    m = re.compile(r"\{[ \t]*$", re.M).search(text, after_name)
    if not m:
        raise LookupError(f"{where}: no body found (model is stale)")
    depth = 0
    i = m.start()
    while i < len(text):
        c = text[i]
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return text[start : i + 1]
        i += 1
    raise LookupError(f"{where}: unbalanced braces (model is stale)")


def extract(ref: str) -> str:
    """Return the source span for a pin key `path::name`.

    `name` is a function or method (`mintDecision`), a struct (`struct StreamHandle`), or a
    constant (`const MAX_FRAME_BYTES`).
    """
    path, name = ref.split("::", 1)
    text = read_source(path)
    if name.startswith("const "):
        ident = re.escape(name[len("const ") :])
        m = re.search(r"^[ \t]*(?:export const|const|constexpr [\w:<> ]+?)\s+" + ident + r"\b[^;]*;", text, re.M)
        if not m:
            raise LookupError(f"{ref}: constant not found (model is stale)")
        return m.group(0)
    if name.startswith("struct "):
        m = re.search(r"^[ \t]*" + re.escape(name) + r"\b", text, re.M)
        if not m:
            raise LookupError(f"{ref}: struct not found (model is stale)")
        return _body_span(text, m.start(), m.end(), ref)
    ident = re.escape(name)
    if path.endswith(".ts"):
        pattern = r"^[ \t]*(?:export )?(?:(?:private|public|async|get|function) )*" + ident + r"(?:<[^>\n]*>)?\("
    else:
        pattern = r"^[ \t]*[\w:<>\*&, ]*?\b" + ident + r"\("
    for m in re.finditer(pattern, text, re.M):
        line = text[m.start() : text.index("\n", m.start())]
        if line.rstrip().endswith(";"):
            continue  # a call or declaration, not a definition
        return _body_span(text, m.start(), m.end(), ref)
    raise LookupError(f"{ref}: definition not found (model is stale)")


def span_hash(ref: str) -> str:
    body = extract(ref)
    normalized = "\n".join(line.rstrip() for line in body.strip().splitlines())
    return hashlib.sha256(normalized.encode()).hexdigest()[:16]


# ---------------------------------------------------------------------------
# Theorems
# ---------------------------------------------------------------------------


@dataclasses.dataclass(frozen=True)
class Theorem:
    name: str
    doc: str
    sources: Tuple[str, ...]
    logic: str
    decls: str
    hyps: Tuple[str, ...]
    claim: str

    def render(self, vacuity: bool) -> str:
        out = [f"; {self.name}{' (hypothesis consistency check)' if vacuity else ''}"]
        for line in self.doc.strip().splitlines():
            out.append(f"; {line.strip()}".rstrip())
        out.append(";")
        out.append("; Models (pinned in verify/smt/model_pins.json):")
        for s in self.sources:
            out.append(f";   {s}")
        out.append(";")
        out.append(f"; Expected: {'sat (the hypotheses are satisfiable)' if vacuity else 'unsat (no counterexample exists)'}")
        out.append(f"(set-logic {self.logic})")
        if self.decls.strip():
            out.append(self.decls.strip())
        for h in self.hyps:
            out.append(f"(assert {h})")
        if not vacuity:
            out.append(f"(assert (not {self.claim}))")
        out.append("(check-sat)")
        return "\n".join(out) + "\n"


THEOREMS: List[Theorem] = []


def theorem(name: str, doc: str, sources: Sequence[str], logic: str, decls: str, hyps: Sequence[str], claim: str) -> None:
    THEOREMS.append(Theorem(name, doc, tuple(sources), logic, decls, tuple(hyps), claim))


def src(path: str, *names: str) -> List[str]:
    return [f"{path}::{n}" for n in names]


MAX_FRAME = 16 * 1024 * 1024
MAX_TIMEOUT = 300000
MIN_TTL = 1000
MAX_OTT_TTL = 900000
MAX_SESSION_TTL = 86400000
PRUNE_GRACE = 60000
MAX_AUDIT = 128
QUEUE_DEPTH = 16
MAX_DATE_MS = 8640000000000000  # largest ECMAScript time value
PRIV_MASK = 0b11101100  # bits of ALL_SCOPES that are in PRIVILEGED_SCOPES


def bv(value: int, width: int) -> str:
    return "#x" + format(value & ((1 << width) - 1), "0" + str(width // 4) + "x")


# --- native bridge bounds ---------------------------------------------------

theorem(
    "frame_buffer_size_no_wrap_u32",
    """A frame length accepted by FrameLengthValid gives a FrameBufferSize (length + 1) that does
    not wrap even where size_t is 32 bits, and never exceeds 16 MiB + 1.""",
    src(LIMITS, "FrameLengthValid", "FrameBufferSize", "const kMaxMessage"),
    "QF_BV",
    "(declare-const len (_ BitVec 32))",
    [f"(bvuge len {bv(1, 32)})", f"(bvule len {bv(MAX_FRAME, 32)})"],
    f"(and (bvugt (bvadd len {bv(1, 32)}) len) (bvule (bvadd len {bv(1, 32)}) {bv(MAX_FRAME + 1, 32)}))",
)

theorem(
    "frame_length_prefix_roundtrip",
    """ConnectAndExchange narrows a validated request_size (size_t, 64 bits) to the 32-bit wire
    length prefix. For every valid length the narrowing is lossless.""",
    src(DUB_CC, "ConnectAndExchange") + src(LIMITS, "FrameLengthValid"),
    "QF_BV",
    "(declare-const len (_ BitVec 64))",
    [f"(bvuge len {bv(1, 64)})", f"(bvule len {bv(MAX_FRAME, 64)})"],
    "(= ((_ zero_extend 32) ((_ extract 31 0) len)) len)",
)

theorem(
    "wire_length_allocation_bounded",
    """dub_stream_read and ConnectAndExchange read an attacker-controlled 32-bit length from the
    socket. Whatever its value, a buffer is allocated only when FrameLengthValid holds, and then
    its size is between 2 bytes and 16 MiB + 1.""",
    src(DUB_CC, "dub_stream_read", "ConnectAndExchange") + src(LIMITS, "FrameLengthValid", "FrameBufferSize"),
    "QF_BV",
    """(declare-const wire (_ BitVec 32))
(define-fun len () (_ BitVec 64) ((_ zero_extend 32) wire))
(define-fun valid () Bool (and (bvuge len #x0000000000000001) (bvule len #x0000000001000000)))
(define-fun alloc () (_ BitVec 64) (bvadd len #x0000000000000001))""",
    [],
    f"(=> valid (and (bvuge alloc {bv(2, 64)}) (bvule alloc {bv(MAX_FRAME + 1, 64)})))",
)

theorem(
    "read_string_buffer_no_wrap",
    """ReadString rejects JavaScript strings longer than kMaxMessage before resizing its buffer
    to FrameBufferSize(size), so the resize cannot wrap a 32-bit size_t.""",
    src(ADDON, "ReadString") + src(LIMITS, "FrameBufferSize", "const kMaxMessage"),
    "QF_BV",
    "(declare-const size (_ BitVec 32))",
    [f"(bvule size {bv(MAX_FRAME, 32)})"],
    f"(and (bvugt (bvadd size {bv(1, 32)}) size) (bvule (bvadd size {bv(1, 32)}) {bv(MAX_FRAME + 1, 32)}))",
)

theorem(
    "timeout_number_cast_exact",
    """TimeoutNumberValid accepts a JavaScript number only when it is a whole number of
    milliseconds in [1, 300000]. For every accepted value the cast to unsigned is exact, in
    range for TimeoutValid, and fits 32 bits.""",
    src(LIMITS, "TimeoutNumberValid", "TimeoutValid", "const kMaxTimeoutMs") + src(ADDON, "Request", "Subscribe"),
    "ALL",
    "(declare-const t Real)",
    ["(>= t 1.0)", f"(<= t {MAX_TIMEOUT}.0)", "(is_int t)"],
    f"(and (= (to_real (to_int t)) t) (>= (to_int t) 1) (<= (to_int t) {MAX_TIMEOUT}) (< (to_int t) 4294967296))",
)

theorem(
    "poll_timeout_fits_int",
    """Wait passes the remaining milliseconds to poll(2), which takes an int. PollTimeoutMs clamps
    a positive 64-bit remainder to kMaxTimeoutMs, so the narrowed value is positive, at most
    300000, and equal to the remainder whenever the remainder was in range.""",
    src(LIMITS, "PollTimeoutMs", "const kMaxTimeoutMs") + src(DUB_CC, "Wait"),
    "QF_BV",
    f"""(declare-const left (_ BitVec 64))
(define-fun clamped () (_ BitVec 32) (ite (bvsgt left {bv(MAX_TIMEOUT, 64)}) {bv(MAX_TIMEOUT, 32)} ((_ extract 31 0) left)))""",
    [f"(bvsgt left {bv(0, 64)})"],
    f"""(and (bvsgt clamped {bv(0, 32)}) (bvsle clamped {bv(MAX_TIMEOUT, 32)})
     (=> (bvsle left {bv(MAX_TIMEOUT, 64)}) (= ((_ sign_extend 32) clamped) left)))""",
)

theorem(
    "transfer_remaining_no_underflow",
    """Transfer and StreamReadExact subtract the byte count recv/send returned (1..size) from the
    bytes still wanted via RemainingAfter. The subtraction never underflows, strictly shrinks the
    remainder (so the loops terminate), and conserves the total.""",
    src(LIMITS, "RemainingAfter") + src(DUB_CC, "Transfer", "StreamReadExact"),
    "QF_BV",
    """(declare-const size (_ BitVec 64))
(declare-const n (_ BitVec 64))""",
    [f"(bvuge n {bv(1, 64)})", "(bvule n size)"],
    "(and (bvult (bvsub size n) size) (= (bvadd (bvsub size n) n) size))",
)

theorem(
    "stream_queue_memory_bound",
    """The reader thread blocks once kStreamQueueDepth frames are queued for the JS thread, and
    each frame is at most kMaxMessage bytes, so queued stream payload never exceeds 256 MiB.""",
    src(LIMITS, "const kStreamQueueDepth", "const kMaxMessage") + src(ADDON, "ReadStream", "Subscribe"),
    "ALL",
    """(declare-const queued Int)
(declare-const frame Int)""",
    ["(>= queued 0)", f"(<= queued {QUEUE_DEPTH})", "(>= frame 1)", f"(<= frame {MAX_FRAME})"],
    f"(<= (* queued frame) {QUEUE_DEPTH * MAX_FRAME})",
)

theorem(
    "tsfn_release_exactly_once",
    """StreamHandle::ReleaseTsfn guards napi_release_threadsafe_function with an atomic exchange
    on tsfn_released. Three owners may attempt it in any order (reader end, close(), last JS
    reference). Starting from a clear flag exactly one attempt releases; starting from a set
    flag (Node already finalized the function) none does.""",
    src(ADDON, "struct StreamHandle", "ReadStream", "FinalizeTsfn", "FinalizeJsRef", "CloseStream"),
    "ALL",
    """(declare-const flag0 Bool)
(define-fun rel1 () Bool (not flag0))
(define-fun flag1 () Bool true)
(define-fun rel2 () Bool (not flag1))
(define-fun flag2 () Bool true)
(define-fun rel3 () Bool (not flag2))
(define-fun releases () Int (+ (ite rel1 1 0) (ite rel2 1 0) (ite rel3 1 0)))""",
    [],
    "(= releases (ite flag0 0 1))",
)

theorem(
    "method_name_charset_json_safe",
    """nativeMethodNameValid admits only [a-z0-9_.] after a leading [a-z]. No admitted code point
    is a double quote, a backslash, a control character or non-ASCII, so a method name can be
    embedded in the JSON request without escaping.""",
    src(POLICY, "nativeMethodNameValid") + src(NATIVE_TS, "call"),
    "ALL",
    """(declare-const c Int)
(define-fun tail () Bool (or (and (<= 97 c) (<= c 122)) (and (<= 48 c) (<= c 57)) (= c 95) (= c 46)))""",
    ["tail"],
    "(and (distinct c 34) (distinct c 92) (>= c 32) (< c 127))",
)

theorem(
    "envelope_exactly_one",
    """envelopeShapeValid accepts a native reply exactly when it carries one of result and error:
    never both, never neither.""",
    src(POLICY, "envelopeShapeValid"),
    "ALL",
    """(declare-const has_result Bool)
(declare-const has_error Bool)
(define-fun valid () Bool (distinct has_result has_error))""",
    [],
    "(= valid (or (and has_result (not has_error)) (and (not has_result) has_error)))",
)

# --- one-time tokens and sessions --------------------------------------------

REDEEM_DEFS = """(define-fun decision ((wf Bool) (matched Bool) (used Bool) (now Int) (exp Int)) Int
  (ite (or (not wf) (not matched)) 1 (ite used 2 (ite (> now exp) 3 0))))
; 0 = ok, 1 = invalid, 2 = replay, 3 = expired"""

theorem(
    "ott_redeem_ok_requires_all_guards",
    """redeemDecision answers ok exactly when the token is well formed, matched a stored digest,
    is unused, and has not expired.""",
    src(POLICY, "redeemDecision") + src(AUTH, "redeemOneTimeToken"),
    "ALL",
    REDEEM_DEFS
    + """
(declare-const wf Bool)
(declare-const matched Bool)
(declare-const used Bool)
(declare-const now Int)
(declare-const exp Int)""",
    [],
    "(= (= (decision wf matched used now exp) 0) (and wf matched (not used) (<= now exp)))",
)

theorem(
    "ott_redeem_single_use",
    """redeemOneTimeToken sets used = true whenever redeemDecision answers ok or expired. For any
    stored token and any two attempts at any times, the second attempt after an ok or expired
    answer is a replay, so no token ever yields two sessions.""",
    src(POLICY, "redeemDecision") + src(AUTH, "redeemOneTimeToken"),
    "ALL",
    REDEEM_DEFS
    + """
(declare-const used0 Bool)
(declare-const exp Int)
(declare-const now1 Int)
(declare-const now2 Int)
(define-fun d1 () Int (decision true true used0 now1 exp))
(define-fun used1 () Bool (or used0 (= d1 0) (= d1 3)))
(define-fun d2 () Int (decision true true used1 now2 exp))""",
    [],
    "(and (not (and (= d1 0) (= d2 0))) (=> (or (= d1 0) (= d1 3)) (= d2 2)))",
)

theorem(
    "ott_prune_never_removes_redeemable",
    """pruneExpired deletes a one-time-token record only when ottPrunable holds. Such a record is
    at least a minute past expiry, so redeemDecision could never again answer ok for it: pruning
    cannot turn a rejected token back into a redeemable one.""",
    src(POLICY, "ottPrunable", "redeemDecision", "const OTT_PRUNE_GRACE_MS") + src(AUTH, "pruneExpired"),
    "ALL",
    REDEEM_DEFS
    + f"""
(declare-const used Bool)
(declare-const now Int)
(declare-const exp Int)
(define-fun prunable () Bool (< (+ exp {PRUNE_GRACE}) now))""",
    ["prunable"],
    f"(and (distinct (decision true true used now exp) 0) (> (- now exp) {PRUNE_GRACE}))",
)

theorem(
    "session_prune_matches_accept",
    """pruneExpired drops a session exactly when sessionAccepts would refuse it, and that is
    exactly the condition `revoked || expiresAtMs < now`. No live session is pruned and no dead
    session is kept.""",
    src(POLICY, "sessionAccepts") + src(AUTH, "pruneExpired", "verifyAuthorization"),
    "ALL",
    """(declare-const revoked Bool)
(declare-const now Int)
(declare-const exp Int)
(define-fun accepts () Bool (and true (not revoked) (<= now exp)))""",
    [],
    "(= (not accepts) (or revoked (< exp now)))",
)

theorem(
    "session_lifetime_bounded",
    """With ttlMs and sessionTtlMs accepted by mintDecision, a token minted at t0, redeemed with
    answer ok at t1, and whose session sessionAccepts at t2 satisfies
    t2 - t0 <= 15 min + 24 h. No bearer derived from a one-time token outlives that window.""",
    src(POLICY, "mintDecision", "redeemDecision", "sessionAccepts", "const MAX_OTT_TTL_MS", "const MAX_SESSION_TTL_MS", "const MIN_TTL_MS")
    + src(AUTH, "mintOneTimeToken", "redeemOneTimeToken"),
    "ALL",
    """(declare-const t0 Int)
(declare-const t1 Int)
(declare-const t2 Int)
(declare-const ttl Int)
(declare-const sttl Int)""",
    [
        f"(>= ttl {MIN_TTL})",
        f"(<= ttl {MAX_OTT_TTL})",
        f"(>= sttl {MIN_TTL})",
        f"(<= sttl {MAX_SESSION_TTL})",
        "(<= t1 (+ t0 ttl))",
        "(<= t2 (+ t1 sttl))",
    ],
    f"(<= (- t2 t0) {MAX_OTT_TTL + MAX_SESSION_TTL})",
)

theorem(
    "expiry_arithmetic_exact_in_double",
    """Expiry times are computed as Date.now() + ttl in IEEE doubles. For any time value a Date
    can hold and any accepted ttl, the sum stays below 2^53, so the addition is exact and the
    comparisons in redeemDecision and sessionAccepts are comparisons of true integers.""",
    src(POLICY, "const MAX_OTT_TTL_MS", "const MAX_SESSION_TTL_MS") + src(AUTH, "mintOneTimeToken", "redeemOneTimeToken"),
    "ALL",
    """(declare-const now Int)
(declare-const ttl Int)""",
    ["(>= now 0)", f"(<= now {MAX_DATE_MS})", "(>= ttl 0)", f"(<= ttl {MAX_SESSION_TTL})"],
    "(< (+ now ttl) 9007199254740992)",
)

theorem(
    "audit_ring_bounded",
    """TokenAuthority.record pushes one event and, if the ring now exceeds MAX_AUDIT_ENTRIES,
    splices the excess from the front. Starting within the bound, the ring ends within the bound
    and keeps the event just pushed.""",
    src(AUTH, "record") + src(POLICY, "const MAX_AUDIT_ENTRIES"),
    "ALL",
    f"""(declare-const len0 Int)
(define-fun len1 () Int (+ len0 1))
(define-fun removed () Int (ite (> len1 {MAX_AUDIT}) (- len1 {MAX_AUDIT}) 0))
(define-fun len2 () Int (- len1 removed))""",
    ["(>= len0 0)", f"(<= len0 {MAX_AUDIT})"],
    f"(and (<= len2 {MAX_AUDIT}) (>= len2 1) (< removed len1))",
)

# --- scopes, roles, trust -----------------------------------------------------

theorem(
    "scope_attenuation_bitmask",
    """attenuateScopes over the 8 scopes as a bit set (bit i = ALL_SCOPES[i]). A non-trusted
    token never carries a PRIVILEGED_SCOPES bit; the result is never empty; it contains only
    requested scopes or the mcp:read fallback; and a trusted token keeps every requested scope.""",
    src(POLICY, "attenuateScopes", "const PRIVILEGED_SCOPES", "const ALL_SCOPES"),
    "QF_BV",
    f"""(declare-const req (_ BitVec 8))
(declare-const trusted Bool)
(define-fun priv () (_ BitVec 8) {bv(PRIV_MASK, 8)})
(define-fun kept () (_ BitVec 8) (ite trusted req (bvand req (bvnot priv))))
(define-fun eff () (_ BitVec 8) (ite (= kept #x00) #x01 kept))""",
    [],
    """(and (=> (not trusted) (= (bvand eff priv) #x00))
     (distinct eff #x00)
     (= (bvand eff (bvnot (bvor req #x01))) #x00)
     (=> trusted (= (bvand req (bvnot eff)) #x00)))""",
)

theorem(
    "mint_role_trust_matrix",
    """mintDecision resolves trust from the explicit option or defaultTrustForRole and rejects a
    trusted viewer or contributor. Whenever the role/trust check passes, a viewer or contributor
    is untrusted, and only maintainer and sandbox are trusted by default.""",
    src(POLICY, "mintDecision", "defaultTrustForRole"),
    "ALL",
    """; role: 0 maintainer, 1 contributor, 2 sandbox, 3 agent, 4 viewer
; arg: 0 omitted, 1 trusted, 2 untrusted
(declare-const role Int)
(declare-const arg Int)
(define-fun default_trusted () Bool (or (= role 0) (= role 2)))
(define-fun resolved_trusted () Bool (ite (= arg 0) default_trusted (= arg 1)))
(define-fun conflict () Bool (and resolved_trusted (or (= role 4) (= role 1))))""",
    ["(>= role 0)", "(<= role 4)", "(>= arg 0)", "(<= arg 2)", "(not conflict)"],
    """(and (=> (or (= role 1) (= role 4)) (not resolved_trusted))
     (=> (and (= arg 0) resolved_trusted) (or (= role 0) (= role 2))))""",
)

theorem(
    "privileged_route_requires_trusted_mint",
    """privilegedAuthRouteDecision guards /auth/one-time-tokens and /auth/audit. With auth
    required it answers ok only for a present principal whose trust is exactly trusted and who
    holds auth:mint; a missing principal is unauthorized, anyone else is forbidden.""",
    src(POLICY, "privilegedAuthRouteDecision", "effectiveTrust") + src(HTTP, "handleMintRoute", "handleAuthRoutes"),
    "ALL",
    """(declare-const auth_required Bool)
(declare-const present Bool)
(declare-const trusted Bool)
(declare-const has_mint Bool)
; 0 = ok, 1 = unauthorized, 2 = forbidden
(define-fun decision () Int
  (ite (not auth_required) 0 (ite (not present) 1 (ite (and trusted has_mint) 0 2))))""",
    [],
    """(and (=> (and auth_required (= decision 0)) (and present trusted has_mint))
     (=> (= decision 2) present)
     (=> (= decision 1) (not present)))""",
)

# --- HTTP boundary and gate ---------------------------------------------------

theorem(
    "boundary_decision_table",
    """boundaryDecision answers ok exactly when the Host header is present and allowed and any
    Origin header parsed to an allowed http(s) host. A bad Host is reported before a bad Origin.""",
    src(POLICY, "boundaryDecision") + src(HTTP, "parseOriginHost", "buildAllowedHosts", "listen"),
    "ALL",
    """(declare-const host_present Bool)
(declare-const host_allowed Bool)
(declare-const origin_present Bool)
(declare-const origin_parsed Bool)
(declare-const origin_allowed Bool)
; 0 = ok, 1 = host_denied, 2 = origin_denied
(define-fun decision () Int
  (ite (or (not host_present) (not host_allowed)) 1
    (ite (and origin_present (or (not origin_parsed) (not origin_allowed))) 2 0)))""",
    [],
    """(and (= (= decision 0) (and host_present host_allowed (=> origin_present (and origin_parsed origin_allowed))))
     (=> (not (and host_present host_allowed)) (= decision 1)))""",
)

theorem(
    "listener_startup_fail_closed",
    """listenerStartupAllowed lets a listener start without authentication only on a loopback
    bind. Any allowed non-loopback listener has authentication required.""",
    src(POLICY, "listenerStartupAllowed", "isLoopback") + src(HTTP, "listen"),
    "ALL",
    """(declare-const loopback Bool)
(declare-const auth_required Bool)
(define-fun allowed () Bool (or loopback auth_required))""",
    ["allowed", "(not loopback)"],
    "auth_required",
)

theorem(
    "request_auth_decision",
    """requestAuthDecision refuses a proxied request exactly when authentication is required and
    no principal authenticated.""",
    src(POLICY, "requestAuthDecision") + src(HTTP, "listen"),
    "ALL",
    """(declare-const auth_required Bool)
(declare-const present Bool)
(define-fun unauthorized () Bool (and auth_required (not present)))""",
    [],
    "(and (=> auth_required (= (not unauthorized) present)) (=> (not auth_required) (not unauthorized)))",
)

theorem(
    "untrusted_gate_batch",
    """untrustedGateDecision over a JSON-RPC batch of four messages. The request passes exactly
    when there is no principal, or the principal is trusted, or the path is the MCP endpoint and
    no message is a forbidden call. When it is blocked for a tool, the reported index is the
    first forbidden message.""",
    src(POLICY, "untrustedGateDecision", "forbiddenToolCall", "pathSegments", "effectiveTrust", "const UNTRUSTED_FORBIDDEN_TOOLS", "const UNTRUSTED_FORBIDDEN_ARGUMENTS")
    + src(HTTP, "gateCalls", "checkUntrustedGate", "proxyMcpRequest"),
    "ALL",
    """(declare-const present Bool)
(declare-const trusted Bool)
(declare-const is_mcp Bool)
(declare-const f0 Bool)
(declare-const f1 Bool)
(declare-const f2 Bool)
(declare-const f3 Bool)
(define-fun first () Int (ite f0 0 (ite f1 1 (ite f2 2 (ite f3 3 (- 1))))))
; 0 = pass, 1 = route blocked, 2 = tool blocked
(define-fun decision () Int
  (ite (or (not present) trusted) 0 (ite (not is_mcp) 1 (ite (>= first 0) 2 0))))""",
    [],
    """(and (= (= decision 0) (or (not present) trusted (and is_mcp (not f0) (not f1) (not f2) (not f3))))
     (=> (and present (not trusted) (not is_mcp)) (= decision 1))
     (=> (= decision 2) (and (>= first 0) (<= first 3)))
     (=> (and (= decision 2) (= first 2)) (and (not f0) (not f1) f2)))""",
)

theorem(
    "read_body_limit",
    """readBody adds each chunk length to a running total and throws as soon as the total
    exceeds maxBytes, before buffering the chunk. If it did not throw, the bytes buffered so far
    never exceed the limit.""",
    src(HTTP, "readBody"),
    "ALL",
    """(declare-const buffered0 Int)
(declare-const chunk Int)
(declare-const max_bytes Int)
(define-fun length1 () Int (+ buffered0 chunk))
(define-fun threw () Bool (> length1 max_bytes))
(define-fun buffered1 () Int (ite threw buffered0 length1))""",
    ["(>= buffered0 0)", "(<= buffered0 max_bytes)", "(>= chunk 0)", "(>= max_bytes 0)"],
    "(and (<= buffered1 max_bytes) (=> (not threw) (= buffered1 (+ buffered0 chunk))))",
)

# --- callback faults ----------------------------------------------------------

FAULT_DEFS = """; kind: 0 net.request, 1 net.response, 2 dialog, 3 ws.message, 4 page.exposed
; fail_open: 0 false, 1 true, 2 undefined
; fallback: 0 block, 1 continue, 2 dialog_deny, 3 exposed_error
(define-fun fallback ((kind Int) (fail_open Int)) Int
  (ite (= kind 2) 2 (ite (= kind 4) 3 (ite (= kind 3) 1 (ite (= fail_open 0) 0 1)))))
(define-fun permissive ((f Int)) Int (ite (= f 1) 1 0))"""

theorem(
    "fault_fallback_fail_closed",
    """faultFallback decides the reply when a callback handler throws or times out. A dialog
    fault always denies (Chromium defaults a missing accept to true, so the reply must say
    accept:false), an exposed-function fault always errors, failOpen:false always blocks a
    network callback, and tightening failOpen to false never makes any fallback more permissive.""",
    src(POLICY, "faultFallback") + src(TRIGGERS, "faultReply", "dispatchDirectCallback", "handleCallbackMessage"),
    "ALL",
    FAULT_DEFS
    + """
(declare-const kind Int)
(declare-const fail_open Int)""",
    ["(>= kind 0)", "(<= kind 4)", "(>= fail_open 0)", "(<= fail_open 2)"],
    """(and (=> (= kind 2) (= (fallback kind fail_open) 2))
     (=> (= kind 4) (= (fallback kind fail_open) 3))
     (=> (<= kind 1) (= (fallback kind 0) 0))
     (<= (permissive (fallback kind 0)) (permissive (fallback kind fail_open)))
     (=> (= (fallback kind fail_open) 1) (or (= kind 3) (and (<= kind 1) (distinct fail_open 0)))))""",
)

theorem(
    "stage_both_routing",
    """stageMatches routes a callback to a rule of the same kind, and a stage:'both' rule to both
    network stages. A 'both' rule matches net.request and net.response whatever its own kind,
    and never captures a non-network callback of another kind.""",
    src(POLICY, "stageMatches") + src(TRIGGERS, "dispatchDirectCallback"),
    "ALL",
    """; kind: 0 net.request, 1 net.response, 2 dialog, 3 ws.message, 4 page.exposed
(declare-const rule_kind Int)
(declare-const msg_kind Int)
(declare-const both Bool)
(define-fun matches () Bool (or (= rule_kind msg_kind) (and both (<= msg_kind 1))))""",
    ["(>= rule_kind 0)", "(<= rule_kind 4)", "(>= msg_kind 0)", "(<= msg_kind 4)"],
    """(and (=> (and both (<= msg_kind 1)) matches)
     (=> (and (> msg_kind 1) (distinct rule_kind msg_kind)) (not matches))
     (=> (and (not both) (distinct rule_kind msg_kind)) (not matches)))""",
)

# ---------------------------------------------------------------------------
# Constants audit: the numbers hard-coded in the models must equal the sources
# ---------------------------------------------------------------------------


def _const_value(ref: str) -> int:
    text = extract(ref)
    expr = text.split("=", 1)[1].rstrip(";").strip()
    expr = expr.replace("_", "")
    if not re.fullmatch(r"[0-9*+\- ()]+", expr):
        raise LookupError(f"{ref}: `{expr}` is not a constant integer expression")
    return int(eval(expr, {"__builtins__": {}}, {}))  # digits and + - * ( ) only


def _string_list(ref: str) -> List[str]:
    return re.findall(r"'([^']*)'", extract(ref).split("=", 1)[1])


def audit_constants() -> List[str]:
    problems: List[str] = []

    def expect(ref: str, want: int) -> None:
        try:
            got = _const_value(ref)
        except LookupError as e:
            problems.append(str(e))
            return
        if got != want:
            problems.append(f"{ref} = {got}, but the SMT models assume {want}")

    expect(f"{POLICY}::const MAX_FRAME_BYTES", MAX_FRAME)
    expect(f"{LIMITS}::const kMaxMessage", MAX_FRAME)
    expect(f"{POLICY}::const MAX_TIMEOUT_MS", MAX_TIMEOUT)
    expect(f"{LIMITS}::const kMaxTimeoutMs", MAX_TIMEOUT)
    expect(f"{LIMITS}::const kStreamQueueDepth", QUEUE_DEPTH)
    expect(f"{POLICY}::const MIN_TTL_MS", MIN_TTL)
    expect(f"{POLICY}::const MAX_OTT_TTL_MS", MAX_OTT_TTL)
    expect(f"{POLICY}::const MAX_SESSION_TTL_MS", MAX_SESSION_TTL)
    expect(f"{POLICY}::const OTT_PRUNE_GRACE_MS", PRUNE_GRACE)
    expect(f"{POLICY}::const MAX_AUDIT_ENTRIES", MAX_AUDIT)

    try:
        scopes = _string_list(f"{POLICY}::const ALL_SCOPES")
        privileged = set(_string_list(f"{POLICY}::const PRIVILEGED_SCOPES"))
        mask = sum(1 << i for i, s in enumerate(scopes) if s in privileged)
        if len(scopes) != 8 or scopes[0] != "mcp:read":
            problems.append(f"{POLICY}::ALL_SCOPES is {scopes}; the bitmask model assumes 8 scopes with mcp:read first")
        if mask != PRIV_MASK:
            problems.append(f"{POLICY}: privileged scope mask is {mask:#010b}, but the SMT model assumes {PRIV_MASK:#010b}")
        if not privileged <= set(scopes):
            problems.append(f"{POLICY}: PRIVILEGED_SCOPES is not a subset of ALL_SCOPES")
    except LookupError as e:
        problems.append(str(e))

    # The Lean gate model must forbid exactly the tools and arguments the TypeScript gate does.
    try:
        ts_tools = _string_list(f"{POLICY}::const UNTRUSTED_FORBIDDEN_TOOLS")
        lean = read_source(LEAN_DISPATCH)
        m = re.search(r"def untrustedForbiddenTools : List String :=\s*\[(.*?)\]", lean, re.S)
        lean_tools = re.findall(r'"([^"]*)"', m.group(1)) if m else []
        if ts_tools != lean_tools:
            problems.append(f"forbidden tools differ: {POLICY} has {ts_tools}, {LEAN_DISPATCH} has {lean_tools}")
        ts_args_text = extract(f"{POLICY}::const UNTRUSTED_FORBIDDEN_ARGUMENTS")
        ts_args = {k: re.findall(r"'([^']*)'", v) for k, v in re.findall(r"(\w+): \[([^\]]*)\]", ts_args_text)}
        lean_args = {k: re.findall(r'"([^"]*)"', v) for k, v in re.findall(r'tool = "(\w+)" then \[([^\]]*)\]', lean)}
        if ts_args != lean_args:
            problems.append(f"forbidden arguments differ: {POLICY} has {ts_args}, {LEAN_DISPATCH} has {lean_args}")
    except LookupError as e:
        problems.append(str(e))
    return problems


# ---------------------------------------------------------------------------
# Pins and generated files
# ---------------------------------------------------------------------------


def all_sources() -> List[str]:
    return sorted({s for t in THEOREMS for s in t.sources})


def current_pins() -> Tuple[Dict[str, str], List[str]]:
    pins: Dict[str, str] = {}
    problems: List[str] = []
    for ref in all_sources():
        try:
            pins[ref] = span_hash(ref)
        except (LookupError, FileNotFoundError, ValueError) as e:
            problems.append(str(e))
    return pins, problems


def check_pins() -> List[str]:
    pins, problems = current_pins()
    if not PINS_FILE.exists():
        return problems + [f"{PINS_FILE.relative_to(REPO)} is missing; review the models and run --update-pins"]
    try:
        recorded = json.loads(PINS_FILE.read_text())
    except json.JSONDecodeError as e:
        return problems + [f"{PINS_FILE.relative_to(REPO)} is not valid JSON: {e}"]
    for ref, digest in pins.items():
        if ref not in recorded:
            problems.append(f"unpinned source {ref}: review the model and run --update-pins")
        elif recorded[ref] != digest:
            problems.append(f"source drift in {ref}: pinned {recorded[ref]}, now {digest}; re-review the SMT model, then --update-pins")
    for ref in recorded:
        if ref not in pins and not any(ref in p for p in problems):
            problems.append(f"stale pin {ref}: no theorem models it any more")
    return problems


def expected_files() -> Dict[Path, str]:
    files: Dict[Path, str] = {}
    for t in THEOREMS:
        files[PROOFS / f"{t.name}.smt2"] = t.render(vacuity=False)
        if t.hyps:
            files[VACUITY / f"{t.name}.smt2"] = t.render(vacuity=True)
    return files


def check_generated() -> List[str]:
    problems: List[str] = []
    files = expected_files()
    for path, text in files.items():
        if not path.exists():
            problems.append(f"{path.relative_to(REPO)} is missing; run --update-pins to regenerate")
        elif path.read_text() != text:
            problems.append(f"{path.relative_to(REPO)} differs from the generator; never edit proofs by hand")
    on_disk = set(PROOFS.glob("*.smt2")) | set(VACUITY.glob("*.smt2")) if PROOFS.exists() else set()
    for path in sorted(on_disk - set(files)):
        problems.append(f"{path.relative_to(REPO)} is not produced by the generator (stray proof file)")
    return problems


def write_generated() -> None:
    VACUITY.mkdir(parents=True, exist_ok=True)
    files = expected_files()
    for path in list(PROOFS.glob("*.smt2")) + list(VACUITY.glob("*.smt2")):
        if path not in files:
            path.unlink()
    for path, text in files.items():
        path.write_text(text)


# ---------------------------------------------------------------------------
# Solving
# ---------------------------------------------------------------------------


def solve_text(text: str, timeout: int) -> str:
    proc = subprocess.run(
        ["z3", "-smt2", f"-T:{timeout}", "-in"], input=text, capture_output=True, text=True, timeout=timeout + 30
    )
    lines = [l.strip() for l in proc.stdout.splitlines() if l.strip()]
    return lines[0] if lines else f"error: {proc.stderr.strip() or 'no output'}"


def counterexample(text: str, timeout: int) -> str:
    proc = subprocess.run(
        ["z3", "-smt2", f"-T:{timeout}", "-in"], input=text + "(get-model)\n", capture_output=True, text=True, timeout=timeout + 30
    )
    return proc.stdout.strip()


def solve_all(only: str, timeout: int) -> Tuple[int, int, List[str]]:
    failures: List[str] = []
    proved = 0
    vacuity_ok = 0
    for t in THEOREMS:
        if only and not re.search(only, t.name):
            continue
        started = time.time()
        result = solve_text(t.render(vacuity=False), timeout)
        if result == "unsat":
            proved += 1
            status = "proved"
        else:
            status = f"FAILED ({result})"
            detail = counterexample(t.render(vacuity=False), timeout) if result == "sat" else ""
            failures.append(f"{t.name}: expected unsat, got {result}\n{detail}")
        vac = ""
        if t.hyps:
            vresult = solve_text(t.render(vacuity=True), timeout)
            if vresult == "sat":
                vacuity_ok += 1
                vac = ", hypotheses satisfiable"
            else:
                vac = f", VACUITY FAILED ({vresult})"
                failures.append(f"{t.name}: hypotheses expected sat, got {vresult}")
        print(f"  {t.name:<44} {status}{vac} [{time.time() - started:.2f}s]")
    return proved, vacuity_ok, failures


# ---------------------------------------------------------------------------
# Self-test: the guards must fail closed
# ---------------------------------------------------------------------------


def self_test(timeout: int) -> List[str]:
    problems: List[str] = []

    # 1. A one-character edit to a pinned source must be reported as drift.
    baseline = check_pins()
    if baseline:
        problems.append(f"self-test needs clean pins first: {baseline[0]}")
        return problems
    original = read_source(POLICY)
    mutated = original.replace("if (nowMs > expiresAtMs) return 'expired';", "if (nowMs >= expiresAtMs) return 'expired';")
    if mutated == original:
        problems.append("self-test could not find the redeemDecision line to mutate")
    else:
        _source_cache[POLICY] = mutated
        drift = check_pins()
        _source_cache[POLICY] = original
        if not any("redeemDecision" in p and "drift" in p for p in drift):
            problems.append("mutating redeemDecision did not produce a drift failure")

    # 2. A changed constant must be reported by the constants audit.
    _source_cache[LIMITS] = read_source(LIMITS).replace("kMaxMessage = 16 * 1024 * 1024", "kMaxMessage = 32 * 1024 * 1024")
    audit = audit_constants()
    del _source_cache[LIMITS]
    if not any("kMaxMessage" in p for p in audit):
        problems.append("changing kMaxMessage did not fail the constants audit")

    # 3. A removed function must be reported, not skipped.
    _source_cache[POLICY] = original.replace("export function ottPrunable(", "export function ottPrunableRenamed(")
    missing = check_pins()
    _source_cache[POLICY] = original
    if not any("ottPrunable" in p for p in missing):
        problems.append("renaming ottPrunable did not produce a failure")

    # 4. The solver must be able to refute a false claim, and dropping a needed hypothesis
    #    must turn a proved theorem into a counterexample.
    if shutil.which("z3") is None:
        problems.append("z3 is not on PATH")
        return problems
    false_theorem = Theorem("self_test_false", "x + 1 > x is false for 8-bit vectors.", (), "QF_BV",
                            "(declare-const x (_ BitVec 8))", (), "(bvugt (bvadd x #x01) x)")
    if solve_text(false_theorem.render(vacuity=False), timeout) != "sat":
        problems.append("the solver did not refute a false theorem")
    target = next(t for t in THEOREMS if t.name == "frame_buffer_size_no_wrap_u32")
    weakened = dataclasses.replace(target, hyps=target.hyps[:1])
    if solve_text(weakened.render(vacuity=False), timeout) != "sat":
        problems.append("dropping the upper frame bound did not produce a counterexample")
    single_use = next(t for t in THEOREMS if t.name == "ott_redeem_single_use")
    broken = dataclasses.replace(single_use, decls=single_use.decls.replace("(or used0 (= d1 0) (= d1 3))", "used0"))
    if solve_text(broken.render(vacuity=False), timeout) != "sat":
        problems.append("a model that forgets to consume the token still proved single use")
    return problems


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--only", default="", help="regex; solve only matching theorems")
    ap.add_argument("--timeout", type=int, default=60, help="per-query solver timeout in seconds")
    ap.add_argument("--check", "--check-pins", dest="check", action="store_true",
                    help="verify pins, constants and generated files without invoking a solver")
    ap.add_argument("--update-pins", action="store_true", help="re-pin sources and regenerate proofs after review")
    ap.add_argument("--self-test", action="store_true", help="prove the guards fail closed")
    ap.add_argument("--list", action="store_true", help="list theorems and exit")
    args = ap.parse_args()

    names = [t.name for t in THEOREMS]
    if len(names) != len(set(names)):
        print("duplicate theorem names", file=sys.stderr)
        return 2

    if args.list:
        for t in THEOREMS:
            print(f"{t.name}: {' '.join(t.doc.split())}")
        return 0

    if args.update_pins:
        pins, problems = current_pins()
        if problems:
            for p in problems:
                print(f"FAIL {p}", file=sys.stderr)
            return 1
        PINS_FILE.write_text(json.dumps(pins, indent=2, sort_keys=True) + "\n")
        write_generated()
        print(f"pinned {len(pins)} source spans; wrote {len(expected_files())} .smt2 files")
        return 0

    if args.self_test:
        problems = self_test(args.timeout)
        for p in problems:
            print(f"FAIL {p}", file=sys.stderr)
        if not problems:
            print("self-test passed: mutated pin, changed constant, removed function, false theorem, "
                  "weakened hypothesis and broken model were all rejected")
        return 1 if problems else 0

    problems = check_pins() + audit_constants() + check_generated()
    vacuity_files = sum(1 for t in THEOREMS if t.hyps)
    print(f"dub smt suite: {len(THEOREMS)} theorems, {vacuity_files} vacuity checks, {len(all_sources())} source pins")
    for p in problems:
        print(f"FAIL {p}", file=sys.stderr)
    if problems:
        return 1
    print("  pins, constants audit and generated files: clean")
    if args.check:
        return 0

    if shutil.which("z3") is None:
        print("FAIL z3 is not on PATH; the suite does not skip proofs", file=sys.stderr)
        return 1
    version = subprocess.run(["z3", "--version"], capture_output=True, text=True).stdout.strip()
    print(f"  solver: {version}")
    proved, vacuity_ok, failures = solve_all(args.only, args.timeout)
    for f in failures:
        print(f"FAIL {f}", file=sys.stderr)
    print(f"proved {proved} theorems (unsat), {vacuity_ok} hypothesis sets satisfiable (sat), {len(failures)} failures")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
