#!/usr/bin/env python3
"""Fast diff-scoped mutation tester for newly written or modified tests.

Instead of mutating an entire monorepo, inspects ONLY added/modified non-test lines
in `git diff <base>...HEAD` (or working tree), generates up to `--max-mutants`
targeted single-line mutations, runs ONLY the relevant test file(s) using the
command configured in `.ai-workflow.json` (`single_test_cmd`), and restores files
atomically via `try/finally`.

A test suite passes mutation check if >= 1 mutant per tested target file is killed
(or overall kill rate >= `--min-kill-rate`).
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

MUTATION_RULES: list[tuple[str, re.Pattern, str]] = [
    ("eq_to_neq", re.compile(r"(?<![=!])===(?!=)"), "!=="),
    ("neq_to_eq", re.compile(r"!=="), "==="),
    ("eq2_to_neq2", re.compile(r"(?<![=!<>])==(?!=)"), "!="),
    ("neq2_to_eq2", re.compile(r"!=(?!=)"), "=="),
    ("gte_to_gt", re.compile(r">="), ">"),
    ("lte_to_lt", re.compile(r"<="), "<"),
    ("gt_to_lt", re.compile(r" > "), " < "),
    ("lt_to_gt", re.compile(r" < "), " > "),
    ("and_to_or", re.compile(r"&&"), "||"),
    ("or_to_and", re.compile(r"\|\|"), "&&"),
    ("true_to_false", re.compile(r"(?<!['\"])\btrue\b(?!['\"])"), "false"),
    ("false_to_true", re.compile(r"(?<!['\"])\bfalse\b(?!['\"])"), "true"),
]

CODE_EXTS = {".ts", ".tsx", ".js", ".jsx", ".rs"}


def is_test_file(rel: str) -> bool:
    low = rel.lower()
    return (
        ".test." in low
        or ".spec." in low
        or "/__tests__/" in low
        or "/tests/" in low
        or low.endswith("_test.rs")
    )


def git_changed_lines(repo: Path, base: str | None) -> dict[str, list[int]]:
    cmd = ["git", "diff", "-U0"]
    if base:
        cmd.append(f"{base}...HEAD")
    p = subprocess.run(cmd, cwd=repo, text=True, capture_output=True)
    # Also include unstaged changes if base diff is empty
    out = p.stdout
    if not out.strip():
        p2 = subprocess.run(["git", "diff", "-U0"], cwd=repo, text=True, capture_output=True)
        out = p2.stdout

    changed: dict[str, list[int]] = {}
    cur_file: str | None = None
    cur_line = 0
    for raw in out.splitlines():
        if raw.startswith("+++ b/"):
            cur_file = raw[6:]
        elif raw.startswith("@@ "):
            m = re.search(r"\+(\d+)(?:,(\d+))?", raw)
            if m:
                cur_line = int(m.group(1))
        elif raw.startswith("+") and not raw.startswith("+++") and cur_file:
            changed.setdefault(cur_file, []).append(cur_line)
            cur_line += 1
    return changed


def find_test_files(repo: Path, base: str | None, explicit_tests: list[str]) -> list[str]:
    if explicit_tests:
        return explicit_tests
    cmd = ["git", "diff", "--name-only"]
    if base:
        cmd.append(f"{base}...HEAD")
    p = subprocess.run(cmd, cwd=repo, text=True, capture_output=True)
    names = [x.strip() for x in p.stdout.splitlines() if x.strip()]
    if not names:
        p2 = subprocess.run(["git", "status", "--porcelain"], cwd=repo, text=True, capture_output=True)
        names = [line[3:].strip() for line in p2.stdout.splitlines() if len(line) > 3]
    return [n for n in names if is_test_file(n) and (repo / n).is_file()]


def should_skip_line(line: str) -> bool:
    s = line.strip()
    if not s or s.startswith(("//", "/*", "*", "#", "import ", "export type ", "type ", "interface ", "use ")):
        return True
    if "console." in s or "log." in s:
        return True
    # Skip JSX attribute / prop lines (e.g. aria-modal="true", ref={box}, className="...")
    if re.match(r"^[a-zA-Z0-9_\-]+\s*=\s*['\"{]", s) or s.startswith("<"):
        return True
    return False


def imported_stems(repo: Path, test_files: list[str]) -> set[str]:
    stems: set[str] = set()
    for tf in test_files:
        p = repo / tf
        if not p.is_file():
            continue
        txt = p.read_text(encoding="utf-8", errors="replace")
        for m in re.finditer(r"from\s+['\"]([^'\"]+)['\"]", txt):
            target = m.group(1)
            stem = Path(target).stem
            if stem:
                stems.add(stem)
    return stems


def pick_mutants(repo: Path, changed: dict[str, list[int]], max_mutants: int, test_files: list[str]) -> list[dict]:
    stems = imported_stems(repo, test_files)
    # Prioritize files actually imported by the touched test files
    eligible_items = sorted(changed.items())
    imported_items = [(r, lns) for r, lns in eligible_items if Path(r).stem in stems]
    ordered = imported_items if imported_items else eligible_items

    mutants: list[dict] = []
    for rel, line_nums in ordered:
        if is_test_file(rel):
            continue
        p = repo / rel
        if not p.is_file() or p.suffix not in CODE_EXTS:
            continue
        src_lines = p.read_text(encoding="utf-8", errors="replace").splitlines(keepends=True)
        per_file = 0
        for ln in line_nums:
            if ln < 1 or ln > len(src_lines):
                continue
            orig = src_lines[ln - 1]
            if should_skip_line(orig):
                continue
            for rule_name, rx, repl in MUTATION_RULES:
                m = rx.search(orig)
                if m:
                    mutated = orig[: m.start()] + repl + orig[m.end() :]
                    if mutated != orig:
                        mutants.append({
                            "file": rel,
                            "line": ln,
                            "rule": rule_name,
                            "before": orig.strip(),
                            "after": mutated.strip(),
                            "mutated_line": mutated,
                        })
                        per_file += 1
                        break
            if per_file >= 4 or len(mutants) >= max_mutants:
                break
        if len(mutants) >= max_mutants:
            break
    return mutants


def run_test_cmd(repo: Path, cmd_template: str, test_files: list[str], timeout: int) -> tuple[int, str]:
    joined = " ".join(test_files)
    # Support monorepo per-package runners via {pkg} and {rel_tests}
    pkg = "."
    rel_tests = test_files
    if test_files:
        parts = Path(test_files[0]).parts
        if len(parts) >= 2 and parts[0] in ("apps", "packages", "crates"):
            pkg = f"{parts[0]}/{parts[1]}"
            rel_tests = [
                str(Path(tf).relative_to(pkg)) if tf.startswith(pkg + "/") else tf
                for tf in test_files
            ]
    cmd = (
        cmd_template
        .replace("{tests}", joined)
        .replace("{pkg}", pkg)
        .replace("{rel_tests}", " ".join(rel_tests))
    )
    try:
        p = subprocess.run(cmd, shell=True, cwd=repo, text=True, capture_output=True, timeout=timeout)
        return p.returncode, (p.stdout + "\n" + p.stderr)[-600:]
    except subprocess.TimeoutExpired:
        return 124, "TIMEOUT"


def main() -> int:
    ap = argparse.ArgumentParser(description="Diff-scoped mutation test runner")
    ap.add_argument("--repo", default=".")
    ap.add_argument("--base", default=None, help="Git base ref (e.g. main)")
    ap.add_argument("--test", action="append", default=[], help="Explicit test file(s)")
    ap.add_argument("--test-cmd", default=None, help="Command template containing {tests}")
    ap.add_argument("--max-mutants", type=int, default=8)
    ap.add_argument("--min-kill-rate", type=float, default=0.5)
    ap.add_argument("--timeout", type=int, default=30)
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()

    repo = Path(args.repo).resolve()
    cfg_path = repo / ".ai-workflow.json"
    cfg = json.loads(cfg_path.read_text(encoding="utf-8")) if cfg_path.is_file() else {}
    cmd_template = args.test_cmd or cfg.get("single_test_cmd") or "bun test {tests}"

    changed = git_changed_lines(repo, args.base)
    test_files = find_test_files(repo, args.base, args.test)
    mutants = pick_mutants(repo, changed, args.max_mutants, test_files)

    if not mutants or not test_files:
        res = {
            "ok": True,
            "skipped": True,
            "reason": "no eligible diff mutants or touched test files",
            "mutants_total": len(mutants),
            "test_files": test_files,
        }
        print(json.dumps(res, ensure_ascii=False, indent=2) if args.json else f"[mutate-diff] SKIP: {res['reason']}")
        return 0

    # Baseline must pass before mutating
    base_rc, base_out = run_test_cmd(repo, cmd_template, test_files, args.timeout)
    if base_rc != 0:
        res = {"ok": False, "error": "baseline tests failed before mutation", "output": base_out}
        print(json.dumps(res, ensure_ascii=False, indent=2) if args.json else f"[mutate-diff] FAIL: baseline tests red\n{base_out}")
        return 1

    killed = 0
    survivors = []
    for mut in mutants:
        target = repo / mut["file"]
        original_bytes = target.read_bytes()
        try:
            lines = original_bytes.decode("utf-8").splitlines(keepends=True)
            lines[mut["line"] - 1] = mut["mutated_line"]
            target.write_text("".join(lines), encoding="utf-8")
            rc, _ = run_test_cmd(repo, cmd_template, test_files, args.timeout)
            if rc != 0:
                killed += 1
            else:
                survivors.append({k: mut[k] for k in ("file", "line", "rule", "before", "after")})
        finally:
            target.write_bytes(original_bytes)

    rate = killed / len(mutants)
    ok = rate >= args.min_kill_rate
    res = {
        "ok": ok,
        "mutants_total": len(mutants),
        "killed": killed,
        "survived": len(survivors),
        "kill_rate": round(rate, 2),
        "min_kill_rate": args.min_kill_rate,
        "survivors": survivors,
    }
    if args.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        status = "PASS" if ok else "FAIL"
        print(f"[mutate-diff] {status}: killed {killed}/{len(mutants)} ({rate*100:.0f}%, min {args.min_kill_rate*100:.0f}%)")
        for s in survivors:
            print(f"  SURVIVED {s['file']}:{s['line']} [{s['rule']}]: {s['before']} -> {s['after']}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
