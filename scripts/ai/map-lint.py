#!/usr/bin/env python3
"""Validate docs/map/**/*.md paths, path:symbol references, and card line limits.

Works in any repository (dipper_voice, strata, etc.).
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

# Matches `path/to/file.ext` or `path/to/file.ext:symbolName` inside backticks
REF_RE = re.compile(
    r"`((?:apps|packages|crates|native|scripts|docs|tools|corpus)/[A-Za-z0-9_./@\-]+)(?::([A-Za-z_][A-Za-z0-9_]*))?`"
)


def lint_map(repo: Path, max_card_lines: int = 120) -> dict:
    map_dir = repo / "docs" / "map"
    if not map_dir.exists():
        return {"ok": True, "skipped": True, "reason": "docs/map does not exist yet", "errors": []}

    md_files = sorted(map_dir.rglob("*.md"))
    errors: list[str] = []
    checked_refs = 0

    for md in md_files:
        rel_md = md.relative_to(repo).as_posix()
        lines = md.read_text(encoding="utf-8").splitlines()
        if "areas/" in rel_md and len(lines) > max_card_lines:
            errors.append(f"{rel_md}: {len(lines)} lines exceeds card cap ({max_card_lines})")

        for idx, line in enumerate(lines, start=1):
            for m in REF_RE.finditer(line):
                path_part, sym = m.group(1), m.group(2)
                if "*" in path_part or "<" in path_part:
                    continue
                checked_refs += 1
                target = repo / path_part
                if not target.exists():
                    errors.append(f"{rel_md}:{idx}: missing path `{path_part}`")
                    continue
                if sym and target.is_file():
                    src = target.read_text(encoding="utf-8", errors="replace")
                    if not re.search(rf"\b{re.escape(sym)}\b", src):
                        errors.append(f"{rel_md}:{idx}: symbol `{sym}` not found in `{path_part}`")

    return {
        "ok": len(errors) == 0,
        "files_checked": len(md_files),
        "refs_checked": checked_refs,
        "errors": errors,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="Validate docs/map references and card sizes")
    ap.add_argument("--repo", default=".", help="Repository root")
    ap.add_argument("--max-lines", type=int, default=120)
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()

    res = lint_map(Path(args.repo).resolve(), max_card_lines=args.max_lines)
    if args.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        if res.get("skipped"):
            print(f"[map-lint] SKIP: {res['reason']}")
        else:
            status = "PASS" if res["ok"] else "FAIL"
            print(
                f"[map-lint] {status}: {res['files_checked']} files, "
                f"{res['refs_checked']} refs checked"
            )
            for e in res["errors"]:
                print(f"  - {e}")
    return 0 if res["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
