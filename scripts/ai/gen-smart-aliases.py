#!/usr/bin/env python3
"""Build-time generator for `packages/ui/src/workspace/smart-aliases.generated.json`.

Queries the local Qwen4-35B-A3B model on `ssh station` via `ai-station` /
`station-bridge.py` to generate colloquial / "dumb" everyday RU + EN search
phrases for every command in `packages/ui/src/workspace/commands.ts` and every
entity kind (`network`, `project`, `task`, `note`, `board`, `checklist`, `asset`).

Zero LLM at runtime: the generated JSON is committed and indexed by
`crates/strata-search` (WASM) in the browser/desktop client.

Usage:
  python3 scripts/ai/gen-smart-aliases.py --repo .
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

BRIDGE_SCRIPT = Path.home() / ".local/bin/ai-station"
DEFAULT_BRIDGE_PORT = 18080
DEFAULT_MODEL = "Qwen4-35B-A3B"

ENTITY_KINDS: list[dict[str, str]] = [
    {"id": "note", "ru": "Заметка", "en": "Note", "desc": "Markdown text note / document"},
    {"id": "task", "ru": "Задача", "en": "Task", "desc": "Actionable task / todo item with status & deadline"},
    {"id": "project", "ru": "Проект", "en": "Project", "desc": "Project container holding tasks and notes"},
    {"id": "network", "ru": "Сеть / Папка", "en": "Network / Folder", "desc": "Folder / nested canvas / group of nodes"},
    {"id": "board", "ru": "Доска", "en": "Board", "desc": "Excalidraw / freeform visual board / whiteboard / diagram"},
    {"id": "checklist", "ru": "Список", "en": "Checklist", "desc": "Checklist / bulleted checkable list of items"},
    {"id": "asset", "ru": "Файл / Ассет", "en": "File / Asset", "desc": "External file, PDF, image, audio, video, or URL link"},
]


def ensure_bridge(host: str, remote_port: int, listen_port: int, profile: str, budget: int) -> tuple[str, subprocess.Popen | None]:
    base_url = f"http://127.0.0.1:{listen_port}"
    try:
        with urllib.request.urlopen(f"{base_url}/health", timeout=1.5) as r:
            if r.status == 200:
                return f"{base_url}/v1", None
    except Exception:
        pass

    proc = subprocess.Popen(
        [
            "python3", "-u", str(BRIDGE_SCRIPT), "serve",
            "--host", host,
            "--remote-port", str(remote_port),
            "--listen-port", str(listen_port),
            "--ensure",
            "--profile", profile,
            "--budget", str(budget),
        ],
        stdout=subprocess.PIPE,
        stderr=sys.stderr,
        text=True,
    )
    for _ in range(180):
        if proc.poll() is not None:
            raise RuntimeError(f"station-bridge exited early with code {proc.returncode}")
        try:
            with urllib.request.urlopen(f"{base_url}/health", timeout=1.5) as r:
                if r.status == 200:
                    return f"{base_url}/v1", proc
        except Exception:
            time.sleep(0.5)
    proc.terminate()
    raise RuntimeError("Timed out waiting for station-bridge / llama-server")


def parse_i18n_catalogs(i18n_path: Path) -> tuple[dict[str, str], dict[str, str]]:
    text = i18n_path.read_text(encoding="utf-8")
    en_split = text.find("const en: Catalog = {")
    if en_split < 0:
        raise RuntimeError(f"Could not locate `const en: Catalog` in {i18n_path}")
    ru_part = text[:en_split]
    en_part = text[en_split:]

    def extract(chunk: str) -> dict[str, str]:
        out: dict[str, str] = {}
        for m in re.finditer(r"['\"]([a-zA-Z0-9_.-]+)['\"]\s*:\s*['\"]([^'\"]+)['\"]", chunk):
            out[m.group(1)] = m.group(2)
        return out

    return extract(ru_part), extract(en_part)


def parse_commands(commands_path: Path, ru_map: dict[str, str], en_map: dict[str, str]) -> list[dict]:
    """Extract every Command id + title + existing aliases from commands.ts."""
    src = commands_path.read_text(encoding="utf-8")
    start = src.find("export const COMMANDS")
    end = src.find("\n];", start)
    if start < 0 or end < 0:
        raise RuntimeError("Could not isolate COMMANDS array in commands.ts")
    body = src[start:end]

    cmds: list[dict] = []
    seen: set[str] = set()

    def add(cid: str, title_key: str, aliases: list[str]) -> None:
        if cid in seen:
            return
        seen.add(cid)
        cmds.append({
            "id": cid,
            "ru": ru_map.get(title_key, title_key),
            "en": en_map.get(title_key, title_key),
            "existing": aliases,
        })

    # 1. canvas('id', ...)
    for m in re.finditer(r"\bcanvas\(\s*'([^']+)'\s*,\s*'[^']+'\s*,\s*'[^']*'\s*,\s*\[([^\]]*)\]", body, re.S):
        cid = f"canvas.{m.group(1)}"
        aliases = re.findall(r"'([^']+)'", m.group(2))
        add(cid, f"cmd.canvas.{m.group(1)}", aliases)

    # 2. mapped('id', ...)
    for m in re.finditer(r"\bmapped\(\s*'([^']+)'\s*,\s*'[^']+'\s*,\s*'[^']*'\s*,\s*\[([^\]]*)\]", body, re.S):
        cid = f"map.{m.group(1)}"
        aliases = re.findall(r"'([^']+)'", m.group(2))
        add(cid, f"cmd.map.{m.group(1)}", aliases)

    # 3. preset('q', [...])
    for m in re.finditer(r"\bpreset\(\s*'([^']+)'\s*,\s*\[([^\]]*)\]", body, re.S):
        q = m.group(1)
        aliases = re.findall(r"'([^']+)'", m.group(2))
        add(f"map.quality.{q}", f"cmd.map.quality.{q}", aliases)

    # 4. Object literals `{ id: '...', title: '...', aliases: [...] }`
    for m in re.finditer(
        r"\{\s*id:\s*'([^']+)'\s*,\s*title:\s*'([^']+)'\s*,\s*aliases:\s*\[([^\]]*)\]",
        body,
        re.S,
    ):
        aliases = re.findall(r"'([^']+)'", m.group(3))
        add(m.group(1), m.group(2), aliases)

    # 5. Quick marks 1..5
    for i in range(1, 6):
        add(f"nav.mark.set.{i}", f"cmd.nav.markSet.{i}", ["метка", "закладка", "mark", "bookmark"])
        add(f"nav.mark.go.{i}", f"cmd.nav.markGo.{i}", ["метка", "закладка", "mark", "bookmark"])

    return cmds


def chat_json(base_url: str, system: str, user: str, max_tokens: int = 4096) -> dict:
    payload = {
        "model": DEFAULT_MODEL,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
        "max_tokens": max_tokens,
        "temperature": 0.4,
        "top_p": 0.9,
        "response_format": {"type": "json_object"},
    }
    req = urllib.request.Request(
        f"{base_url}/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "Authorization": "Bearer local"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=300) as r:
        obj = json.loads(r.read().decode("utf-8"))
    content = obj["choices"][0]["message"].get("content") or ""
    # Strip optional markdown fences if the model wrapped JSON
    m = re.search(r"```(?:json)?\s*\n(.*?)```", content, re.S)
    raw = m.group(1) if m else content
    # Extract outermost JSON object
    lo = raw.find("{")
    hi = raw.rfind("}")
    if lo < 0 or hi < 0:
        raise ValueError(f"Model did not return JSON object: {content[:300]!r}")
    return json.loads(raw[lo : hi + 1])


def clean_phrases(items: object, limit: int = 12) -> list[str]:
    if not isinstance(items, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for raw in items:
        if not isinstance(raw, str):
            continue
        s = re.sub(r"\s+", " ", raw.strip().lower())
        s = s.strip(".,!?;:\"'«»“”()[]{}")
        if len(s) < 2 or len(s) > 48:
            continue
        if s in seen:
            continue
        seen.add(s)
        out.append(s)
        if len(out) >= limit:
            break
    return out


def view_of(command_id: str) -> str:
    """Where a command runs: on the canvas, on the star map, or in both."""
    return command_id.split(".")[0] if command_id.startswith(("canvas.", "map.")) else ""


def drop_taken(phrases: dict[str, dict[str, list[str]]], commands: list[dict]) -> int:
    """Drop each phrase that is another command's title: that command's word, not a guess for this one.

    «назад» of «Отменить» undid the last step where there was nowhere to go
    back to (09 §3.5). A command of the canvas and one of the star map may
    share a phrase: only one of the two can run at a time.
    """
    titles: dict[str, set[str]] = {}
    for c in commands:
        for title in clean_phrases([c["ru"], c["en"]]):
            titles.setdefault(title, set()).add(c["id"])
    dropped = 0
    for cid, entry in phrases.items():
        for lang, items in entry.items():
            kept = []
            for phrase in items:
                owners = titles.get(phrase, set())
                rivals = [
                    o for o in owners if o != cid and (view_of(o) == view_of(cid) or "" in (view_of(o), view_of(cid)))
                ]
                if rivals and cid not in owners:
                    dropped += 1
                    print(f"  [gen] {cid}: «{phrase}» is the title of {', '.join(rivals)}, dropped", file=sys.stderr, flush=True)
                else:
                    kept.append(phrase)
            entry[lang] = kept
    return dropped


SYSTEM_PROMPT = """You generate compact, high-recall colloquial search synonym dictionaries for Strata (Gexogon), a visual node-based knowledge & project canvas app (notes, tasks, projects, folders/networks, boards, checklists, files, wires, 3D star map).

Users often type naive, conversational, "dumb", or everyday phrases when they do NOT remember the official command or entity name.
Examples:
- For "Auto-layout / Расставить красиво": RU ["сделай красиво", "разложить ровно", "прибраться", "навести порядок", "автовыравнивание", "упорядочить"], EN ["make it neat", "tidy up", "clean up layout", "auto arrange", "organize nodes", "fix mess"]
- For "Colors / Цвет": RU ["покрасить", "перекрасить", "поменять цвет", "раскрасить", "сделать цветным"], EN ["paint node", "change color", "recolor", "tint", "highlight color"]
- For "Undo / Отменить": RU ["верни назад", "откати", "ой случайно", "вернуть как было"], EN ["go back", "revert last", "oops undo", "take back", "roll back"]
- For "Board / Доска": RU ["канбан", "вайтборд", "рисовать", "схема", "холст рисования", "стикеры"], EN ["whiteboard", "sketch", "diagram", "drawing", "canvas board", "excalidraw"]

Rules:
- Return ONLY a single valid JSON object mapping each requested `id` to `{"ru": [...], "en": [...]}`.
- Provide 6 to 10 short lowercase phrases (1-3 words each) per language per id.
- Focus on genuinely colloquial, everyday, naive user phrasings, common verbs, synonyms, and typical slang — NOT repeating the exact official title unless needed.
- Keep phrases clean (no punctuation, no profanity, no duplicate strings).
- Include EVERY requested id in the output JSON."""


def generate_batch(base_url: str, label: str, items: list[dict], retries: int = 3) -> dict[str, dict[str, list[str]]]:
    expected_ids = [x["id"] for x in items]
    user_prompt = (
        f"Generate colloquial RU + EN search phrases for these {len(items)} {label} items.\n"
        "Return JSON: { \"<id>\": { \"ru\": [...], \"en\": [...] }, ... }\n\n"
        + json.dumps(items, ensure_ascii=False, indent=2)
    )
    last_err: Exception | None = None
    for attempt in range(1, retries + 1):
        try:
            data = chat_json(base_url, SYSTEM_PROMPT, user_prompt)
            result: dict[str, dict[str, list[str]]] = {}
            missing = []
            for cid in expected_ids:
                entry = data.get(cid)
                if not isinstance(entry, dict):
                    missing.append(cid)
                    continue
                ru = clean_phrases(entry.get("ru"), limit=10)
                en = clean_phrases(entry.get("en"), limit=10)
                if len(ru) < 3 or len(en) < 3:
                    missing.append(cid)
                    continue
                result[cid] = {"ru": ru, "en": en}
            if not missing:
                return result
            # Retry only missing entries if most succeeded
            if result and attempt < retries:
                sub = [x for x in items if x["id"] in missing]
                print(f"  [gen] {label} attempt {attempt}: retrying {len(sub)} missing ids: {missing}", file=sys.stderr, flush=True)
                sub_res = generate_batch(base_url, f"{label}-missing", sub, retries=retries - attempt)
                result.update(sub_res)
                if len(result) == len(expected_ids):
                    return result
            last_err = RuntimeError(f"Missing or sparse entries in {label}: {missing}")
        except Exception as e:
            last_err = e
            print(f"  [gen] {label} attempt {attempt} error: {e}", file=sys.stderr, flush=True)
    raise RuntimeError(f"Failed to generate batch {label}: {last_err}")


def main() -> int:
    ap = argparse.ArgumentParser(description="Generate smart-aliases.generated.json via Qwen4 on station")
    ap.add_argument("--repo", default=".")
    ap.add_argument("--host", default="station")
    ap.add_argument("--remote-port", type=int, default=8080)
    ap.add_argument("--bridge-port", type=int, default=DEFAULT_BRIDGE_PORT)
    ap.add_argument("--profile", choices=["auto", "16gb", "12gb"], default="auto")
    ap.add_argument("--budget", type=int, default=1500)
    ap.add_argument("--batch-size", type=int, default=12)
    args = ap.parse_args()

    repo = Path(args.repo).resolve()
    i18n_path = repo / "packages/i18n/src/index.ts"
    commands_path = repo / "packages/ui/src/workspace/commands.ts"
    out_path = repo / "packages/ui/src/workspace/smart-aliases.generated.json"

    ru_map, en_map = parse_i18n_catalogs(i18n_path)
    commands = parse_commands(commands_path, ru_map, en_map)
    print(f"[gen-smart-aliases] Parsed {len(commands)} commands and {len(ENTITY_KINDS)} entity kinds", file=sys.stderr, flush=True)

    bridge_proc = None
    try:
        base_url, bridge_proc = ensure_bridge(
            args.host, args.remote_port, args.bridge_port, args.profile, args.budget
        )
        t0 = time.monotonic()

        print("[gen-smart-aliases] Generating entity kind phrases...", file=sys.stderr, flush=True)
        kinds_dict = generate_batch(base_url, "entity-kinds", ENTITY_KINDS)

        commands_dict: dict[str, dict[str, list[str]]] = {}
        bs = max(4, args.batch_size)
        for i in range(0, len(commands), bs):
            chunk = commands[i : i + bs]
            idx = i // bs + 1
            total = (len(commands) + bs - 1) // bs
            print(f"[gen-smart-aliases] Generating command batch {idx}/{total} ({len(chunk)} cmds)...", file=sys.stderr, flush=True)
            part = generate_batch(base_url, f"commands-{idx}/{total}", chunk)
            commands_dict.update(part)
        drop_taken(commands_dict, commands)

        output = {
            "version": 1,
            "generator": "scripts/ai/gen-smart-aliases.py (Qwen4-35B-A3B build-time)",
            "kinds": {k: kinds_dict[k] for k in sorted(kinds_dict)},
            "commands": {k: commands_dict[k] for k in sorted(commands_dict)},
        }
        out_path.write_text(json.dumps(output, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        dt = time.monotonic() - t0
        ru_cnt = sum(len(v["ru"]) for v in output["commands"].values()) + sum(len(v["ru"]) for v in output["kinds"].values())
        en_cnt = sum(len(v["en"]) for v in output["commands"].values()) + sum(len(v["en"]) for v in output["kinds"].values())
        print(
            f"[gen-smart-aliases] DONE in {dt:.1f}s -> {out_path} "
            f"({len(output['commands'])} commands, {len(output['kinds'])} kinds, {ru_cnt} RU + {en_cnt} EN phrases)",
            file=sys.stderr,
            flush=True,
        )
        return 0
    finally:
        if bridge_proc is not None:
            bridge_proc.terminate()
            try:
                bridge_proc.wait(timeout=3)
            except Exception:
                bridge_proc.kill()


if __name__ == "__main__":
    sys.exit(main())
