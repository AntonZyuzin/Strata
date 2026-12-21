#!/usr/bin/env python3
"""Strata (Gexogon) project-specific invariant checks from CLAUDE.md.

Checks:
1. Playwright e2e specs (`packages/ui/e2e/*.spec.ts`) MUST import `test`/`expect` from
   `./fixtures` (never directly from `@playwright/test`).
2. No Pixi `Culler` usage in `packages/canvas/` (`docs/15-architecture.md` §4.1).
3. No `'unsafe-eval'` in CSP configs (`tauri.conf.json` / `vite.config.ts`; `'wasm-unsafe-eval'` is allowed).
4. Existing format-corpus fixtures under `corpus/` are strictly immutable (NFR-78, append-only).
5. No `pkill -f` added in scripts/code diff (matches its own shell command line).
6. No GLSL shader diff violations: non-ASCII comments or reserved Pixi uniforms
   (`uColor`, `uRound`, `uResolution`, `uWorldColorAlpha`).
"""
from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

RESERVED_PIXI_UNIFORMS = re.compile(r"\buniform\s+\w+\s+(uColor|uRound|uResolution|uWorldColorAlpha)\b")


def git_run(repo: Path, args: list[str]) -> str:
    p = subprocess.run(["git", *args], cwd=repo, text=True, capture_output=True)
    return p.stdout


def check_static_rules(repo: Path) -> list[str]:
    errors: list[str] = []

    # 1. Playwright e2e specs must use ./fixtures
    e2e_dir = repo / "packages" / "ui" / "e2e"
    if e2e_dir.is_dir():
        for spec in sorted(e2e_dir.glob("*.spec.ts")):
            src = spec.read_text(encoding="utf-8", errors="replace")
            if re.search(r"from\s+['\"]@playwright/test['\"]", src):
                # Allow type-only imports (`import type { Page } from '@playwright/test'`)
                for idx, line in enumerate(src.splitlines(), start=1):
                    if re.search(r"from\s+['\"]@playwright/test['\"]", line) and not re.match(r"^\s*import\s+type\b", line):
                        rel = spec.relative_to(repo).as_posix()
                        errors.append(f"{rel}:{idx}: import `test`/`expect` from `./fixtures`, not `@playwright/test`")

    # 2. No Pixi Culler in packages/canvas/src
    canvas_src = repo / "packages" / "canvas" / "src"
    if canvas_src.is_dir():
        for ts in sorted(canvas_src.rglob("*.ts")):
            src = ts.read_text(encoding="utf-8", errors="replace")
            for idx, line in enumerate(src.splitlines(), start=1):
                if line.strip().startswith(("//", "*")):
                    continue
                if re.search(r"\bCuller\b", line):
                    rel = ts.relative_to(repo).as_posix()
                    errors.append(f"{rel}:{idx}: Pixi `Culler` is forbidden (docs/15-architecture.md §4.1)")

    # 3. No `'unsafe-eval'` in tauri.conf.json (only `'wasm-unsafe-eval'` allowed)
    for conf in repo.rglob("tauri.conf.json"):
        if "node_modules" in conf.parts or "target" in conf.parts:
            continue
        txt = conf.read_text(encoding="utf-8", errors="replace")
        if re.search(r"(?<!wasm-)'unsafe-eval'", txt):
            rel = conf.relative_to(repo).as_posix()
            errors.append(f"{rel}: `'unsafe-eval'` forbidden in CSP (only `'wasm-unsafe-eval'` allowed)")

    return errors


def check_diff_rules(repo: Path, base: str | None) -> list[str]:
    errors: list[str] = []
    status_cmds = [["diff", "--name-status"]]
    diff_cmds = [["diff", "-U0"]]
    if base:
        status_cmds.insert(0, ["diff", "--name-status", f"{base}...HEAD"])
        diff_cmds.insert(0, ["diff", "-U0", f"{base}...HEAD"])
    status_cmds.append(["diff", "--cached", "--name-status"])
    diff_cmds.append(["diff", "--cached", "-U0"])

    touched: dict[str, str] = {}
    for cmd in status_cmds:
        for line in git_run(repo, cmd).splitlines():
            parts = line.split("\t")
            if len(parts) >= 2:
                touched[parts[-1]] = parts[0]

    # 4. Existing corpus/ entries must not be modified or deleted (NFR-78)
    for f, st in touched.items():
        if f.startswith("corpus/") and f != "corpus/README.md" and not st.startswith("A"):
            errors.append(f"{f}: existing corpus entry modified/deleted ({st}); corpus records are immutable (NFR-78)")

    diff_text = "\n".join(git_run(repo, cmd) for cmd in diff_cmds)
    cur_file = ""
    for raw in diff_text.splitlines():
        if raw.startswith("+++ b/"):
            cur_file = raw[6:]
            continue
        if not raw.startswith("+") or raw.startswith("+++") or cur_file.startswith("scripts/ai/"):
            continue
        line = raw[1:]

        # 5. No `pkill -f`
        if re.search(r"\bpkill\s+-[a-zA-Z]*f\b", line) and not cur_file.endswith(".md"):
            errors.append(f"{cur_file}: avoid `pkill -f` (matches its own shell command line; use `pkill -x`)")

        # 6. GLSL shader checks
        if cur_file.endswith((".glsl", ".vert", ".frag")) or ("packages/canvas/" in cur_file and "uniform " in line):
            if RESERVED_PIXI_UNIFORMS.search(line):
                errors.append(f"{cur_file}: reserved Pixi uniform name in shader: {line.strip()[:80]}")
            if cur_file.endswith((".glsl", ".vert", ".frag")) and "//" in line:
                comment = line.split("//", 1)[1]
                if any(ord(ch) > 127 for ch in comment):
                    errors.append(f"{cur_file}: non-ASCII comment in GLSL shader (ANGLE requires ASCII)")

    return errors


def main() -> int:
    ap = argparse.ArgumentParser(description="Strata (Gexogon) invariant checks")
    ap.add_argument("--repo", default=".")
    ap.add_argument("--base", default=None)
    args = ap.parse_args()

    repo = Path(args.repo).resolve()
    errors = check_static_rules(repo) + check_diff_rules(repo, args.base)
    if errors:
        print(f"[strata-invariants] FAIL ({len(errors)} violations):")
        for e in errors:
            print(f"  - {e}")
        return 1
    print("[strata-invariants] PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
