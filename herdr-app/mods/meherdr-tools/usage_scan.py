"""Local, cross-platform usage scan for Meherdr (standalone).

Reads directly from local harness stores:
- OpenCode SQLite DB (tokens, cost, models, daily series)
- Codex session JSONL logs (tokens, models, daily series)
- Antigravity conversation SQLite DBs (tokens, models, daily series, estimated cost)
"""
import glob
import json
import os
import re
import sqlite3
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path

HOME = os.path.expanduser("~")


def find_opencode_db():
    cands = []
    xdg = os.environ.get("XDG_DATA_HOME")
    if xdg:
        cands.append(os.path.join(xdg, "opencode", "opencode.db"))
    cands.append(os.path.join(HOME, ".local", "share", "opencode", "opencode.db"))
    cands.append(os.path.join(HOME, "Library", "Application Support", "opencode", "opencode.db"))
    for envk in ("LOCALAPPDATA", "APPDATA"):
        v = os.environ.get(envk)
        if v:
            cands.append(os.path.join(v, "opencode", "opencode.db"))
    for c in cands:
        if c and os.path.exists(c):
            return c
    return None


# ---------------------------------------------------------------------------
# Antigravity conversation DB reader
#
# Antigravity stores generation metadata as protobuf BLOBs in SQLite:
#   gen_metadata.data    -> one usage record per generation
#   steps.metadata       -> usage records for steps (retries, step totals)
# We decode only the fields needed for token accounting. Some records are
# duplicated across retry/step metadata; records sharing an Antigravity
# message id are merged by taking the maximum of each token category, matching
# Antigravity's own accounting.
# ---------------------------------------------------------------------------

S_GEN = {1}
S_GEN_INNER = {3, 4, 9, 17, 19, 21}
S_STEP = {1, 8, 9, 24, 28}
S_STEP_INNER = {1, 8, 12}
S_USAGE = {1, 2, 3, 4, 5, 7, 9, 10, 11, 12}
S_RETRY = {2}
S_TRAJ_NESTED = {4}
S_TS = {1, 2}
S_TRAJ = {2}

# Fallback model names for numeric ids found in older databases.
AGY_MODEL_IDS = {
    246: "gemini-2.5-pro", 312: "gemini-2.5-flash", 313: "gemini-2.5-flash-thinking",
    329: "gemini-2.5-flash-thinking", 330: "gemini-2.5-flash-lite",
    281: "claude-sonnet-4", 282: "claude-sonnet-4", 290: "claude-opus-4",
    291: "claude-opus-4", 333: "claude-sonnet-4-5", 334: "claude-sonnet-4-5",
    340: "claude-haiku-4-5", 341: "claude-haiku-4-5", 342: "gpt-oss-120b-medium",
    1026: "claude-opus-4-6", 1035: "claude-sonnet-4-6", 1016: "gemini-3.1-pro",
    1036: "gemini-3.1-pro", 1037: "gemini-3.1-pro", 1018: "gemini-3-flash-preview",
    1084: "gemini-3-flash-preview", 1047: "gemini-3-flash-preview",
    1020: "gemini-3.5-flash-medium", 1021: "gemini-3.1-flash-image",
    1050: "gemini-3.1-flash-lite", 1071: "gemini-3.6-flash-high",
    1072: "gemini-3.6-flash-medium", 1073: "gemini-3.6-flash-low",
    1132: "gemini-3.5-flash-high", 1133: "gemini-3.5-flash-high",
    1187: "gemini-3.5-flash-extra-low", 1196: "gemini-3.6-flash", 1266: "gemini-3.6-flash",
    1298: "gemini-3.7-flash-high", 1299: "gemini-3.7-flash-medium",
    1300: "gemini-3.7-flash-low", 1301: "gemini-3.7-flash-tiered",
    1318: "gemini-3.8-flash-high", 1319: "gemini-3.8-flash-medium",
    1320: "gemini-3.8-flash-low", 1322: "gemini-3.8-flash-tiered",
    1402: "claude-opus-5-5", 1417: "gemini-4-argon", 1418: "gemini-4-argon",
    1419: "gemini-4-argon", 1427: "gemini-4-carbon", 1437: "gemini-4-carbon",
    1525: "gemini-4-hydrogen", 1526: "gemini-4-hydrogen", 1527: "gemini-4-hydrogen",
    1532: "gemini-4-neon", 1533: "gemini-4-neon", 1537: "gemini-pro-orchestrator-neon",
    1667: "gemini-pro-orchestrator", 1669: "gemini-4-hydrogen-orchestrator",
    1681: "gemini-pro-orchestrator-argon",
}

# Estimated USD per token (uncached input, cached input, output). These are
# public list rates for the model families Antigravity exposes. Unknown
# models stay unpriced (cost 0, priced=false) rather than inventing a price.
AGY_RATES = (
    ("gemini-4-neon", 3e-6, 0.15e-6, 15e-6),
    ("gemini-4-hydrogen", 1.5e-6, 0.075e-6, 7.5e-6),
    ("gemini-4-helium", 1.5e-6, 0.075e-6, 7.5e-6),
    ("claude-sonnet-5-5", 2e-6, 0.1e-6, 10e-6),
    ("claude-opus-5-5", 4e-6, 0.2e-6, 20e-6),
)
AGY_UNPRICED = (0.0, 0.0, 0.0)


def agy_rates(model):
    for prefix, rin, rcache, rout in AGY_RATES:
        if model.startswith(prefix):
            return rin, rcache, rout
    return AGY_UNPRICED


def agy_rate_model(model):
    """Collapse effort/tier suffixes the same way Antigravity's model map does."""
    if model.startswith("gemini-") and re.search(r"-[bh]$", model):
        short = model[:-2]
    else:
        short = re.sub(
            r"-(?:extra-low|low|medium|high|tiered|control|thinking|agent|orchestrator|trial|n|r)$",
            "", model,
        )
    if re.match(r"^gemini-3-flash-(?:agent(?:-[ab])?|[ab])$", model):
        return "gemini-3.5-flash"
    if model == "gemini-3.7-flash-safety-le":
        return "gemini-3.7-flash"
    if model == "gemini-pro-orchestrator-neon":
        return "gemini-4-neon"
    if model in ("gemini-pro-orchestrator-argon", "gemini-pro-orchestrator-g1-pro"):
        return "gemini-4-argon"
    if model == "gemini-pro-orchestrator":
        return "gemini-4-carbon"
    if short == "gemini-3-flash":
        return "gemini-3-flash-preview"
    return short


def _model_name(value):
    if not value:
        return ""
    text = value.lower()
    text = re.sub(r"\s*\(([^)]*)\)\s*$", r"-\1", text)
    text = re.sub(r"\s+", "-", text)
    if text.startswith("claude-"):
        text = re.sub(r"^claude-(\d+(?:\.\d+)?)-(sonnet|opus|haiku)", r"claude-\2-\1", text)
        text = text.replace(".", "-")
    return text


def _is_concrete_model(model):
    return bool(re.match(r"^(?:gemini-\d|claude-(?:sonnet|opus|haiku)-\d|gpt-)", model)) and not bool(
        re.match(r"^gemini-3-flash-(?:agent(?:-[ab])?|[ab])$", model)
    )


def _fields(data, allow=None):
    """Minimal protobuf wire decoder returning {field_number: [values]}."""
    n = 0
    out = {}
    size = len(data)

    def varint():
        nonlocal n
        if n >= size:
            raise ValueError("varint eof")
        b = data[n]
        n += 1
        if b < 128:
            return b
        value = b & 127
        shift = 7
        while True:
            if n >= size:
                raise ValueError("varint eof")
            b = data[n]
            n += 1
            value |= (b & 127) << shift
            if b < 128:
                return value
            shift += 7
            if shift > 63:
                raise ValueError("varint too long")

    while n < size:
        key = varint()
        field = key >> 3
        wire = key & 7
        if field == 0:
            raise ValueError("field 0")
        if wire == 0:
            value = varint()
            if allow is None or field in allow:
                out.setdefault(field, []).append(value)
        elif wire in (1, 5, 2):
            if wire == 2:
                length = varint()
            elif wire == 1:
                length = 8
            else:
                length = 4
            if length > size - n:
                raise ValueError("truncated field")
            start = n
            n += length
            if allow is None or field in allow:
                out.setdefault(field, []).append(data[start:n])
        else:
            raise ValueError("unsupported wire type")
    return out


def _number_at(m, key):
    values = m.get(key)
    if values and isinstance(values[0], int):
        return values[0]
    return 0


def _bytes_at(m, key):
    values = m.get(key)
    if values and isinstance(values[0], (bytes, bytearray)):
        return values[0]
    return None


def _nested(m, key, allow=None):
    raw = _bytes_at(m, key)
    if raw is None:
        return {}
    return _fields(raw, allow)


def _text_at(m, key):
    raw = _bytes_at(m, key)
    if raw is None:
        return ""
    return bytes(raw).decode("utf-8").strip()


def _timestamp(m):
    seconds = _number_at(m, 1)
    if seconds > 0:
        return seconds * 1000 + _number_at(m, 2) // 1000000
    return None


def _metadata(data, is_step):
    top = _fields(data, S_STEP if is_step else S_GEN)
    if not is_step and _bytes_at(top, 1) is None:
        raise ValueError("missing generation metadata")
    body = top if is_step else _nested(top, 1, S_GEN_INNER)
    model_info = _nested(body, 24, S_STEP_INNER) if is_step else body
    raw_usage = _bytes_at(body, 9 if is_step else 4)
    first = _fields(raw_usage, S_USAGE) if raw_usage is not None else None
    usages = [first] if first is not None else []
    for retry in body.get(28 if is_step else 17) or []:
        if not isinstance(retry, (bytes, bytearray)):
            raise ValueError("bad retry metadata")
        candidate = _bytes_at(_fields(retry, S_RETRY), 2)
        if candidate is not None:
            usages.append(_fields(candidate, S_USAGE))
    names = [
        _model_name(_text_at(model_info, 12 if is_step else 19)),
        _model_name(_text_at(model_info, 8 if is_step else 21)),
    ]
    model = next((x for x in names if _is_concrete_model(x)), "")
    if not model:
        model = next((x for x in names if x and not x.startswith(("model_", "model-"))), "")
    model_id = _number_at(model_info, 1 if is_step else 3)
    if not model_id and first is not None:
        model_id = _number_at(first, 1)
    if is_step:
        ts = _timestamp(_nested(body, 8, S_TS))
        if ts is None:
            ts = _timestamp(_nested(body, 1, S_TS))
    else:
        ts = _timestamp(_nested(_nested(body, 9, S_TRAJ_NESTED), 4, S_TS))
    return {"model": model, "modelId": model_id, "timestampMs": ts, "usages": usages}


def _read_agy_db(path, session_id, mtime_ms):
    con = None
    try:
        con = sqlite3.connect(Path(path).as_uri() + "?mode=ro", uri=True, timeout=0.2)
        tables = set(r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'"))
        if "gen_metadata" not in tables and "steps" not in tables:
            return None

        def read_rows(table, column, is_step):
            rows = []
            sql = (
                "SELECT idx, %s FROM %s WHERE typeof(%s)='blob' AND length(%s) > 0 ORDER BY rowid"
                % (column, table, column, column)
            )
            try:
                for idx, blob in con.execute(sql):
                    if not isinstance(blob, (bytes, bytearray)):
                        continue
                    if not isinstance(idx, int):
                        continue
                    try:
                        rows.append((idx, _metadata(bytes(blob), is_step)))
                    except Exception:
                        pass
            except Exception:
                pass
            rows.sort(key=lambda item: item[0])
            return rows

        gens = read_rows("gen_metadata", "data", False) if "gen_metadata" in tables else []
        traj_ts = None
        if "trajectory_metadata_blob" in tables:
            try:
                for (blob,) in con.execute("SELECT data FROM trajectory_metadata_blob"):
                    if traj_ts is None and isinstance(blob, (bytes, bytearray)):
                        traj_ts = _timestamp(_nested(_fields(bytes(blob), S_TRAJ), 2, S_TS))
            except Exception:
                pass
        steps = read_rows("steps", "metadata", True) if "steps" in tables else []

        models = {}
        for _, entry in gens + steps:
            if entry["modelId"] > 0 and _is_concrete_model(entry["model"]):
                mid, name = entry["modelId"], entry["model"]
                if mid not in models:
                    models[mid] = name
                elif models[mid] != name and (
                    models[mid] is None or agy_rate_model(models[mid]) != agy_rate_model(name)
                ):
                    models[mid] = None

        candidates = []
        step_map = dict(steps)
        for source, entries in (("step", steps), ("generation", gens)):
            for idx, entry in entries:
                for usage_index, usage in enumerate(entry["usages"]):
                    if usage is None:
                        continue
                    model_id = _number_at(usage, 1) or entry["modelId"]
                    step_entry = step_map.get(idx) if source == "step" else None

                    def matches(other):
                        return other is not None and (model_id == 0 or other["modelId"] == model_id)

                    model = entry["model"] if (matches(entry) and entry["model"]) else (
                        step_entry["model"] if (step_entry is not None and matches(step_entry)) else ""
                    )
                    output_tokens = max(_number_at(usage, 3), _number_at(usage, 9) + _number_at(usage, 10))
                    totals = {
                        "u": _number_at(usage, 2),
                        "c": _number_at(usage, 5),
                        "cc": _number_at(usage, 4),
                        "o": output_tokens,
                        "r": min(output_tokens, _number_at(usage, 9)),
                    }
                    if totals["u"] + totals["c"] + totals["cc"] + totals["o"] == 0:
                        continue
                    keys = []
                    for field in (11, 12, 7):
                        text = _text_at(usage, field)
                        if text:
                            keys.append("antigravity:%d:%s" % (field, text))
                    ts = entry["timestampMs"]
                    ts_quality = 2
                    if ts is None:
                        if traj_ts is not None:
                            ts, ts_quality = traj_ts, 1
                        else:
                            ts, ts_quality = mtime_ms, 0
                    candidates.append({
                        "record": {
                            "provider": "antigravity",
                            "sessionId": session_id,
                            "timestampMs": ts,
                            "model": model,
                            "totals": totals,
                            "dedupeKey": keys[0] if keys else "antigravity:%s:%s:%s:%s" % (
                                session_id, source, idx, usage_index
                            ),
                        },
                        "modelId": model_id,
                        "modelQuality": 4 if _is_concrete_model(model) else int(bool(model)),
                        "keys": keys,
                        "timestampQuality": ts_quality,
                    })
        return {"models": models, "candidates": candidates}
    except Exception:
        return None
    finally:
        if con is not None:
            try:
                con.close()
            except Exception:
                pass


def _resolve_agy(all_data):
    """Merge duplicate candidates and apply model-id name resolution."""
    global_models = {}
    for _path, _session, data in all_data:
        if not data.get("candidates"):
            continue
        for mid, name in data["models"].items():
            if mid not in global_models:
                global_models[mid] = name
            elif global_models[mid] != name and (
                global_models[mid] is None or name is None
                or agy_rate_model(global_models[mid]) != agy_rate_model(name)
            ):
                global_models[mid] = None

    nodes = []
    key_map = {}
    file_records = [[] for _ in all_data]

    def find(i):
        while nodes[i]["parent"] != i:
            nodes[i]["parent"] = nodes[nodes[i]["parent"]]["parent"]
            i = nodes[i]["parent"]
        return i

    def merge(a, b):
        left, right = find(a), find(b)
        if left == right:
            return left
        if nodes[left]["size"] < nodes[right]["size"]:
            left, right = right, left
        A, B = nodes[left], nodes[right]
        owner = A if A["owner"] < B["owner"] else B
        model_node = owner if B["modelQuality"] == A["modelQuality"] else (
            B if B["modelQuality"] > A["modelQuality"] else A
        )
        time_node = B if (
            B["timestampQuality"] > A["timestampQuality"]
            or (
                B["timestampQuality"] == A["timestampQuality"]
                and B["record"]["timestampMs"] < A["record"]["timestampMs"]
            )
        ) else A
        tot_a, tot_b = A["record"]["totals"], B["record"]["totals"]
        merged_record = dict(owner["record"])
        merged_record["model"] = model_node["record"]["model"]
        merged_record["timestampMs"] = time_node["record"]["timestampMs"]
        merged_record["totals"] = {key: max(tot_a[key], tot_b[key]) for key in tot_a}
        A["record"] = merged_record
        A["timestampQuality"] = time_node["timestampQuality"]
        A["modelQuality"] = model_node["modelQuality"]
        A["owner"] = owner["owner"]
        A["fileIndex"] = owner["fileIndex"]
        A["size"] += B["size"]
        B["parent"] = left
        return left

    for file_index, (_path, _session, data) in enumerate(all_data):
        for cand in data["candidates"]:
            node_index = len(nodes)
            nodes.append({
                "parent": node_index,
                "size": 1,
                "owner": node_index,
                "fileIndex": file_index,
                "keys": cand["keys"],
                "record": cand["record"],
                "modelId": cand["modelId"],
                "modelQuality": cand["modelQuality"],
                "timestampQuality": cand["timestampQuality"],
            })
            for key in cand["keys"]:
                other = key_map.get(key)
                if other is not None:
                    merge(node_index, other)
                key_map[key] = node_index

    roots_by_file = [[] for _ in all_data]
    for node_index, node in enumerate(nodes):
        if node["parent"] == node_index:
            roots_by_file[node["fileIndex"]].append(node_index)

    for file_index in range(len(all_data)):
        records = []
        for node_index in roots_by_file[file_index]:
            node = nodes[node_index]
            record = dict(node["record"])
            resolved = global_models.get(node["modelId"]) if node["modelId"] in global_models else None
            fallback = AGY_MODEL_IDS.get(node["modelId"]) if resolved is None else None
            name = (
                (record["model"] if node["modelQuality"] == 4 else "")
                or resolved
                or fallback
                or record["model"]
                or (
                    "antigravity-model-%d" % node["modelId"]
                    if node["modelId"] > 0 else "antigravity-unknown"
                )
            )
            record["model"] = name
            record["rateModel"] = agy_rate_model(name)
            records.append(record)
        file_records[file_index] = records
    return file_records


def _agy_cache_path():
    if os.name == "nt":
        base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA") or HOME
        folder = os.path.join(base, "meherdr")
    elif sys.platform == "darwin":
        folder = os.path.join(HOME, "Library", "Caches", "meherdr")
    else:
        base = os.environ.get("XDG_CACHE_HOME") or os.path.join(HOME, ".cache")
        folder = os.path.join(base, "meherdr")
    return os.path.join(folder, "antigravity-usage-v1.json")


def _load_agy_cache(path):
    try:
        with open(path, "r", encoding="utf-8") as handle:
            obj = json.load(handle)
        if isinstance(obj, dict) and obj.get("version") == 1 and isinstance(obj.get("databases"), dict):
            return obj["databases"]
    except Exception:
        pass
    return {}


def _save_agy_cache(path, databases):
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = "%s.tmp-%d" % (path, os.getpid())
        # json.dumps uses the C encoder; json.dump to a stream is pure Python
        # and takes several seconds for the ~20 MB cache on each refresh.
        payload = json.dumps({"version": 1, "databases": databases}, separators=(",", ":"))
        with open(tmp, "w", encoding="utf-8") as handle:
            handle.write(payload)
        os.replace(tmp, path)
    except Exception:
        try:
            if os.path.exists(tmp):
                os.remove(tmp)
        except Exception:
            pass


def _agy_roots():
    roots = []
    env_roots = os.environ.get("ANTIGRAVITY_DATA_DIR", "")
    for part in env_roots.split(","):
        part = part.strip()
        if part:
            roots.append(os.path.expanduser(part))
    for name in ("antigravity", "antigravity-cli", "antigravity-ide", "antigravity-backup"):
        roots.append(os.path.join(HOME, ".gemini", name))
    roots.append(os.path.join(HOME, ".config", "antigravity"))

    resolved = []
    seen = set()
    for root in roots:
        real = os.path.realpath(root)
        conv = os.path.join(real, "conversations")
        target = conv if os.path.isdir(conv) else real
        target = os.path.realpath(target)
        if os.path.isdir(target) and target not in seen:
            seen.add(target)
            resolved.append(target)
    return resolved


def scan_antigravity(cutoff_day):
    """Return per-day/model buckets from native Antigravity conversation DBs."""
    cache_path = _agy_cache_path()
    cache = _load_agy_cache(cache_path)
    next_cache = {}
    changed = False
    all_data = []
    seen_paths = set()

    for root in _agy_roots():
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = sorted(
                d for d in dirnames if not os.path.islink(os.path.join(dirpath, d))
            )
            for filename in sorted(filenames):
                if not filename.endswith(".db"):
                    continue
                path = os.path.join(dirpath, filename)
                if os.path.islink(path):
                    continue
                real = os.path.realpath(path)
                if real in seen_paths:
                    continue
                seen_paths.add(real)
                try:
                    st = os.stat(real)
                except Exception:
                    continue
                wal_fp = ""
                wal_path = real + "-wal"
                if os.path.exists(wal_path):
                    try:
                        wst = os.stat(wal_path)
                        wal_fp = "|%d:%d" % (wst.st_size, wst.st_mtime_ns)
                    except Exception:
                        pass
                fingerprint = "%d:%d%s" % (st.st_size, st.st_mtime_ns, wal_fp)
                cached = cache.get(real)
                if isinstance(cached, dict) and cached.get("fp") == fingerprint and isinstance(cached.get("data"), dict):
                    raw = cached["data"]
                    try:
                        data = {
                            "models": {int(k): v for k, v in (raw.get("models") or {}).items()},
                            "candidates": raw.get("candidates") or [],
                        }
                    except Exception:
                        data = None
                else:
                    data = None
                if data is None:
                    session_id = os.path.basename(real)[:-3]
                    data = _read_agy_db(real, session_id, st.st_mtime * 1000)
                    if data is None:
                        continue
                    changed = True
                if data["candidates"]:
                    next_cache[real] = {
                        "fp": fingerprint,
                        "data": {
                            "models": {str(k): v for k, v in data["models"].items()},
                            "candidates": data["candidates"],
                        },
                    }
                    all_data.append((real, os.path.basename(real)[:-3], data))

    if changed or set(next_cache) != set(cache):
        _save_agy_cache(cache_path, next_cache)

    files = _resolve_agy(all_data)
    groups = {}
    session_totals = {}
    for file_index, file_records in enumerate(files):
        session_totals_for_file = None
        sid = all_data[file_index][1]
        for record in file_records:
            totals = record["totals"]
            tok = sum(int(totals.get(f) or 0) for f in ("u", "c", "cc", "o"))
            if session_totals_for_file is None:
                session_totals_for_file = {"tokens": 0, "cost": 0.0}
            session_totals_for_file["tokens"] += tok
            rin, rcache, rout = agy_rates(record["model"])
            if (rin + rcache + rout) > 0:
                session_totals_for_file["cost"] += (
                    int(totals.get("u") or 0) * rin
                    + int(totals.get("c") or 0) * rcache
                    + int(totals.get("cc") or 0) * rin * 1.25
                    + int(totals.get("o") or 0) * rout
                )
            ts = record.get("timestampMs")
            if not isinstance(ts, (int, float)) or ts <= 0:
                continue
            day = datetime.fromtimestamp(ts / 1000.0).strftime("%Y-%m-%d")
            if day < cutoff_day:
                continue
            key = (day, record["model"])
            group = groups.get(key)
            if group is None:
                group = {"u": 0, "c": 0, "cc": 0, "o": 0, "r": 0, "sessions": set()}
                groups[key] = group
            for field in ("u", "c", "cc", "o", "r"):
                group[field] += int(totals.get(field) or 0)
            group["sessions"].add(record["sessionId"])
        # Backup directories can contain duplicate copies of a conversation DB;
        # keep the largest total for each session id instead of double-counting.
        if session_totals_for_file is not None:
            prev = session_totals.get(sid)
            if prev is None or session_totals_for_file["tokens"] > prev["tokens"]:
                session_totals[sid] = {
                    "tokens": session_totals_for_file["tokens"],
                    "cost": round(session_totals_for_file["cost"], 6),
                }

    # Small companion cache for the sidebar so it doesn't re-parse the big
    # per-database cache on every refresh.
    tmp = None
    try:
        spath = os.path.join(os.path.dirname(cache_path), "antigravity-sessions-v1.json")
        os.makedirs(os.path.dirname(spath), exist_ok=True)
        tmp = "%s.tmp-%d" % (spath, os.getpid())
        with open(tmp, "w", encoding="utf-8") as handle:
            json.dump({"version": 1, "sessions": session_totals}, handle, separators=(",", ":"))
        os.replace(tmp, spath)
    except Exception:
        try:
            if tmp and os.path.exists(tmp):
                os.remove(tmp)
        except Exception:
            pass

    buckets = []
    for (day, model), group in groups.items():
        rin, rcache, rout = agy_rates(model)
        priced = (rin + rcache + rout) > 0
        u, c, cc, o = group["u"], group["c"], group["cc"], group["o"]
        cost = (u * rin + c * rcache + cc * rin * 1.25 + o * rout) if priced else 0.0
        savings = (c * max(0.0, rin - rcache)) if priced else 0.0
        buckets.append({
            "day": day,
            "provider": "antigravity",
            "model": model,
            "u": u, "c": c, "cc": cc, "o": o, "r": group["r"],
            "cost": cost,
            "cacheSavings": savings,
            "sessions": len(group["sessions"]),
            "priced": priced,
        })
    return buckets, session_totals


# ---------------------------------------------------------------------------
# Aggregate OpenCode, Codex, and Antigravity
# ---------------------------------------------------------------------------

def main():
    if "--sessions" in sys.argv[1:]:
        # Lightweight mode for the sidebar: total tokens per Antigravity
        # conversation, without scanning the other providers.
        sessions = {}
        try:
            _buckets, sessions = scan_antigravity(
                (datetime.now() - timedelta(days=89)).strftime("%Y-%m-%d")
            )
        except Exception:
            sessions = {}
        print(json.dumps({"ok": True, "sessions": sessions}))
        return
    buckets = []
    distinct = {}
    today_dt = datetime.now()
    cutoff_90 = (today_dt - timedelta(days=89)).strftime("%Y-%m-%d")
    cutoff_90_ms = int((today_dt - timedelta(days=89)).timestamp() * 1000)

    # 1. OpenCode (exact tokens + cost + models + daily buckets)
    op_db = find_opencode_db()
    if op_db:
        try:
            con = sqlite3.connect(Path(op_db).as_uri() + "?mode=ro", uri=True, timeout=2)
            cur = con.cursor()
            tables = set(r[0] for r in cur.execute("SELECT name FROM sqlite_master WHERE type='table'"))
            tbl = "session_v2" if "session_v2" in tables else ("session" if "session" in tables else None)
            if tbl:
                rows = cur.execute(
                    "SELECT model, coalesce(tokens_input,0), coalesce(tokens_cache_read,0), "
                    "coalesce(tokens_cache_write,0), coalesce(tokens_output,0), "
                    "coalesce(tokens_reasoning,0), coalesce(cost,0), time_updated FROM " + tbl +
                    " WHERE time_updated >= ?",
                    (cutoff_90_ms,),
                ).fetchall()
                seen_s = 0
                for model, u, c, cc, o, r, cost, upd in rows:
                    seen_s += 1
                    day = datetime.fromtimestamp(float(upd or 0) / 1000.0).strftime("%Y-%m-%d") if upd else today_dt.strftime("%Y-%m-%d")
                    mid = model or "unknown"
                    try:
                        mj = json.loads(mid)
                        if isinstance(mj, dict):
                            mid = mj.get("id") or mj.get("modelID") or str(mid)
                    except Exception:
                        pass
                    buckets.append({
                        "day": day, "provider": "opencode", "model": str(mid),
                        "u": int(u), "c": int(c), "cc": int(cc), "o": int(o), "r": int(r),
                        "cost": float(cost or 0), "cacheSavings": 0.0,
                        "sessions": 1, "priced": float(cost or 0) > 0,
                    })
                distinct["opencode"] = seen_s
            con.close()
        except Exception:
            pass

    # 2. Codex (session JSONL logs; tokens + models + daily buckets)
    codex_dir = os.path.join(HOME, ".codex", "sessions")
    if os.path.isdir(codex_dir):
        try:
            c_sess = 0
            for fp in glob.glob(os.path.join(codex_dir, "**", "*.jsonl"), recursive=True):
                if os.path.getmtime(fp) * 1000 < cutoff_90_ms:
                    continue
                last_tot = None
                model = "codex"
                day = datetime.fromtimestamp(os.path.getmtime(fp)).strftime("%Y-%m-%d")
                with open(fp, "r", encoding="utf-8", errors="ignore") as handle:
                    for line in handle:
                        if "token_count" not in line and "turn_context" not in line:
                            continue
                        try:
                            obj = json.loads(line)
                            pl = obj.get("payload") or {}
                            if obj.get("type") == "turn_context" and pl.get("model"):
                                model = str(pl["model"])
                            elif pl.get("type") == "token_count":
                                info = pl.get("info") or {}
                                if info.get("total_token_usage"):
                                    last_tot = info["total_token_usage"]
                        except Exception:
                            pass
                if isinstance(last_tot, dict):
                    u = int(last_tot.get("input_tokens") or 0)
                    c = int(last_tot.get("cached_input_tokens") or 0)
                    o = int(last_tot.get("output_tokens") or 0)
                    r = int(last_tot.get("reasoning_output_tokens") or 0)
                    if u + c + o > 0:
                        c_sess += 1
                        buckets.append({
                            "day": day, "provider": "codex", "model": model,
                            "u": max(0, u - c), "c": c, "cc": 0, "o": o, "r": r,
                            "cost": 0.0, "cacheSavings": 0.0, "sessions": 1, "priced": False,
                        })
            if c_sess:
                distinct["codex"] = c_sess
        except Exception:
            pass

    # 3. Antigravity (native conversation DBs; local tokens + estimated cost)
    try:
        buckets.extend(scan_antigravity(cutoff_90)[0])
    except Exception:
        pass

    if not buckets:
        print(json.dumps({"ok": False, "error": "missing"}))
        return

    until = today_dt.strftime("%Y-%m-%d")
    ranges = {}
    for rname, days_back in (("24h", 1), ("7d", 7), ("30d", 30), ("90d", 90)):
        cut = (today_dt - timedelta(days=days_back - 1)).strftime("%Y-%m-%d")
        fb = [b for b in buckets if b["day"] >= cut]
        tot_u = tot_c = tot_cc = tot_o = tot_r = 0
        tot_cost = 0.0
        tot_savings = 0.0
        by_prov = {}
        by_model = {}
        by_day = {}
        for b in fb:
            p, m, day = b["provider"], b["model"], b["day"]
            u, c, cc, o = b["u"], b["c"], b["cc"], b["o"]
            tok = u + c + cc + o
            cost = float(b.get("cost") or 0)
            savings = float(b.get("cacheSavings") or 0)
            tot_u += u
            tot_c += c
            tot_cc += cc
            tot_o += o
            tot_r += b["r"]
            tot_cost += cost
            tot_savings += savings
            bp = by_prov.setdefault(p, {"id": p, "sessions": 0, "tokens": 0, "cost": 0.0})
            bp["sessions"] += b["sessions"]
            bp["tokens"] += tok
            bp["cost"] += cost
            bm = by_model.setdefault((p, m), {"provider": p, "model": m, "tokens": 0, "cost": 0.0, "priced": False})
            bm["tokens"] += tok
            bm["cost"] += cost
            bm["priced"] = bm["priced"] or bool(b.get("priced"))
            bd = by_day.setdefault(day, {"day": day, "cost": 0.0, "tokens": 0, "providers": {}})
            bd["cost"] += cost
            bd["tokens"] += tok
            dp = bd["providers"].setdefault(p, {"cost": 0.0, "tokens": 0})
            dp["cost"] += cost
            dp["tokens"] += tok
        provs = sorted(by_prov.values(), key=lambda x: (-x["cost"], -x["tokens"]))
        models = sorted(by_model.values(), key=lambda x: (-x["cost"], -x["tokens"]))
        days = [by_day[k] for k in sorted(by_day.keys())]
        ranges[rname] = {
            "cost": tot_cost,
            "cacheSavings": tot_savings,
            "sessions": sum(x["sessions"] for x in provs),
            "tokens": {
                "processed": tot_u + tot_c + tot_cc + tot_o,
                "cached": tot_c,
                "uncached": tot_u,
                "cacheCreate": tot_cc,
                "output": tot_o,
                "reasoning": tot_r,
            },
            "providers": provs,
            "models": models[:30],
            "days": days,
        }
    print(json.dumps({
        "ok": True,
        "source": "standalone",
        "readAt": None,
        "sinceDay": cutoff_90,
        "untilDay": until,
        "ranges": ranges,
    }))


if __name__ == "__main__":
    main()
