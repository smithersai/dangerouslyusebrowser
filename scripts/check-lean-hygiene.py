#!/usr/bin/env python3
"""Lean proof hygiene for verify/lean.

    python3 scripts/check-lean-hygiene.py            # lexical checks, exit 0 or 1
    python3 scripts/check-lean-hygiene.py --stats    # also print module and theorem counts
    python3 scripts/check-lean-hygiene.py --axioms   # also run the axiom audit (needs `lake`)

Lexical checks (comments and strings removed first):
  - no `sorry`, `admit`, `native_decide`, `axiom`, `unsafe`, `implemented_by`, `extern` or
    `opaque` anywhere in the proof library `DubVerify/`;
  - `partial` only in `Oracle.lean` (the stdin loop of the executable), never in a model;
  - every proof module is imported by `DubVerify.lean`, so none is silently left unbuilt;
  - every theorem listed in `DubVerify/Audit.lean` exists, and the audit covers every module.

`--axioms` elaborates `DubVerify/Audit.lean` and fails unless each audited theorem depends on
no axiom beyond Lean's standard three: `propext`, `Classical.choice`, `Quot.sound`.
"""

from __future__ import annotations

import argparse
import pathlib
import re
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
LEAN = ROOT / "verify" / "lean"
LIB = LEAN / "DubVerify"
FORBIDDEN = ("sorry", "admit", "native_decide", "axiom", "unsafe", "implemented_by", "extern", "opaque")
STANDARD_AXIOMS = {"propext", "Classical.choice", "Quot.sound"}


def strip(text: str) -> str:
    text = re.sub(r"/-.*?-/", lambda m: "\n" * m.group(0).count("\n"), text, flags=re.S)
    text = re.sub(r"--[^\n]*", "", text)
    return re.sub(r'"(?:\\.|[^"\\])*"', '""', text)


def theorems(path: pathlib.Path) -> list[str]:
    return re.findall(r"^theorem\s+([\w.']+)", strip(path.read_text()), re.M)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--stats", action="store_true")
    ap.add_argument("--axioms", action="store_true")
    args = ap.parse_args()

    errors: list[str] = []
    modules = sorted(p for p in LIB.glob("*.lean") if p.name != "Audit.lean")
    files = modules + [LIB / "Audit.lean", LEAN / "DubVerify.lean", LEAN / "Oracle.lean"]
    for path in files:
        if not path.exists():
            errors.append(f"{path.relative_to(ROOT)} is missing")
            continue
        code = strip(path.read_text())
        for number, line in enumerate(code.split("\n"), 1):
            for word in FORBIDDEN:
                if re.search(rf"(?<![\w.]){word}(?![\w.])", line):
                    errors.append(f"{path.relative_to(ROOT)}:{number}: forbidden `{word}`")
            if path.name != "Oracle.lean" and re.search(r"(?<![\w.])partial(?![\w.])", line):
                errors.append(f"{path.relative_to(ROOT)}:{number}: `partial` outside Oracle.lean")

    root_imports = set(re.findall(r"^import DubVerify\.(\w+)", (LEAN / "DubVerify.lean").read_text(), re.M))
    for path in modules:
        if path.stem not in root_imports:
            errors.append(f"{path.relative_to(ROOT)} is not imported by verify/lean/DubVerify.lean")

    per_module = {path.stem: theorems(path) for path in modules}
    all_theorems = {name for names in per_module.values() for name in names}
    audited = re.findall(r"^#print axioms ([\w.']+)", (LIB / "Audit.lean").read_text(), re.M)
    for name in audited:
        if name not in all_theorems:
            errors.append(f"verify/lean/DubVerify/Audit.lean audits `{name}`, which is not a theorem in the library")
    for module, names in per_module.items():
        if names and not any(name in audited for name in names):
            errors.append(f"verify/lean/DubVerify/Audit.lean audits no theorem from module {module}")

    if args.axioms:
        proc = subprocess.run(["lake", "env", "lean", "DubVerify/Audit.lean"], cwd=LEAN, capture_output=True, text=True)
        if proc.returncode != 0:
            errors.append(f"axiom audit failed to elaborate: {(proc.stdout + proc.stderr).strip()[:400]}")
        seen = 0
        for line in proc.stdout.splitlines():
            m = re.match(r"'([^']+)' (?:depends on axioms: \[(.*)\]|does not depend on any axioms)", line)
            if not m:
                continue
            seen += 1
            used = {a.strip() for a in (m.group(2) or "").split(",") if a.strip()}
            extra = used - STANDARD_AXIOMS
            if extra:
                errors.append(f"theorem {m.group(1)} depends on non-standard axioms: {sorted(extra)}")
        if seen != len(audited):
            errors.append(f"axiom audit reported {seen} theorems, expected {len(audited)}")
        elif not errors:
            print(f"axiom audit: {seen} theorems depend only on {sorted(STANDARD_AXIOMS)} or on no axioms")

    total = sum(len(names) for names in per_module.values())
    if args.stats or not errors:
        print(f"lean hygiene: {len(modules)} proof modules, {total} theorems, {len(audited)} axiom-audited, "
              f"0 sorry/admit/native_decide/axiom" if not errors else f"lean hygiene: {len(errors)} problem(s)")
        if args.stats:
            for module, names in per_module.items():
                print(f"  {module}: {len(names)} theorems")
    for e in errors:
        print(f"FAIL {e}", file=sys.stderr)
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
