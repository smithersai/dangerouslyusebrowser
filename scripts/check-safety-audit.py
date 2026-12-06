#!/usr/bin/env python3
"""Enforce complete, up-to-date safety audit coverage in SAFETY.md.

Run from the repository root:

    python3 scripts/check-safety-audit.py               # exit 0 or 1
    python3 scripts/check-safety-audit.py --stats       # coverage and proof-tier summary
    python3 scripts/check-safety-audit.py --dump-json   # machine-readable scan output
    python3 scripts/check-safety-audit.py --write-stats # rewrite the stats block in SAFETY.md
    python3 scripts/check-safety-audit.py --self-test   # run embedded regression tests

What this linter enforces
-------------------------
1. Every production source file (`native/*.cc`, `native/dub_limits.h`, `src/*.ts`) is lexically scanned
   with comments and string contents removed.
2. Every memory, handle, thread, N-API, FFI-cast, host-process, host-filesystem, dynamic-code,
   crypto, environment, network-listener, token and policy-gate operation is extracted and
   grouped by `(file, scope)` with an exact sorted operation-count signature
   (for example `alloc:2, free:1`).
3. Every scanned `(file, scope)` must appear in `SAFETY.md` between
   `<!-- SAFETY_AUDIT_REGISTRY_START -->` and `<!-- SAFETY_AUDIT_REGISTRY_END -->` with:
     - the exact operation signature (adding or removing even one `malloc`, `spawn`,
       `JSON.parse` or gate call inside an existing function fails CI),
     - no stale or duplicate entries,
     - at least one machine-checked tier (`[FV]`, `[FUZZ]` or `[TEST]`) whose path exists,
     - a substantive `[ARG]` safety argument (at least 40 characters, not a placeholder).
4. Every function exported by the C ABI in `native/dub.h` must appear between
   `<!-- SAFETY_AUDIT_FFI_START -->` and `<!-- SAFETY_AUDIT_FFI_END -->` under the same rules.
5. The counts between `<!-- SAFETY_AUDIT_STATS_START -->` and `<!-- SAFETY_AUDIT_STATS_END -->`
   must equal the counts this scan computes, so SAFETY.md cannot quote a stale number.
"""

from __future__ import annotations

import argparse
import collections
import json
import pathlib
import re
import sys
import tempfile
import unittest
from typing import Dict, List, Optional, Tuple

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
AUDIT_FILE = "SAFETY.md"

REGISTRY_START = "<!-- SAFETY_AUDIT_REGISTRY_START -->"
REGISTRY_END = "<!-- SAFETY_AUDIT_REGISTRY_END -->"
FFI_START = "<!-- SAFETY_AUDIT_FFI_START -->"
FFI_END = "<!-- SAFETY_AUDIT_FFI_END -->"
STATS_START = "<!-- SAFETY_AUDIT_STATS_START -->"
STATS_END = "<!-- SAFETY_AUDIT_STATS_END -->"

CPP_GLOBS = ("native/*.cc", "native/dub_limits.h")  # native/dub.h holds declarations only; see the FFI section
TS_GLOBS = ("src/*.ts",)
FFI_HEADER = "native/dub.h"
TIERS = ("FV", "FUZZ", "TEST")
MIN_ARGUMENT_CHARS = 40
PLACEHOLDERS = ("todo", "tbd", "fixme", "placeholder", "lorem", "xxx")

# Operation classes. Each regex is matched against comment- and string-stripped source.
CPP_OPS: Tuple[Tuple[str, str], ...] = (
    ("alloc", r"\bmalloc\(|\bstrdup\(|\bnew\b|\bmake_unique<|\bmake_shared<"),
    ("free", r"(?<![\w.>])free\(|\bdub_free\(|\bdelete\b(?!;)|\bdub_stream_close\("),
    ("fd", r"::socket\(|\bpipe\(|(?<![\w.>_])close\(|\bconnect\(|\bfcntl\(|\bsetsockopt\(|\bgetsockopt\("),
    ("io", r"\brecv\(|\bsend\(|(?<![\w.>_])write\(|\bpoll\("),
    ("copy", r"\bmemcpy\(|\.assign\(|\.resize\(|\bstrlen\("),
    ("thread", r"std::thread\b|\.join\(|\.exchange\(|\.store\(|\.load\(|\.fetch_sub\("),
    ("napi", r"\bnapi_(?:create_async_work|delete_async_work|queue_async_work|create_threadsafe_function|"
             r"release_threadsafe_function|call_threadsafe_function|unref_threadsafe_function|wrap|add_finalizer|"
             r"create_promise|resolve_deferred|reject_deferred|call_function)\("),
    ("cast", r"\b(?:static|reinterpret|const)_cast<"),
)

TS_OPS: Tuple[Tuple[str, str], ...] = (
    ("json-parse", r"\bJSON\.parse\("),
    ("spawn", r"(?<![\w.])(?:spawn|execFile|exec)(?:Sync)?\("),
    ("fs-read", r"\breadFile(?:Sync)?\(|\bcreateReadStream\(|\breaddir(?:Sync)?\(|\bstat(?:Sync)?\(|\baccess(?:Sync)?\(|\bexistsSync\("),
    ("fs-write", r"\bwriteFile(?:Sync)?\(|\bmkdir(?:Sync)?\(|\bmkdtemp(?:Sync)?\(|\brm(?:Sync)?\(|\brename(?:Sync)?\(|"
                 r"\bcreateWriteStream\(|\bchmod(?:Sync)?\(|\bunlink(?:Sync)?\(|\bcopyFile(?:Sync)?\(|\bsymlink(?:Sync)?\("),
    ("dyn-code", r"\bimport\(|\bcreateRequire\(|\bnew Function\(|(?<![\w.])eval\(|\btranspileTypeScript\(|\.evaluate\("),
    ("crypto", r"\bcreateHash\(|\brandomBytes\(|\btimingSafeEqual\(|\brandomUUID\("),
    ("env", r"\bprocess\.env\b"),
    ("net", r"\bcreateServer\(|(?<![\w.])fetch\(|\bnew Request\(|\bnew URL\("),
    ("native", r"\bbinding\(\)|\.native\.subscribe\(|\brespondCallback\("),
    ("token", r"\.verifyAuthorization\(|\.redeemOneTimeToken\(|\.mintOneTimeToken\(|\.revokeSession\(|\bheaders\.authorization\b"),
    ("policy", r"(?<!function )\b(?:untrustedGateDecision|forbiddenToolCall|boundaryDecision|privilegedAuthRouteDecision|"
               r"requestAuthDecision|listenerStartupAllowed|mintDecision|redeemDecision|sessionAccepts|ottPrunable|"
               r"attenuateScopes|effectiveTrust|faultFallback|stageMatches|envelopeShapeValid|nativeMethodNameValid|"
               r"timeoutValid|frameLengthValid)\("),
)

MODULE_SCOPE = "<module>"


# ---------------------------------------------------------------------------
# Lexical stripping
# ---------------------------------------------------------------------------


def strip_source(text: str) -> str:
    """Blank out comments and the contents of string/char/template literals, keeping line count."""
    out: List[str] = []
    i = 0
    n = len(text)
    state = "code"
    quote = ""
    while i < n:
        c = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if state == "code":
            if c == "/" and nxt == "/":
                state = "line"
                i += 2
                continue
            if c == "/" and nxt == "*":
                state = "block"
                i += 2
                continue
            if c in "\"'`":
                state = "string"
                quote = c
                out.append(c)
                i += 1
                continue
            out.append(c)
            i += 1
        elif state == "line":
            if c == "\n":
                out.append(c)
                state = "code"
            i += 1
        elif state == "block":
            if c == "*" and nxt == "/":
                state = "code"
                i += 2
                continue
            if c == "\n":
                out.append(c)
            i += 1
        else:  # string
            if c == "\\":
                i += 2
                continue
            if c == quote:
                out.append(c)
                state = "code"
            elif c == "\n":
                out.append(c)
                if quote != "`":
                    state = "code"  # unterminated single-line literal (e.g. an apostrophe in a regex)
            i += 1
    return "".join(out)


# ---------------------------------------------------------------------------
# Scope detection
# ---------------------------------------------------------------------------

TS_TOP = re.compile(r"^(?:export )?(?:default )?(?:async )?(?:function\*? |class |abstract class |const |let )(\w+)")
TS_CLASS = re.compile(r"^(?:export )?(?:default )?(?:abstract )?class (\w+)")
TS_MEMBER = re.compile(r"^  (?:(?:private|public|protected|static|async|readonly|get|set|override) )*(#?\w+)(?:<[^>]*>)?\(")
CPP_FUNC = re.compile(r"^(?:[\w:<>\*&,~]+[ \*&]+)+(~?\w+)\(")
CPP_STRUCT = re.compile(r"^(?:struct|class) (\w+)")
CPP_MEMBER = re.compile(r"^  (?:[\w:<>\*&,]+[ \*&]+)*(~?\w+)\([^;]*$")
CPP_SKIP = re.compile(r"^(?:namespace|using|typedef|extern|#|\}|constexpr [\w ]+ k\w+ =)")


def scopes_for(path: str, stripped: str) -> List[str]:
    """Scope name for each line of a stripped source file."""
    is_ts = path.endswith(".ts")
    scopes: List[str] = []
    top = MODULE_SCOPE
    container: Optional[str] = None
    member: Optional[str] = None
    for line in stripped.split("\n"):
        if is_ts:
            cls = TS_CLASS.match(line)
            decl = TS_TOP.match(line)
            if cls:
                container, member, top = cls.group(1), None, cls.group(1)
            elif decl:
                container, member, top = None, None, decl.group(1)
            elif container and (m := TS_MEMBER.match(line)) and m.group(1) not in ("if", "for", "while", "switch", "return", "catch"):
                member = m.group(1)
        else:
            struct = CPP_STRUCT.match(line)
            if struct and not line.rstrip().endswith(";"):
                container, member, top = struct.group(1), None, struct.group(1)
            elif not CPP_SKIP.match(line) and (m := CPP_FUNC.match(line)) and not line.rstrip().endswith(";"):
                container, member, top = None, None, m.group(1)
            elif container and (m := CPP_MEMBER.match(line)) and m.group(1) not in ("if", "for", "while", "switch", "return"):
                member = m.group(1)
        if container and member:
            scopes.append(f"{container}{'.' if is_ts else '::'}{member}")
        else:
            scopes.append(top)
        if line.startswith("}"):
            top, container, member = MODULE_SCOPE, None, None
        elif container and (line.startswith("  }") and not line.startswith("   ")):
            member = None
    return scopes


def signature(ops: Dict[str, int]) -> str:
    return ", ".join(f"{k}:{v}" for k, v in sorted(ops.items()))


def scan_text(path: str, text: str) -> Dict[str, Dict[str, int]]:
    """Map scope -> {op: count} for one file."""
    stripped = strip_source(text)
    lines = stripped.split("\n")
    scopes = scopes_for(path, stripped)
    table = TS_OPS if path.endswith(".ts") else CPP_OPS
    compiled = [(name, re.compile(rx)) for name, rx in table]
    found: Dict[str, Dict[str, int]] = collections.defaultdict(lambda: collections.defaultdict(int))
    for line, scope in zip(lines, scopes):
        if re.match(r"^\s*import\b", line) if path.endswith(".ts") else line.startswith("#"):
            continue  # static imports and preprocessor lines are not operations
        for name, rx in compiled:
            hits = len(rx.findall(line))
            if hits:
                found[scope][name] += hits
    return {scope: dict(ops) for scope, ops in found.items()}


def scan_repo(root: pathlib.Path) -> Tuple[Dict[Tuple[str, str], str], int]:
    """Return ({(file, scope): signature}, number of files scanned)."""
    result: Dict[Tuple[str, str], str] = {}
    files: List[pathlib.Path] = []
    for pattern in CPP_GLOBS + TS_GLOBS:
        files.extend(sorted(root.glob(pattern)))
    for file in files:
        rel = file.relative_to(root).as_posix()
        for scope, ops in scan_text(rel, file.read_text()).items():
            result[(rel, scope)] = signature(ops)
    return result, len(files)


def ffi_exports(root: pathlib.Path) -> List[str]:
    header = root / FFI_HEADER
    if not header.exists():
        return []
    text = strip_source(header.read_text())
    return sorted(set(re.findall(r"\b(dub_\w+)\(", text)))


# ---------------------------------------------------------------------------
# Registry parsing
# ---------------------------------------------------------------------------

ENTRY = re.compile(r"^- `(?P<key>[^`]+)` — ops `(?P<sig>[^`]*)` — (?P<proofs>.*?) — \[ARG\] (?P<arg>.+)$")
PROOF = re.compile(r"\[(FV|FUZZ|TEST)\] `([^`]+)`")


class Entry:
    def __init__(self, key: str, sig: str, proofs: List[Tuple[str, str]], arg: str, line: int):
        self.key, self.sig, self.proofs, self.arg, self.line = key, sig, proofs, arg, line


def section(text: str, start: str, end: str) -> Tuple[Optional[str], int]:
    if start not in text or end not in text:
        return None, 0
    a = text.index(start) + len(start)
    return text[a : text.index(end)], text.count("\n", 0, a) + 1


def parse_entries(body: str, first_line: int, errors: List[str], label: str) -> List[Entry]:
    entries: List[Entry] = []
    for offset, raw in enumerate(body.split("\n")):
        line = raw.rstrip()
        if not line.startswith("- `"):
            continue
        m = ENTRY.match(line)
        if not m:
            errors.append(f"{AUDIT_FILE}:{first_line + offset}: malformed {label} entry (expected "
                          "`- `key` — ops `sig` — [TIER] `path` ... — [ARG] text`)")
            continue
        entries.append(Entry(m.group("key"), m.group("sig"), PROOF.findall(m.group("proofs")), m.group("arg").strip(), first_line + offset))
    return entries


def check_entry(entry: Entry, root: pathlib.Path, errors: List[str]) -> None:
    where = f"{AUDIT_FILE}:{entry.line}: `{entry.key}`"
    if not entry.proofs:
        errors.append(f"{where} has no machine-checked tier ([FV], [FUZZ] or [TEST])")
    for tier, path in entry.proofs:
        target = path.split("#", 1)[0]
        if not (root / target).exists():
            errors.append(f"{where} cites [{tier}] `{path}`, which does not exist")
    arg = entry.arg
    if len(arg) < MIN_ARGUMENT_CHARS:
        errors.append(f"{where} has a safety argument shorter than {MIN_ARGUMENT_CHARS} characters")
    if any(re.search(rf"\b{p}\b", arg.lower()) for p in PLACEHOLDERS):
        errors.append(f"{where} has a placeholder safety argument")


def compute_stats(scan: Dict[Tuple[str, str], str], files: int, entries: List[Entry], ffi: List[Entry]) -> Dict[str, int]:
    ops = 0
    for sig in scan.values():
        ops += sum(int(part.split(":")[1]) for part in sig.split(", ") if part)
    native = sum(1 for (f, _) in scan if f.startswith("native/"))
    stats = {
        "files_scanned": files,
        "files_with_operations": len({f for (f, _) in scan}),
        "audited_scopes": len(scan),
        "native_scopes": native,
        "typescript_scopes": len(scan) - native,
        "tracked_operations": ops,
        "ffi_exports": len(ffi),
    }
    for tier in TIERS:
        stats[f"scopes_with_{tier.lower()}"] = sum(1 for e in entries if any(t == tier for t, _ in e.proofs))
    return stats


def render_stats(stats: Dict[str, int]) -> str:
    total = stats["audited_scopes"]
    rows = [
        ("Production source files scanned", f"{stats['files_scanned']}"),
        ("Files with tracked operations", f"{stats['files_with_operations']}"),
        ("Audited `(file, scope)` entries", f"{total} ({stats['native_scopes']} C++, {stats['typescript_scopes']} TypeScript)"),
        ("Tracked operations", f"{stats['tracked_operations']}"),
        ("C ABI exports audited", f"{stats['ffi_exports']}"),
        ("Scopes with `[FV]` formal verification", f"{stats['scopes_with_fv']} / {total}"),
        ("Scopes with `[FUZZ]` fuzzing", f"{stats['scopes_with_fuzz']} / {total}"),
        ("Scopes with `[TEST]` deterministic tests", f"{stats['scopes_with_test']} / {total}"),
        ("Scopes with `[ARG]` safety argument", f"{total} / {total}"),
    ]
    lines = ["| Metric | Count |", "| --- | ---: |"] + [f"| {k} | {v} |" for k, v in rows]
    return "\n" + "\n".join(lines) + "\n"


def lint(root: pathlib.Path) -> Tuple[List[str], Dict[str, int]]:
    errors: List[str] = []
    scan, files = scan_repo(root)
    audit = root / AUDIT_FILE
    if not audit.exists():
        return [f"{AUDIT_FILE} is missing"], {}
    text = audit.read_text()

    body, first = section(text, REGISTRY_START, REGISTRY_END)
    if body is None:
        return [f"{AUDIT_FILE} has no registry markers"], {}
    entries = parse_entries(body, first, errors, "registry")
    seen: Dict[str, Entry] = {}
    for e in entries:
        if e.key in seen:
            errors.append(f"{AUDIT_FILE}:{e.line}: duplicate entry `{e.key}` (first at line {seen[e.key].line})")
            continue
        seen[e.key] = e
        check_entry(e, root, errors)
    for (file, scope), sig in sorted(scan.items()):
        key = f"{file}::{scope}"
        if key not in seen:
            errors.append(f"unaudited scope `{key}` with ops `{sig}`: add it to the {AUDIT_FILE} registry")
        elif seen[key].sig != sig:
            errors.append(f"{AUDIT_FILE}:{seen[key].line}: `{key}` drifted: audited `{seen[key].sig}`, now `{sig}`; "
                          "re-audit the scope and update the entry")
    scanned_keys = {f"{f}::{s}" for (f, s) in scan}
    for key, e in seen.items():
        if key not in scanned_keys:
            errors.append(f"{AUDIT_FILE}:{e.line}: stale entry `{key}`: the scope has no tracked operations any more")

    ffi_body, ffi_first = section(text, FFI_START, FFI_END)
    ffi_entries: List[Entry] = []
    if ffi_body is None:
        errors.append(f"{AUDIT_FILE} has no FFI markers")
    else:
        ffi_entries = parse_entries(ffi_body, ffi_first, errors, "FFI")
        ffi_seen = {e.key: e for e in ffi_entries}
        for e in ffi_entries:
            check_entry(e, root, errors)
        exports = ffi_exports(root)
        for name in exports:
            if f"{FFI_HEADER}::{name}" not in ffi_seen:
                errors.append(f"unaudited C ABI export `{FFI_HEADER}::{name}`")
        for key, e in ffi_seen.items():
            if key.split("::", 1)[-1] not in exports:
                errors.append(f"{AUDIT_FILE}:{e.line}: stale FFI entry `{key}`")

    stats = compute_stats(scan, files, list(seen.values()), ffi_entries)
    stats_body, _ = section(text, STATS_START, STATS_END)
    if stats_body is None:
        errors.append(f"{AUDIT_FILE} has no stats markers")
    elif stats_body != render_stats(stats):
        errors.append(f"{AUDIT_FILE} stats block is stale; run scripts/check-safety-audit.py --write-stats")
    return errors, stats


def write_stats(root: pathlib.Path) -> None:
    audit = root / AUDIT_FILE
    text = audit.read_text()
    _, stats = lint(root)
    a = text.index(STATS_START) + len(STATS_START)
    b = text.index(STATS_END)
    audit.write_text(text[:a] + render_stats(stats) + text[b:])


# ---------------------------------------------------------------------------
# Self-test
# ---------------------------------------------------------------------------


class SelfTest(unittest.TestCase):
    CC = """#include <x>
namespace {
// malloc( in a comment is ignored
bool Read(int fd) {
  char* p = static_cast<char*>(malloc(4));
  const char* s = "free( in a string";
  free(p);
  return recv(fd, p, 4, 0) > 0;
}
struct Handle {
  int fd = -1;
  void Stop() {
    if (fd >= 0) close(fd);
  }
};
}
"""
    TS = """import { readFile } from 'node:fs/promises';
const LIMIT = 4;
export class Authority {
  private readonly digest = createHash('sha256');
  verify(header: string): boolean {
    return timingSafeEqual(a, b); // JSON.parse( in a comment
  }
}
export async function load(file: string) {
  const text = await readFile(file, 'utf8');
  return JSON.parse(text);
}
"""

    def test_cpp_scopes_and_signatures(self) -> None:
        got = scan_text("native/x.cc", self.CC)
        self.assertEqual(signature(got["Read"]), "alloc:1, cast:1, free:1, io:1")
        self.assertEqual(signature(got["Handle::Stop"]), "fd:1")
        self.assertNotIn(MODULE_SCOPE, got)

    def test_ts_scopes_and_signatures(self) -> None:
        got = scan_text("src/x.ts", self.TS)
        self.assertEqual(signature(got["Authority"]), "crypto:1")
        self.assertEqual(signature(got["Authority.verify"]), "crypto:1")
        self.assertEqual(signature(got["load"]), "fs-read:1, json-parse:1")
        self.assertNotIn(MODULE_SCOPE, got)

    def test_strings_and_comments_are_ignored(self) -> None:
        self.assertNotIn("malloc", strip_source("// malloc(\n/* free( */ x = 'spawn('; y = `eval(`"))

    def _repo(self, registry: str, ffi: str = "") -> pathlib.Path:
        root = pathlib.Path(tempfile.mkdtemp())
        (root / "native").mkdir()
        (root / "src").mkdir()
        (root / "tests").mkdir()
        (root / "native/x.cc").write_text(self.CC)
        (root / "native/dub.h").write_text("int dub_call(const char* p);\n")
        (root / "tests/t.mjs").write_text("// test\n")
        (root / AUDIT_FILE).write_text(
            f"{STATS_START}\n{STATS_END}\n{REGISTRY_START}\n{registry}\n{REGISTRY_END}\n{FFI_START}\n{ffi}\n{FFI_END}\n"
        )
        write_stats(root)
        return root

    GOOD = (
        "- `native/x.cc::Read` — ops `alloc:1, cast:1, free:1, io:1` — [TEST] `tests/t.mjs` — [ARG] The buffer is freed on the only path and never escapes the function.\n"
        "- `native/x.cc::Handle::Stop` — ops `fd:1` — [TEST] `tests/t.mjs` — [ARG] The descriptor is closed once because Stop is guarded by the fd check."
    )
    FFI = "- `native/dub.h::dub_call` — ops `ffi:1` — [TEST] `tests/t.mjs` — [ARG] The path pointer is only read and must be NUL terminated by the caller."

    def test_clean_registry_passes(self) -> None:
        errors, stats = lint(self._repo(self.GOOD, self.FFI))
        self.assertEqual(errors, [])
        self.assertEqual(stats["audited_scopes"], 2)
        self.assertEqual(stats["tracked_operations"], 5)

    def test_new_operation_is_drift(self) -> None:
        root = self._repo(self.GOOD, self.FFI)
        (root / "native/x.cc").write_text(self.CC.replace("free(p);", "free(p);\n  free(p);"))
        errors, _ = lint(root)
        self.assertTrue(any("drifted" in e and "free:2" in e for e in errors), errors)

    def test_new_scope_is_unaudited(self) -> None:
        root = self._repo(self.GOOD, self.FFI)
        (root / "src/y.ts").write_text("export function run(cmd: string) {\n  return spawn(cmd, []);\n}\n")
        errors, _ = lint(root)
        self.assertTrue(any("unaudited scope `src/y.ts::run`" in e for e in errors), errors)

    def test_stale_missing_proof_and_weak_argument_fail(self) -> None:
        bad = (
            self.GOOD.replace("tests/t.mjs` — [ARG] The buffer", "tests/missing.mjs` — [ARG] The buffer")
            .replace("The descriptor is closed once because Stop is guarded by the fd check.", "TODO")
            + "\n- `native/x.cc::Gone` — ops `alloc:1` — [TEST] `tests/t.mjs` — [ARG] This scope no longer exists in the source file at all."
        )
        errors, _ = lint(self._repo(bad, self.FFI))
        joined = "\n".join(errors)
        self.assertIn("does not exist", joined)
        self.assertIn("shorter than", joined)
        self.assertIn("stale entry `native/x.cc::Gone`", joined)

    def test_unaudited_ffi_export_and_stale_stats_fail(self) -> None:
        root = self._repo(self.GOOD, "")
        errors, _ = lint(root)
        self.assertTrue(any("unaudited C ABI export" in e for e in errors), errors)
        root = self._repo(self.GOOD, self.FFI)
        audit = root / AUDIT_FILE
        audit.write_text(audit.read_text().replace("| Tracked operations | 5 |", "| Tracked operations | 6 |"))
        errors, _ = lint(root)
        self.assertTrue(any("stats block is stale" in e for e in errors), errors)


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--stats", action="store_true")
    ap.add_argument("--dump-json", action="store_true")
    ap.add_argument("--write-stats", action="store_true")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()

    if args.self_test:
        suite = unittest.defaultTestLoader.loadTestsFromTestCase(SelfTest)
        return 0 if unittest.TextTestRunner(verbosity=1).run(suite).wasSuccessful() else 1
    if args.dump_json:
        scan, files = scan_repo(REPO_ROOT)
        print(json.dumps({"files": files, "ffi": ffi_exports(REPO_ROOT),
                          "scopes": [{"file": f, "scope": s, "ops": sig} for (f, s), sig in sorted(scan.items())]}, indent=2))
        return 0
    if args.write_stats:
        write_stats(REPO_ROOT)
    errors, stats = lint(REPO_ROOT)
    if args.stats and stats:
        print(render_stats(stats).strip())
    for e in errors:
        print(f"FAIL {e}", file=sys.stderr)
    if errors:
        print(f"safety audit: {len(errors)} problem(s)", file=sys.stderr)
        return 1
    print(f"safety audit: {stats['audited_scopes']} scopes, {stats['tracked_operations']} operations, "
          f"{stats['ffi_exports']} C ABI exports, 0 drift")
    return 0


if __name__ == "__main__":
    sys.exit(main())
