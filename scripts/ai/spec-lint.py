#!/usr/bin/env python3
"""Lint 02-PLAN.md before handing off to Qwen (universal for dipper_voice, strata, etc.).

Checks:
1. Frontmatter contains required keys: task_id, tier, risk, allowed_files.
2. Every existing file path mentioned in `allowed_files` (unless marked `new:`) exists.
3. Any symbol declared in `new_symbols:` (format `path/to/file:symbolName`) is NOT
   already defined in that file (prevents the `cells` collision from the strata pilot).
4. Any package listed in `required_packages:` exists in the repo's package.json / Cargo.toml
   files (prevents the `@lezer/common` error from the strata pilot).
5. A Behavior Table (markdown table with >= 2 data rows and at least one error/edge case)
   is present for Tier 2 and Tier 3 plans.

Frontmatter format (YAML subset, no external dependencies):
---
task_id: 70-proxy-settings
tier: 2
risk: medium
base_commit: abc1234
allowed_files:
  - apps/client/src/foo.ts
  - new:apps/client/src/bar.ts
new_symbols:
  - apps/client/src/foo.ts:buildProxyConfig
required_packages:
  - zod
---
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path


def parse_frontmatter(text: str) -> tuple[dict, str]:
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return {}, text
    end_idx = None
    for idx in range(1, len(lines)):
        if lines[idx].strip() == "---":
            end_idx = idx
            break
    if end_idx is None:
        return {}, text

    data: dict = {}
    current_list_key: str | None = None
    for raw in lines[1:end_idx]:
        stripped = raw.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if stripped.startswith("- ") and current_list_key is not None:
            data[current_list_key].append(stripped[2:].strip().strip("\"'"))
            continue
        m = re.match(r"^([A-Za-z0-9_\-]+)\s*:\s*(.*)$", stripped)
        if m:
            key, val = m.group(1), m.group(2).strip()
            if val == "":
                data[key] = []
                current_list_key = key
            elif val.startswith("[") and val.endswith("]"):
                items = [x.strip().strip("\"'") for x in val[1:-1].split(",") if x.strip()]
                data[key] = items
                current_list_key = None
            else:
                data[key] = val.strip("\"'")
                current_list_key = None
    body = "\n".join(lines[end_idx + 1 :])
    return data, body


def collect_repo_packages(repo: Path) -> set[str]:
    import os
    pkgs: set[str] = set()
    skip_dirs = {"node_modules", ".git", "target", "dist", "build", ".claude", "session-work", "strata"}

    for root, dirs, files in os.walk(repo):
        dirs[:] = [d for d in dirs if d not in skip_dirs]
        root_p = Path(root)
        if "package.json" in files:
            try:
                obj = json.loads((root_p / "package.json").read_text(encoding="utf-8"))
                for sec in ("dependencies", "devDependencies", "peerDependencies", "optionalDependencies"):
                    for name in (obj.get(sec) or {}).keys():
                        pkgs.add(name)
                if obj.get("name"):
                    pkgs.add(obj["name"])
            except Exception:
                pass
        if "Cargo.toml" in files:
            try:
                txt = (root_p / "Cargo.toml").read_text(encoding="utf-8")
                in_deps = False
                for line in txt.splitlines():
                    s = line.strip()
                    if s.startswith("["):
                        in_deps = "dependencies" in s
                        continue
                    if in_deps:
                        m = re.match(r"^([A-Za-z0-9_\-]+)\s*=", s)
                        if m:
                            pkgs.add(m.group(1))
            except Exception:
                pass
    return pkgs


def check_behavior_table(body: str) -> tuple[bool, str]:
    lines = body.splitlines()
    table_rows = []
    in_table = False
    for line in lines:
        s = line.strip()
        if s.startswith("|") and s.endswith("|"):
            if re.match(r"^\|[\s:\-|]+\|$", s):
                in_table = True
                continue
            if in_table:
                table_rows.append(s)
        else:
            if in_table and table_rows:
                break
            in_table = False

    if len(table_rows) < 2:
        return False, "Missing Behavior Table with at least 2 behavior rows (input -> expected)."

    joined = "\n".join(table_rows).lower()
    err_markers = (
        "ошиб", "fail", "error", "invalid", "некоррект", "пуст", "empty",
        "null", "missing", "timeout", "отказ", "deny", "reject", "запрет",
        "невалид", "403", "404", "400", "nan", "fallback", "offline",
    )
    if not any(tok in joined for tok in err_markers):
        return False, "Behavior Table has no obvious error/edge-case row (expected at least one)."
    return True, f"{len(table_rows)} behavior rows found"


def lint_plan(repo: Path, plan_path: Path) -> dict:
    text = plan_path.read_text(encoding="utf-8")
    fm, body = parse_frontmatter(text)
    errors: list[str] = []
    warnings: list[str] = []

    for req in ("task_id", "tier", "risk", "allowed_files"):
        if req not in fm or not fm[req]:
            errors.append(f"Frontmatter missing required field `{req}`.")

    tier_str = str(fm.get("tier", "2"))
    allowed = fm.get("allowed_files") or []
    if isinstance(allowed, str):
        allowed = [allowed]

    for entry in allowed:
        is_new = entry.startswith("new:")
        rel = entry[4:].strip() if is_new else entry.strip()
        if "*" in rel:
            continue
        p = repo / rel
        if is_new:
            if p.exists():
                errors.append(f"`allowed_files` marks `new:{rel}` but file already exists.")
        else:
            if not p.exists():
                errors.append(f"`allowed_files` path does not exist: `{rel}` (prefix with `new:` if creating it).")

    # Check declared new_symbols do not collide with existing symbols
    new_symbols = fm.get("new_symbols") or []
    if isinstance(new_symbols, str):
        new_symbols = [new_symbols]
    for item in new_symbols:
        if ":" not in item:
            warnings.append(f"`new_symbols` entry should be `path:symbol`, got `{item}`.")
            continue
        rel, sym = item.rsplit(":", 1)
        p = repo / rel.strip()
        if p.is_file():
            src = p.read_text(encoding="utf-8", errors="replace")
            decl_re = re.compile(
                rf"\b(?:function|const|let|var|class|interface|type|enum|fn|struct|trait)\s+{re.escape(sym.strip())}\b"
            )
            if decl_re.search(src):
                errors.append(f"Symbol collision: `{sym}` already declared in `{rel}`.")

    # Check required_packages exist in repo manifests
    req_pkgs = fm.get("required_packages") or []
    if isinstance(req_pkgs, str):
        req_pkgs = [req_pkgs]
    if req_pkgs:
        known = collect_repo_packages(repo)
        for pkg in req_pkgs:
            if pkg not in known:
                errors.append(f"Package `{pkg}` not found in any package.json / Cargo.toml in repo.")

    # Behavior table mandatory for Tier 2 and Tier 3
    if tier_str in ("2", "3", "M", "L", "XL"):
        ok_tbl, msg = check_behavior_table(body)
        if not ok_tbl:
            errors.append(msg)

    return {
        "ok": len(errors) == 0,
        "plan": str(plan_path),
        "frontmatter": fm,
        "errors": errors,
        "warnings": warnings,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="Lint 02-PLAN.md before Qwen execution")
    ap.add_argument("plan", help="Path to 02-PLAN.md")
    ap.add_argument("--repo", default=".", help="Repository root (default: .)")
    ap.add_argument("--json", action="store_true", help="Output JSON")
    args = ap.parse_args()

    repo = Path(args.repo).resolve()
    plan = Path(args.plan).resolve()
    if not plan.is_file():
        print(f"error: plan file not found: {plan}", file=sys.stderr)
        return 2

    res = lint_plan(repo, plan)
    if args.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        status = "PASS" if res["ok"] else "FAIL"
        print(f"[spec-lint] {status}: {plan.name}")
        for e in res["errors"]:
            print(f"  ERROR: {e}")
        for w in res["warnings"]:
            print(f"  WARN:  {w}")
    return 0 if res["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
