#!/usr/bin/env python3
"""Verify 01-SCOUT.md file paths, line ranges, and verbatim code quotes against a repo.

Works in any repository (dipper_voice, strata, etc.).
Supported citation forms in markdown:
  - `path/to/file.ts:10-25` or `path/to/file.rs:42`
  - Optional verbatim quote immediately following as a blockquote (`> ...`) or
    fenced code block right after a citation bullet/heading.

Exit code: 0 if all checked references and quotes are valid; 1 otherwise.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path

CITE_RE = re.compile(
    r"`([A-Za-z0-9_./@\-]+\.[A-Za-z0-9]+):(\d+)(?:-(\d+))?`"
)


def normalize_ws(s: str) -> str:
    return re.sub(r"\s+", " ", s.strip())


def verify_scout(repo: Path, scout_path: Path) -> dict:
    text = scout_path.read_text(encoding="utf-8")
    lines = text.splitlines()

    citations = []
    errors = []
    quotes_checked = 0

    i = 0
    while i < len(lines):
        line = lines[i]
        matches = list(CITE_RE.finditer(line))
        if matches:
            for m in matches:
                rel, start_s, end_s = m.group(1), m.group(2), m.group(3)
                start = int(start_s)
                end = int(end_s) if end_s else start
                citations.append((i + 1, rel, start, end))
                target = repo / rel
                if not target.is_file():
                    errors.append(
                        f"L{i+1}: missing file `{rel}`"
                    )
                    continue
                src_lines = target.read_text(encoding="utf-8", errors="replace").splitlines()
                if start < 1 or end < start or end > len(src_lines):
                    errors.append(
                        f"L{i+1}: out-of-range `{rel}:{start}-{end}` (file has {len(src_lines)} lines)"
                    )
                    continue

            # If this line had a single citation and the next non-empty line is a
            # blockquote (`> ...`) or fenced block, verify the quoted lines exist in range.
            if len(matches) == 1:
                m = matches[0]
                rel, start, end = m.group(1), int(m.group(2)), int(m.group(3) or m.group(2))
                target = repo / rel
                if target.is_file():
                    src_lines = target.read_text(encoding="utf-8", errors="replace").splitlines()
                    if 1 <= start <= end <= len(src_lines):
                        # Allow ±2 lines slack for minor formatting context while still strictly bounded
                        lo = max(0, start - 3)
                        hi = min(len(src_lines), end + 2)
                        window = "\n".join(src_lines[lo:hi])
                        window_norm = normalize_ws(window)

                        j = i + 1
                        while j < len(lines) and not lines[j].strip():
                            j += 1

                        quote_lines = []
                        if j < len(lines) and lines[j].lstrip().startswith(">"):
                            while j < len(lines) and lines[j].lstrip().startswith(">"):
                                q = lines[j].lstrip()[1:].strip()
                                if q and not q.startswith("..."):
                                    quote_lines.append(q)
                                j += 1
                        elif j < len(lines) and lines[j].lstrip().startswith("```"):
                            j += 1
                            while j < len(lines) and not lines[j].lstrip().startswith("```"):
                                q = lines[j].strip()
                                if q and not q.startswith("..."):
                                    quote_lines.append(q)
                                j += 1

                        if quote_lines:
                            quotes_checked += 1
                            for ql in quote_lines:
                                # Ignore markdown ellipsis placeholders
                                if ql in ("...", "// ...", "# ..."):
                                    continue
                                if normalize_ws(ql) not in window_norm:
                                    errors.append(
                                        f"L{i+1}: quote not found in `{rel}:{start}-{end}`: {ql[:100]!r}"
                                    )
                                    break
        i += 1

    if not citations:
        errors.append("No `path:line` or `path:start-end` citations found in scout file.")

    return {
        "ok": len(errors) == 0,
        "scout": str(scout_path),
        "citations_checked": len(citations),
        "quotes_checked": quotes_checked,
        "errors": errors,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="Verify 01-SCOUT.md citations and quotes")
    ap.add_argument("scout", help="Path to 01-SCOUT.md")
    ap.add_argument("--repo", default=".", help="Repository root (default: .)")
    ap.add_argument("--json", action="store_true", help="Output JSON summary")
    args = ap.parse_args()

    repo = Path(args.repo).resolve()
    scout = Path(args.scout).resolve()
    if not scout.is_file():
        print(f"error: scout file not found: {scout}", file=sys.stderr)
        return 2

    res = verify_scout(repo, scout)
    if args.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        status = "PASS" if res["ok"] else "FAIL"
        print(
            f"[verify-scout] {status}: {res['citations_checked']} citations, "
            f"{res['quotes_checked']} quotes checked"
        )
        for e in res["errors"]:
            print(f"  - {e}")
    return 0 if res["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
