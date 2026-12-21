#!/usr/bin/env python3
"""Universal deterministic gate runner driven by `<repo>/.ai-workflow.json`.

Works identically in `dipper_voice`, `strata`, and any future repo, for both
Claude Code, Antigravity, Codex, and Qwen.

Runs:
1. Configured project checks (typecheck, lint, format, i18n, tests, Rust if touched).
2. Project-specific invariants (`scripts/ai/check-invariants.py` if configured).
3. `docs/map` validation (`map-lint.py`).
4. Scope-lock against `02-PLAN.md` `allowed_files` (when `--plan` is provided).
5. Anti-bypass scan on added `+` lines in diff against `--base`.
6. Optional fast diff-scoped mutation test (`--mutate`).

Writes compact machine-readable JSON (`--out 04-GATES.json`) so fresh-session
Architect acceptance reads ~30 lines instead of 500 lines of test stdout.
"""
from __future__ import annotations

import argparse
import fnmatch
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

BYPASS_PATTERNS: list[tuple[str, re.Pattern]] = [
    ("ts-ignore", re.compile(r"@ts-ignore\b")),
    ("as-any", re.compile(r"\bas\s+any\b")),
    ("eslint-disable", re.compile(r"eslint-disable")),
    ("biome-ignore", re.compile(r"biome-ignore")),
    ("test-skip-only", re.compile(r"\b(?:test|it|describe)\.(?:skip|only|todo)\s*\(")),
    ("void-dead-code", re.compile(r"^\s*void\s+[A-Za-z_][A-Za-z0-9_]*\s*;?\s*$")),
    ("trivial-assert", re.compile(r"expect\s*\(\s*true\s*\)\s*\.toBe\s*\(\s*true\s*\)")),
]

CYRILLIC_RE = re.compile(r"[А-Яа-яЁё]{3,}")


def build_env(repo: Path) -> dict[str, str]:
    env = os.environ.copy()
    extra = [
        str(repo / ".local-bin"),
        str(repo / "bin"),
        os.path.expanduser("~/Library/pnpm"),
        os.path.expanduser("~/.bun/bin"),
        os.path.expanduser("~/.cargo/bin"),
        os.path.expanduser("~/.local/bin"),
    ]
    existing = [p for p in extra if os.path.isdir(p)]
    if existing:
        env["PATH"] = ":".join(existing) + ":" + env.get("PATH", "")
    return env


def run_cmd(cmd: str, cwd: Path, timeout: int = 300) -> dict:
    t0 = time.monotonic()
    try:
        p = subprocess.run(cmd, shell=True, cwd=cwd, env=build_env(cwd), text=True, capture_output=True, timeout=timeout)
        out = (p.stdout + "\n" + p.stderr).strip()
        return {
            "ok": p.returncode == 0,
            "rc": p.returncode,
            "wall_s": round(time.monotonic() - t0, 2),
            "tail": "\n".join(out.splitlines()[-25:]) if p.returncode != 0 else "",
        }
    except subprocess.TimeoutExpired:
        return {"ok": False, "rc": 124, "wall_s": timeout, "tail": f"TIMEOUT after {timeout}s"}


def get_diff_files(repo: Path, base: str | None) -> list[str]:
    files: set[str] = set()
    if base:
        p = subprocess.run(["git", "diff", "--name-only", f"{base}...HEAD"], cwd=repo, text=True, capture_output=True)
        files.update(x.strip() for x in p.stdout.splitlines() if x.strip())
    p2 = subprocess.run(["git", "diff", "--name-only"], cwd=repo, text=True, capture_output=True)
    files.update(x.strip() for x in p2.stdout.splitlines() if x.strip())
    p3 = subprocess.run(["git", "diff", "--cached", "--name-only"], cwd=repo, text=True, capture_output=True)
    files.update(x.strip() for x in p3.stdout.splitlines() if x.strip())
    return sorted(files)


def get_diff_text(repo: Path, base: str | None) -> str:
    parts = []
    if base:
        p = subprocess.run(["git", "diff", "-U0", f"{base}...HEAD"], cwd=repo, text=True, capture_output=True)
        if p.stdout:
            parts.append(p.stdout)
    p2 = subprocess.run(["git", "diff", "-U0"], cwd=repo, text=True, capture_output=True)
    if p2.stdout:
        parts.append(p2.stdout)
    p3 = subprocess.run(["git", "diff", "--cached", "-U0"], cwd=repo, text=True, capture_output=True)
    if p3.stdout:
        parts.append(p3.stdout)
    return "\n".join(parts)


def is_test_path(rel: str) -> bool:
    low = rel.lower()
    return ".test." in low or ".spec." in low or "/__tests__/" in low or "/tests/" in low or low.endswith("_test.rs")


def check_anti_bypass(diff_text: str, i18n_dirs: list[str], check_cyrillic_tsx: bool) -> dict:
    findings: list[str] = []
    cur_file = ""
    removed_tests: dict[str, int] = {}
    added_tests: dict[str, int] = {}

    for raw in diff_text.splitlines():
        if raw.startswith("+++ b/"):
            cur_file = raw[6:]
            continue
        if not cur_file or cur_file.startswith("scripts/ai/") or cur_file.startswith("session-work/"):
            continue

        if raw.startswith("+") and not raw.startswith("+++"):
            line = raw[1:]
            stripped = line.strip()
            for name, rx in BYPASS_PATTERNS:
                if rx.search(line):
                    findings.append(f"{cur_file}: [{name}] {stripped[:100]}")
            if is_test_path(cur_file) and re.search(r"\b(?:test|it)\s*\(", line):
                added_tests[cur_file] = added_tests.get(cur_file, 0) + 1

            # Heuristic: hardcoded Cyrillic UI prose in TSX outside comments/tests/i18n
            if (
                check_cyrillic_tsx
                and cur_file.endswith(".tsx")
                and not is_test_path(cur_file)
                and not any(cur_file.startswith(d) for d in i18n_dirs)
                and not stripped.startswith(("//", "/*", "*"))
                and CYRILLIC_RE.search(line)
            ):
                # Strip inline // comments before flagging
                code_only = re.sub(r"//.*$", "", line)
                if CYRILLIC_RE.search(code_only):
                    findings.append(f"{cur_file}: [hardcoded-cyrillic-tsx] {stripped[:100]}")

        elif raw.startswith("-") and not raw.startswith("---"):
            line = raw[1:]
            if is_test_path(cur_file) and re.search(r"\b(?:test|it)\s*\(", line):
                removed_tests[cur_file] = removed_tests.get(cur_file, 0) + 1

    for f, rem_cnt in removed_tests.items():
        add_cnt = added_tests.get(f, 0)
        if rem_cnt > add_cnt:
            findings.append(
                f"{f}: [deleted-tests] removed {rem_cnt} test(s), added only {add_cnt}"
            )

    return {"ok": len(findings) == 0, "findings": findings[:30]}


def parse_allowed_files(plan_path: Path) -> list[str]:
    text = plan_path.read_text(encoding="utf-8")
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return []
    allowed: list[str] = []
    in_allowed = False
    for raw in lines[1:]:
        s = raw.strip()
        if s == "---":
            break
        if s.startswith("allowed_files:"):
            in_allowed = True
            continue
        if in_allowed:
            if s.startswith("- "):
                val = s[2:].strip().strip("\"'")
                if val.startswith("new:"):
                    val = val[4:].strip()
                allowed.append(val)
            elif re.match(r"^[A-Za-z0-9_\-]+\s*:", s):
                in_allowed = False
    return allowed


def check_scope_lock(diff_files: list[str], plan_path: Path) -> dict:
    allowed = parse_allowed_files(plan_path)
    if not allowed:
        return {"ok": True, "skipped": True, "reason": "no allowed_files in plan"}
    violations = []
    for f in diff_files:
        if f.startswith("session-work/") or is_test_path(f):
            continue
        if not any(f == pat or fnmatch.fnmatch(f, pat) for pat in allowed):
            violations.append(f)
    return {"ok": len(violations) == 0, "allowed_count": len(allowed), "violations": violations}


def main() -> int:
    ap = argparse.ArgumentParser(description="Universal AI workflow gate runner")
    ap.add_argument("--repo", default=".")
    ap.add_argument("--base", default=None, help="Base git ref for diff gates (e.g. main)")
    ap.add_argument("--plan", default=None, help="Optional 02-PLAN.md for scope-lock")
    ap.add_argument("--quick", action="store_true", help="Skip slow checks (Rust/full tests unless fast)")
    ap.add_argument("--mutate", action="store_true", help="Run diff-scoped mutation test")
    ap.add_argument("--out", default=None, help="Write JSON report to path (e.g. 04-GATES.json)")
    args = ap.parse_args()

    repo = Path(args.repo).resolve()
    cfg_path = repo / ".ai-workflow.json"
    if not cfg_path.is_file():
        print(f"error: missing {cfg_path}", file=sys.stderr)
        return 2
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))

    diff_files = get_diff_files(repo, args.base)
    diff_text = get_diff_text(repo, args.base)

    results: dict[str, dict] = {}
    all_ok = True

    # 1. Configured command gates
    for gate in cfg.get("gates", []):
        name = gate["name"]
        if args.quick and gate.get("slow"):
            results[name] = {"ok": True, "skipped": True, "reason": "quick mode"}
            continue
        only_if = gate.get("only_if_paths")
        if only_if and diff_files:
            if not any(any(f.startswith(pfx) for pfx in only_if) for f in diff_files):
                results[name] = {"ok": True, "skipped": True, "reason": f"no files under {only_if}"}
                continue
        elif only_if and not diff_files and not args.base:
            # Running clean baseline on main without diff: skip path-conditional slow gates like Rust
            if gate.get("slow"):
                results[name] = {"ok": True, "skipped": True, "reason": "no diff"}
                continue

        print(f"[gate] running {name}...", file=sys.stderr, flush=True)
        r = run_cmd(gate["cmd"], cwd=repo, timeout=gate.get("timeout", 300))
        results[name] = r
        if not r["ok"]:
            all_ok = False

    # 2. Project invariants script
    inv_script = cfg.get("invariants_script")
    if inv_script and (repo / inv_script).is_file():
        base_arg = f" --base {args.base}" if args.base else ""
        print("[gate] running invariants...", file=sys.stderr, flush=True)
        r = run_cmd(f"python3 {inv_script}{base_arg}", cwd=repo, timeout=60)
        results["invariants"] = r
        if not r["ok"]:
            all_ok = False

    # 3. Map lint
    if (repo / "scripts/ai/map-lint.py").is_file():
        r = run_cmd("python3 scripts/ai/map-lint.py", cwd=repo, timeout=30)
        results["map-lint"] = r
        if not r["ok"]:
            all_ok = False

    # 4. Anti-bypass on diff
    if diff_text.strip():
        ab = check_anti_bypass(
            diff_text,
            i18n_dirs=cfg.get("i18n_dirs", []),
            check_cyrillic_tsx=cfg.get("check_cyrillic_tsx", True),
        )
        results["anti-bypass"] = ab
        if not ab["ok"]:
            all_ok = False

    # 5. Scope-lock
    if args.plan:
        sl = check_scope_lock(diff_files, Path(args.plan).resolve())
        results["scope-lock"] = sl
        if not sl["ok"]:
            all_ok = False

    # 6. Diff mutation
    if args.mutate and (repo / "scripts/ai/mutate-diff.py").is_file():
        base_arg = f" --base {args.base}" if args.base else ""
        print("[gate] running diff-mutation...", file=sys.stderr, flush=True)
        r = run_cmd(f"python3 scripts/ai/mutate-diff.py{base_arg}", cwd=repo, timeout=180)
        results["mutate-diff"] = r
        if not r["ok"]:
            all_ok = False

    report = {
        "ok": all_ok,
        "project": cfg.get("project", repo.name),
        "base": args.base,
        "diff_files_count": len(diff_files),
        "gates": results,
    }

    if args.out:
        out_p = Path(args.out)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print(f"\n[run-gates] {'PASS' if all_ok else 'FAIL'} ({report['project']}, {len(diff_files)} diff files)")
    for name, r in results.items():
        if r.get("skipped"):
            tag = f"SKIP ({r.get('reason', '')})"
        elif r["ok"]:
            tag = f"PASS ({r.get('wall_s', 0)}s)" if "wall_s" in r else "PASS"
        else:
            tag = f"FAIL (rc={r.get('rc', 1)})"
        print(f"  - {name:18s}: {tag}")
        if not r["ok"]:
            if r.get("tail"):
                for ln in r["tail"].splitlines()[-8:]:
                    print(f"      {ln}")
            for fnd in r.get("findings", [])[:10]:
                print(f"      {fnd}")
            for v in r.get("violations", [])[:10]:
                print(f"      OUT_OF_SCOPE: {v}")

    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
