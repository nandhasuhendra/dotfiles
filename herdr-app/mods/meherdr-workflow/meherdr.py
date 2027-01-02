#!/usr/bin/env python3
"""Meherdr workflow helper.

Small, dependency-free (Python 3.8+) companion for the Meherdr Workflow mod.

Subcommands:
  doc <path> [--mode preview|raw] [--cwd DIR]
      Open a Markdown file in Meherdr's Docs panel.

  setup [--reset]
      Detect installed agent harnesses and initialize ~/.cache/meherdr/workers.json
      with editable role presets (light / medium / heavy).

  recommend [--weight light|medium|heavy] [--agent ID]
      Recommend an installed agent, model, and effort based on local setup and
      cached quota/limits (e.g. antigravity-limits-v1.json).

  spawn --task TEXT [--agent ID] [--model M] [--effort E]
        [--weight light|medium|heavy] [--name NAME] [--cwd DIR]
        [--parent TERM] [--no-notify]
      Launch a fresh worker conversation via `hc run --bg` with recorded
      agent/model/effort metadata so the Activity dock can display it.

  ls [--all]
      List tracked workers merged with live `hc ls --json` status.

  read <terminal> [--lines N]
      Read the tail of a worker terminal via `hc read`.

  send <terminal> <text>
      Send follow-up instructions to a worker via `hc send`.

  close <terminal>
      Terminate and remove a finished worker via `hc kill` / `hc rm`.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HARNESS_SPECS = [
    {
        "id": "agy",
        "label": "agy",
        "bin": "agy",
        "model_flag": "--model",
        "effort_flag": "--effort",
        "efforts": ["low", "medium", "high"],
    },
    {
        "id": "opencode",
        "label": "opencode",
        "bin": "opencode",
        "model_flag": None,
        "effort_flag": None,
        "efforts": [],
    },
    {
        "id": "omp",
        "label": "oh-my-pi",
        "bin": "omp",
        "model_flag": "--model",
        "effort_flag": "--thinking",
        "efforts": ["off", "minimal", "low", "medium", "high", "xhigh", "max", "auto"],
    },
    {
        "id": "codex",
        "label": "codex",
        "bin": "codex",
        "model_flag": "--model",
        "effort_flag": "-c",
        "effort_fmt": "model_reasoning_effort={v}",
        "efforts": ["low", "medium", "high"],
    },
    {
        "id": "claude",
        "label": "claude",
        "bin": "claude",
        "model_flag": "--model",
        "effort_flag": None,
        "efforts": [],
    },
]

ALIASES = {
    "antigravity": "agy",
    "agy": "agy",
    "oc": "opencode",
    "opencode": "opencode",
    "oh-my-pi": "omp",
    "omp": "omp",
    "pi": "omp",
    "codex": "codex",
    "claude": "claude",
    "claude-code": "claude",
}

EXTRA_BINS = [
    ".local/bin",
    ".opencode/bin",
    ".nodenv/shims",
    ".bun/bin",
    ".npm-global/bin",
    ".nvm/current/bin",
    "/opt/homebrew/bin",
    "/usr/local/bin",
]

DEFAULT_CONFIG = {
    "version": 1,
    "priority": ["omp", "opencode", "agy", "codex", "claude"],
    "weights": {
        "light": {"effort": "low", "preferred": ["omp", "opencode", "agy", "codex", "claude"]},
        "medium": {"effort": "medium", "preferred": ["omp", "agy", "codex", "opencode", "claude"]},
        "heavy": {"effort": "high", "preferred": ["agy", "omp", "codex", "claude", "opencode"]},
    },
    "defaults": {
        "agy": {"model": "", "effort": "medium"},
        "opencode": {"model": "", "effort": ""},
        "omp": {"model": "", "effort": "auto"},
        "codex": {"model": "", "effort": "medium"},
        "claude": {"model": "", "effort": ""},
    },
}


def cache_root() -> Path:
    if os.name == "nt":
        return Path.home() / "AppData" / "Local" / "meherdr"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Caches" / "meherdr"
    return Path.home() / ".cache" / "meherdr"


def config_path() -> Path:
    return cache_root() / "workers.json"


def state_path() -> Path:
    return cache_root() / "workers-state.json"


def now_ms() -> int:
    return int(time.time() * 1000)


def fail(msg: str, code: int = 1):
    print(json.dumps({"ok": False, "error": msg}))
    raise SystemExit(code)


def atomic_write_json(target: Path, data: dict) -> Path:
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{target.name}-", suffix=".tmp", dir=str(target.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=2)
            fh.write("\n")
        os.replace(tmp, target)
    finally:
        try:
            if os.path.exists(tmp):
                os.unlink(tmp)
        except OSError:
            pass
    return target


def read_json(path: Path, default):
    if not path.exists():
        return default
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except Exception:
        return default


def enriched_path() -> str:
    home = Path.home()
    parts = []
    for entry in EXTRA_BINS:
        p = Path(entry) if entry.startswith("/") else home / entry
        if p.is_dir():
            parts.append(str(p))
    cur = os.environ.get("PATH", "")
    if cur:
        parts.append(cur)
    return os.pathsep.join(parts)


def find_bin(name: str) -> str | None:
    path = shutil.which(name, path=enriched_path())
    if not path:
        return None
    p = Path(path)
    if p.exists() and os.access(str(p), os.X_OK):
        return str(p)
    return None


def spec_by_id(agent_id: str | None) -> dict | None:
    if not agent_id:
        return None
    key = ALIASES.get(str(agent_id).strip().lower())
    if not key:
        return None
    for s in HARNESS_SPECS:
        if s["id"] == key:
            return s
    return None


def detect_harnesses() -> dict:
    out = {}
    for s in HARNESS_SPECS:
        bp = find_bin(s["bin"])
        out[s["id"]] = {
            "id": s["id"],
            "label": s["label"],
            "bin": s["bin"],
            "installed": bool(bp),
            "path": bp,
            "supports_model": bool(s.get("model_flag")),
            "supports_effort": bool(s.get("effort_flag")),
            "efforts": s.get("efforts", []),
        }
    return out


def read_agy_limits() -> dict | None:
    p = cache_root() / "antigravity-limits-v1.json"
    data = read_json(p, None)
    if not isinstance(data, dict):
        return None
    limits = data.get("limits") or []
    summary = {}
    for item in limits:
        if not isinstance(item, dict) or item.get("disabled"):
            continue
        lid = item.get("id")
        if lid:
            summary[lid] = {
                "label": item.get("label"),
                "pct": item.get("pct"),
                "reset": item.get("reset"),
            }
    return summary or None


def load_config() -> dict:
    cfg = read_json(config_path(), None)
    if isinstance(cfg, dict) and cfg.get("weights"):
        return cfg
    return json.loads(json.dumps(DEFAULT_CONFIG))


def load_state() -> dict:
    st = read_json(state_path(), None)
    if isinstance(st, dict) and isinstance(st.get("workers"), dict):
        return st
    return {"version": 1, "updated_at": now_ms(), "workers": {}}


def save_state(st: dict) -> None:
    st["updated_at"] = now_ms()
    atomic_write_json(state_path(), st)


def recommend(weight: str = "medium", agent_override: str | None = None) -> dict:
    weight = weight if weight in ("light", "medium", "heavy") else "medium"
    cfg = load_config()
    harnesses = detect_harnesses()
    agy_limits = read_agy_limits()
    agy_pct = None
    if agy_limits:
        # Consider highest active gemini usage pct as constraint signal
        vals = [
            float(v["pct"])
            for k, v in agy_limits.items()
            if k.startswith("gemini") and isinstance(v.get("pct"), (int, float))
        ]
        if vals:
            agy_pct = max(vals)
    agy_critical = agy_pct is not None and agy_pct >= 85.0

    wcfg = (cfg.get("weights") or {}).get(weight) or {}
    target_effort = wcfg.get("effort") or {"light": "low", "medium": "medium", "heavy": "high"}[weight]
    order = wcfg.get("preferred") or cfg.get("priority") or [s["id"] for s in HARNESS_SPECS]
    defaults = cfg.get("defaults") or {}

    chosen = None
    reason = ""
    if agent_override:
        sp = spec_by_id(agent_override)
        if not sp:
            fail(f"unknown agent: {agent_override}")
        info = harnesses.get(sp["id"])
        if not info or not info["installed"]:
            fail(f"agent not installed: {sp['id']}")
        chosen = sp["id"]
        reason = f"requested agent {chosen}"
    else:
        for aid in order:
            info = harnesses.get(aid)
            if not info or not info["installed"]:
                continue
            if aid == "agy" and agy_critical:
                continue
            chosen = aid
            reason = f"weight={weight}, priority match ({aid})"
            break
        if not chosen:
            for aid in order:
                info = harnesses.get(aid)
                if info and info["installed"]:
                    chosen = aid
                    reason = f"fallback to installed {aid} (agy limits critical: {agy_pct}%)"
                    break

    if not chosen:
        fail("no supported agent harness found on PATH")

    sp = spec_by_id(chosen)
    d = defaults.get(chosen) or {}
    model = str(d.get("model") or "").strip()
    effort = ""
    if sp.get("effort_flag"):
        cand = str(target_effort or d.get("effort") or "").strip()
        allowed = sp.get("efforts") or []
        if cand and (not allowed or cand in allowed):
            effort = cand
        elif d.get("effort"):
            effort = str(d["effort"])

    note = None
    if chosen == "agy" and agy_pct is not None and agy_pct >= 80.0:
        note = f"agy Gemini quota high ({agy_pct:.1f}%)"
    elif agy_critical and not agent_override:
        note = f"skipped agy because Gemini quota is {agy_pct:.1f}%"

    return {
        "agent": chosen,
        "label": sp["label"],
        "path": harnesses[chosen]["path"],
        "weight": weight,
        "model": model or None,
        "effort": effort or None,
        "reason": reason,
        "note": note,
        "limits": {"agy": agy_limits} if agy_limits else None,
        "installed": [k for k, v in harnesses.items() if v["installed"]],
    }


def slugify(text: str, limit: int = 24) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", str(text or "").lower()).strip("-")
    if not s:
        s = "worker"
    return s[:limit].strip("-") or "worker"


def derive_title(text: str) -> str:
    words = str(text or "").strip().split()
    if not words:
        return "Worker"
    t = " ".join(words[:6])
    return t[:44] + "…" if len(t) > 45 else t


def build_argv(spec: dict, bin_path: str, model: str | None, effort: str | None) -> list[str]:
    argv = [bin_path]
    if model and spec.get("model_flag"):
        argv.extend([spec["model_flag"], model])
    if effort and spec.get("effort_flag"):
        efmt = spec.get("effort_fmt")
        if efmt:
            argv.extend([spec["effort_flag"], efmt.format(v=effort)])
        else:
            argv.extend([spec["effort_flag"], effort])
    return argv


def hc_bin() -> str:
    p = find_bin("hc")
    if not p:
        fail("hc binary not found on PATH")
    return p


def hc_ls() -> dict[str, dict]:
    try:
        r = subprocess.run([hc_bin(), "ls", "--all", "--json"], capture_output=True, text=True, timeout=10)
        if r.returncode != 0:
            return {}
        data = json.loads(r.stdout or "{}")
        items = data.get("terminals") or []
        return {str(it.get("address")): it for it in items if isinstance(it, dict) and it.get("address")}
    except Exception:
        return {}


def cmd_doc(args) -> int:
    raw = str(args.path or "").strip()
    if not raw:
        fail("doc needs a markdown file path")
    target = Path(raw).expanduser()
    if not target.is_absolute():
        target = Path(args.cwd or os.getcwd()).expanduser() / target
    target = target.resolve()
    if not target.exists():
        fail(f"file not found: {target}")
    if target.is_dir():
        fail(f"path is a directory, not a file: {target}")
    cwd = Path(args.cwd).expanduser().resolve() if args.cwd else target.parent
    mode = "raw" if args.mode == "raw" else "preview"
    req = {
        "file": str(target),
        "cwd": str(cwd),
        "mode": mode,
        "ts": now_ms(),
    }
    path = atomic_write_json(cache_root() / "doc-request.json", req)
    print(json.dumps({"ok": True, "action": "doc", "request": req, "request_file": str(path)}))
    return 0


def cmd_setup(args) -> int:
    cp = config_path()
    created = False
    if args.reset or not cp.exists():
        atomic_write_json(cp, DEFAULT_CONFIG)
        created = True
    cfg = load_config()
    harnesses = detect_harnesses()
    print(json.dumps({
        "ok": True,
        "config_path": str(cp),
        "created": created,
        "installed": harnesses,
        "config": cfg,
    }, indent=2))
    return 0


def cmd_recommend(args) -> int:
    rec = recommend(weight=args.weight, agent_override=args.agent)
    print(json.dumps({"ok": True, **rec}, indent=2))
    return 0


def cmd_spawn(args) -> int:
    task = str(args.task or "").strip()
    if not task:
        fail("spawn needs --task")
    rec = recommend(weight=args.weight, agent_override=args.agent)
    spec = spec_by_id(rec["agent"])
    model = str(args.model).strip() if args.model is not None else (rec.get("model") or "")
    effort = str(args.effort).strip() if args.effort is not None else (rec.get("effort") or "")
    if model and not spec.get("model_flag"):
        model = ""
    if effort and not spec.get("effort_flag"):
        effort = ""

    cwd = str(Path(args.cwd or os.getcwd()).expanduser().resolve())
    if not Path(cwd).is_dir():
        fail(f"cwd does not exist: {cwd}")

    title = str(args.name or "").strip() or derive_title(task)
    slug = f"w-{slugify(args.name or title, 20)}-{str(now_ms())[-4:]}"
    argv = build_argv(spec, rec["path"], model or None, effort or None)

    hc_cmd = [
        hc_bin(), "run", "--bg", "--json",
        "--name", slug,
        "--cwd", cwd,
        "--label", "meherdr.worker=1",
        "--label", f"meherdr.agent={spec['id']}",
        "--label", f"meherdr.weight={args.weight}",
    ]
    if model:
        hc_cmd.extend(["--label", f"meherdr.model={model}"])
    if effort:
        hc_cmd.extend(["--label", f"meherdr.effort={effort}"])
    if args.parent:
        hc_cmd.extend(["--parent", str(args.parent)])
    if args.no_notify:
        hc_cmd.append("--no-notify")
    hc_cmd.extend(argv)

    r = subprocess.run(hc_cmd, capture_output=True, text=True, timeout=20)
    if r.returncode != 0:
        fail(f"hc run failed: {(r.stderr or r.stdout).strip()[:300]}")

    try:
        info = json.loads(r.stdout or "{}")
    except Exception:
        info = {}
    addr = info.get("address") or info.get("terminal") or info.get("id")
    if not addr:
        fail(f"could not determine terminal address from hc run output: {r.stdout[:200]}")

    # Record worker metadata right away so the Activity dock displays agent/model/effort.
    st = load_state()
    entry = {
        "terminal": str(addr),
        "name": slug,
        "title": title,
        "agent": spec["id"],
        "label": spec["label"],
        "model": model or None,
        "effort": effort or None,
        "weight": args.weight,
        "cwd": cwd,
        "parent": args.parent or os.environ.get("HERDR_TERMINAL") or None,
        "task_preview": task[:180],
        "state": "live",
        "created_at": now_ms(),
        "recommendation_note": rec.get("note"),
    }
    st["workers"][str(addr)] = entry
    save_state(st)

    # Give interactive TUI a brief moment to boot, then deliver the brief.
    sent = False
    send_error = None
    time.sleep(1.5)
    sr = subprocess.run([hc_bin(), "send", str(addr), task], capture_output=True, text=True, timeout=20)
    if sr.returncode == 0:
        sent = True
    else:
        send_error = (sr.stderr or sr.stdout).strip()[:200]

    print(json.dumps({
        "ok": True,
        "action": "spawn",
        "worker": entry,
        "sent": sent,
        "send_error": send_error,
        "argv": argv,
    }, indent=2))
    return 0


def cmd_ls(args) -> int:
    st = load_state()
    live = hc_ls()
    out = []
    changed = False
    for addr, meta in list(st["workers"].items()):
        t = live.get(addr)
        if t:
            meta["state"] = t.get("state") or "live"
            meta["status"] = t.get("status")
            meta["turn"] = t.get("turn")
            meta["where"] = t.get("where")
        else:
            if meta.get("state") != "closed":
                meta["state"] = "closed"
                changed = True
        if args.all or meta.get("state") == "live":
            out.append(meta)
    if changed:
        save_state(st)
    out.sort(key=lambda x: x.get("created_at") or 0, reverse=True)
    print(json.dumps({"ok": True, "workers": out, "count": len(out)}, indent=2))
    return 0


def cmd_read(args) -> int:
    r = subprocess.run([hc_bin(), "read", str(args.terminal)], capture_output=True, text=True, timeout=15)
    if r.returncode != 0:
        fail(f"hc read failed: {(r.stderr or r.stdout).strip()[:300]}")
    lines = (r.stdout or "").splitlines()
    n = max(1, int(args.lines or 60))
    tail = "\n".join(lines[-n:])
    print(json.dumps({"ok": True, "terminal": str(args.terminal), "lines": min(len(lines), n), "output": tail}))
    return 0


def cmd_send(args) -> int:
    r = subprocess.run([hc_bin(), "send", str(args.terminal), str(args.text)], capture_output=True, text=True, timeout=20)
    if r.returncode != 0:
        fail(f"hc send failed: {(r.stderr or r.stdout).strip()[:300]}")
    print(json.dumps({"ok": True, "terminal": str(args.terminal)}))
    return 0


def cmd_close(args) -> int:
    addr = str(args.terminal)
    subprocess.run([hc_bin(), "kill", addr], capture_output=True, text=True, timeout=10)
    subprocess.run([hc_bin(), "rm", addr], capture_output=True, text=True, timeout=10)
    st = load_state()
    if addr in st["workers"]:
        st["workers"][addr]["state"] = "closed"
        st["workers"][addr]["closed_at"] = now_ms()
        save_state(st)
    print(json.dumps({"ok": True, "terminal": addr, "state": "closed"}))
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="meherdr.py", description="Meherdr workflow helper")
    sub = parser.add_subparsers(dest="cmd", required=True)

    doc = sub.add_parser("doc", help="open a Markdown file in the Docs panel")
    doc.add_argument("path", help="Markdown file path (absolute, or relative to --cwd)")
    doc.add_argument("--mode", choices=("preview", "raw"), default="preview")
    doc.add_argument("--cwd", default=None, help="base folder for relative paths")
    doc.set_defaults(func=cmd_doc)

    setup = sub.add_parser("setup", help="detect installed harnesses and initialize workers.json")
    setup.add_argument("--reset", action="store_true", help="overwrite workers.json with defaults")
    setup.set_defaults(func=cmd_setup)

    rec = sub.add_parser("recommend", help="recommend agent/model/effort for a task weight")
    rec.add_argument("--weight", choices=("light", "medium", "heavy"), default="medium")
    rec.add_argument("--agent", default=None, help="override agent id (agy, opencode, omp, codex, claude)")
    rec.set_defaults(func=cmd_recommend)

    sp = sub.add_parser("spawn", help="spawn a fresh worker conversation via hc run --bg")
    sp.add_argument("--task", required=True, help="brief task prompt to send to the worker")
    sp.add_argument("--agent", default=None, help="override agent id")
    sp.add_argument("--model", default=None, help="override model")
    sp.add_argument("--effort", default=None, help="override effort/thinking")
    sp.add_argument("--weight", choices=("light", "medium", "heavy"), default="medium")
    sp.add_argument("--name", default=None, help="short worker label/title")
    sp.add_argument("--cwd", default=None, help="working directory for the worker")
    sp.add_argument("--parent", default=None, help="parent terminal address")
    sp.add_argument("--no-notify", action="store_true", help="do not notify parent on exit")
    sp.set_defaults(func=cmd_spawn)

    ls = sub.add_parser("ls", help="list tracked workers")
    ls.add_argument("--all", action="store_true", help="include closed workers")
    ls.set_defaults(func=cmd_ls)

    rd = sub.add_parser("read", help="read tail output of a worker")
    rd.add_argument("terminal", help="worker terminal address (e.g. t7k)")
    rd.add_argument("--lines", type=int, default=60)
    rd.set_defaults(func=cmd_read)

    sn = sub.add_parser("send", help="send follow-up text to a worker")
    sn.add_argument("terminal", help="worker terminal address")
    sn.add_argument("text", help="message text")
    sn.set_defaults(func=cmd_send)

    cl = sub.add_parser("close", help="kill and remove a worker")
    cl.add_argument("terminal", help="worker terminal address")
    cl.set_defaults(func=cmd_close)

    return parser


def main(argv=None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args) or 0)
    except SystemExit:
        raise
    except Exception as exc:  # pragma: no cover - defensive
        fail(str(exc))


if __name__ == "__main__":
    raise SystemExit(main())
