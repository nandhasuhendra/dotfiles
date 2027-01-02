// Meherdr right panel for Herdr: a tab strip plus Inbox (agent attention),
// Pull requests and Issues (GitHub CLI), and Usage (OpenCode session stats + rg search).
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { spaces, agents, home, appHome, theme, settings, window, shared, setShared, run, props, layout, checking, exec, notify } from "herdr";
import {
  PANEL_TABS, panelInfo, openPanel, stop, location, contextKey,
  tokenOf, dismissedMap, isDismissed, dismissAgent, dismissAgents, activityLog,
  relTime, fmtCompact, fmtFull, spaceColor, folderLabel, baseName,
  conversationCards, jumpToCard, pill, segmented, iconButton, button, spinner, avatar,
  stateBox, loadingState, ghErrorText, openUrl, pythonCommand,
} from "./common.js";

const GH_FILTERS_PR = [
  { id: "open", label: "Open" },
  { id: "merged", label: "Merged" },
  { id: "closed", label: "Closed" },
  { id: "all", label: "All" },
];
const GH_FILTERS_ISSUES = [
  { id: "open", label: "Open" },
  { id: "closed", label: "Closed" },
  { id: "all", label: "All" },
];
const USAGE_MODES = [
  { id: "cost", label: "Cost" },
  { id: "tokens", label: "Tokens" },
  { id: "limits", label: "Limits" },
];
const USAGE_RANGES = [
  { id: "24h", label: "24h" },
  { id: "7d", label: "7d" },
  { id: "30d", label: "30d" },
  { id: "90d", label: "90d" },
];
const USAGE_BUDGETS = [
  { id: "off", label: "Off", kind: null, limit: 0 },
  { id: "c10", label: "$10/d", kind: "cost", limit: 10 },
  { id: "c20", label: "$20/d", kind: "cost", limit: 20 },
  { id: "c50", label: "$50/d", kind: "cost", limit: 50 },
  { id: "t1m", label: "1M/d", kind: "tokens", limit: 1_000_000 },
  { id: "t5m", label: "5M/d", kind: "tokens", limit: 5_000_000 },
  { id: "t10m", label: "10M/d", kind: "tokens", limit: 10_000_000 },
];

const PROVIDER_META = {
  antigravity: { name: "Antigravity", color: "#cba6f7" },
  opencode: { name: "OpenCode", color: "#89dceb" },
  "opencode-go": { name: "OpenCode Go", color: "#74c7ec" },
  "opencode-zen": { name: "OpenCode Zen", color: "#94e2d5" },
  zai: { name: "Z.AI", color: "#f9e2af" },
  codex: { name: "Codex", color: "#a6e3a1" },
  claude: { name: "Claude", color: "#fab387" },
  openrouter: { name: "OpenRouter", color: "#b4befe" },
  "aria-router": { name: "Aria Router", color: "#f5c2e7" },
  google: { name: "Google", color: "#89b4fa" },
  openai: { name: "OpenAI", color: "#a6e3a1" },
  cursor: { name: "Cursor", color: "#89b4fa" },
};
const providerName = (id) => PROVIDER_META[id]?.name ?? (id ? id[0].toUpperCase() + id.slice(1) : "Unknown");
const providerColor = (id, t) => PROVIDER_META[id]?.color ?? t.accent;
const AGY_LIMIT_LABELS = {
  "gemini-5h": "Gemini · 5h",
  "gemini-weekly": "Gemini · Weekly",
  "3p-5h": "Claude and GPT · 5h",
  "3p-weekly": "Claude and GPT · Weekly",
};

const DISCOVER_REPOS_SCRIPT = [
  "import os, sys, json",
  "start = os.path.realpath(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1] else os.getcwd()",
  "skip = {'.git', 'node_modules', 'dist', 'build', '.output', '.tanstack', '.next', '.nuxt', '.turbo', '.cache', 'target', 'vendor', '.venv', 'venv', '__pycache__', 'coverage', 'e2e-results', '.gradle', '.idea', '.vscode', 'out', 'tmp'}",
  "seen = set()",
  "repos = []",
  "max_depth = 3",
  "def add_repo(p):",
  "    rp = os.path.realpath(p)",
  "    if rp in seen: return",
  "    seen.add(rp)",
  "    rel = os.path.relpath(rp, start)",
  "    repos.append({'path': rp, 'rel': '.' if rel == '.' else rel.replace(os.sep, '/')})",
  "if os.path.exists(os.path.join(start, '.git')):",
  "    add_repo(start)",
  "for root, dirs, _files in os.walk(start):",
  "    rel = os.path.relpath(root, start)",
  "    depth = 0 if rel == '.' else rel.count(os.sep) + 1",
  "    if depth > 0 and ('.git' in dirs or '.git' in _files):",
  "        add_repo(root)",
  "    if depth >= max_depth:",
  "        dirs[:] = []",
  "        continue",
  "    dirs[:] = sorted([d for d in dirs if d not in skip and not d.startswith('.git')])",
  "    if len(repos) >= 40: break",
  "repos.sort(key=lambda r: (0 if r['rel'] == '.' else 1, r['rel']))",
  "print(json.dumps({'scanRoot': start, 'repos': repos}))",
].join("\n");

const RANGE_LABEL = { "24h": "Past 24h", "7d": "7 days", "30d": "30 days", "90d": "90 days" };
const RANGE_MS = { "24h": 86400000, "7d": 7 * 86400000, "30d": 30 * 86400000, "90d": 90 * 86400000 };

// Standalone, cross-platform usage aggregator (Linux / macOS / Windows).
// Zero dependency on Meherdr: reads directly from local harness stores:
// - OpenCode SQLite DB (tokens, cost, models, daily series)
// - Codex session JSONL logs (tokens, models, daily series)
// Fetch per-provider live limits and local subprovider stats:
// - Antigravity: `agy usage --json` (command.data.groups)
// - Codex: latest `payload.rate_limits` in ~/.codex/sessions/**/*.jsonl
// - Claude: checks if `claude` CLI is installed (no fake data)
// - OpenCode subproviders (opencode-go, zai, etc.): 24h/7d/all usage from opencode.db
const LIMITS_SCRIPT = [
  "import subprocess, shutil, json, os, glob, sqlite3, time, sys",
  "from pathlib import Path",
  "from datetime import datetime, timezone",
  "home = os.path.expanduser('~')",
  "mode = sys.argv[1] if len(sys.argv) > 1 else 'snapshot'",
  "providers = []",
  "subproviders = []",
  "errors = []",
  "notes = []",
  "AGY_TTL = 120",
  "LABELS = {",
  "    'gemini-5h': ('Gemini \u00b7 5h', 0),",
  "    'gemini-weekly': ('Gemini \u00b7 Weekly', 1),",
  "    '3p-5h': ('Claude and GPT \u00b7 5h', 2),",
  "    '3p-weekly': ('Claude and GPT \u00b7 Weekly', 3),",
  "}",
  "def agy_cache_path():",
  "    if os.name == 'nt':",
  "        base = os.environ.get('LOCALAPPDATA') or os.environ.get('APPDATA') or home",
  "        folder = os.path.join(base, 'meherdr')",
  "    elif sys.platform == 'darwin':",
  "        folder = os.path.join(home, 'Library', 'Caches', 'meherdr')",
  "    else:",
  "        base = os.environ.get('XDG_CACHE_HOME') or os.path.join(home, '.cache')",
  "        folder = os.path.join(base, 'meherdr')",
  "    return os.path.join(folder, 'antigravity-limits-v1.json')",
  "def read_agy_cache():",
  "    try:",
  "        with open(agy_cache_path(), 'r', encoding='utf-8') as f:",
  "            obj = json.load(f)",
  "        if isinstance(obj, dict) and isinstance(obj.get('limits'), list):",
  "            return {'at': float(obj.get('at') or 0), 'limits': obj['limits']}",
  "    except Exception:",
  "        pass",
  "    return None",
  "def write_agy_cache(limits):",
  "    tmp = None",
  "    try:",
  "        p = agy_cache_path()",
  "        os.makedirs(os.path.dirname(p), exist_ok=True)",
  "        tmp = '%s.tmp-%d' % (p, os.getpid())",
  "        with open(tmp, 'w', encoding='utf-8') as f:",
  "            f.write(json.dumps({'version': 1, 'at': time.time(), 'limits': limits}, separators=(',', ':')))",
  "        os.replace(tmp, p)",
  "    except Exception:",
  "        try:",
  "            if tmp and os.path.exists(tmp):",
  "                os.remove(tmp)",
  "        except Exception:",
  "            pass",
  "def fmt_reset(val):",
  "    if val is None or val == '': return None",
  "    if isinstance(val, (int, float)):",
  "        secs = int(val)",
  "        if secs > 1000000000:",
  "            secs = int(secs - time.time())",
  "        if secs <= 0: return None",
  "        d, rem = divmod(secs, 86400)",
  "        h, rem = divmod(rem, 3600)",
  "        m = rem // 60",
  "        if d > 0: return f'{d}d {h}h'",
  "        if h > 0: return f'{h}h {m}m'",
  "        return f'{m}m'",
  "    s = str(val).strip()",
  "    if 'T' in s and (s.endswith('Z') or '+' in s[10:] or '-' in s[10:]):",
  "        try:",
  "            dt = datetime.fromisoformat(s.replace('Z', '+00:00'))",
  "            secs = int((dt - datetime.now(timezone.utc)).total_seconds())",
  "            return fmt_reset(secs) if secs > 0 else None",
  "        except Exception:",
  "            pass",
  "    return s",
  "def win_label(mins, fallback):",
  "    if not mins: return fallback",
  "    mins = int(mins)",
  "    if mins <= 360: return '5h Session'",
  "    if mins <= 1500: return 'Daily'",
  "    if mins <= 10500: return 'Weekly'",
  "    if mins >= 40000: return 'Monthly'",
  "    return f'{round(mins/60)}h'",
  "def find_bin(name):",
  "    found = shutil.which(name)",
  "    if found: return found",
  "    if os.name != 'nt':",
  "        for d in ('/opt/homebrew/bin', '/usr/local/bin', os.path.join(home, '.local', 'bin'), os.path.join(home, '.volta', 'bin')):",
  "            cand = os.path.join(d, name)",
  "            if os.path.isfile(cand) and os.access(cand, os.X_OK):",
  "                return cand",
  "    return None",
  "def parse_agy_usage(raw):",
  "    limits = []",
  "    data = (raw.get('command') or {}).get('data') if isinstance(raw, dict) else None",
  "    groups = (data or raw).get('groups') if isinstance(data or raw, dict) else None",
  "    if isinstance(groups, list):",
  "        for g in groups:",
  "            if not isinstance(g, dict): continue",
  "            gname = g.get('name') or 'Quota'",
  "            for it in (g.get('buckets') or g.get('limits') or []):",
  "                if not isinstance(it, dict): continue",
  "                bid = str(it.get('id') or '')",
  "                win = str(it.get('window') or '')",
  "                default_lbl = f'{gname} ({win})' if win else (it.get('name') or gname)",
  "                lbl, order = LABELS.get(bid, (default_lbl, 99))",
  "                disabled = bool(it.get('disabled'))",
  "                rf = it.get('remaining_fraction')",
  "                if rf is not None:",
  "                    pct = max(0.0, min(100.0, (1.0 - float(rf)) * 100.0))",
  "                else:",
  "                    pct_raw = it.get('percent_used') if 'percent_used' in it else it.get('used_percent')",
  "                    pct = float(pct_raw) if pct_raw is not None else 0.0",
  "                reset = fmt_reset(it.get('reset_time') or it.get('resets_at') or it.get('reset_at') or it.get('resets_in'))",
  "                limits.append({'id': bid, 'label': lbl, 'order': order, 'pct': round(pct, 1), 'disabled': disabled, 'reset': reset})",
  "    limits.sort(key=lambda x: (x.get('order', 99), x.get('label', '')))",
  "    return limits",
  "# 1. Antigravity: snapshot mode returns cached quotas instantly; refresh mode calls agy.",
  "agy = find_bin('agy')",
  "agy_found = bool(agy)",
  "agy_called = False",
  "agy_cached_at = None",
  "agy_stale = False",
  "if agy:",
  "    cached = read_agy_cache()",
  "    cached_at = cached['at'] if cached else 0",
  "    age = (time.time() - cached_at) if cached_at else None",
  "    limits = None",
  "    if mode != 'refresh' and cached is not None:",
  "        limits = cached['limits']",
  "        agy_cached_at = cached_at",
  "        agy_stale = age is None or age > AGY_TTL",
  "    else:",
  "        agy_called = True",
  "        try:",
  "            env = dict(os.environ)",
  "            for k in ('GEMINI_HOME', 'ANTIGRAVITY_APP_DATA_DIR', 'ANTIGRAVITY_LS_ADDRESS', 'ANTIGRAVITY_CSRF_TOKEN'):",
  "                env.pop(k, None)",
  "            r = subprocess.run([agy, 'usage', '--json'], capture_output=True, text=True, timeout=30, env=env)",
  "            out = (r.stdout or '').strip()",
  "            if r.returncode == 0 and out:",
  "                raw = json.loads(out)",
  "                limits = parse_agy_usage(raw)",
  "                if limits:",
  "                    agy_cached_at = time.time()",
  "                    write_agy_cache(limits)",
  "                else:",
  "                    errors.append({'provider': 'Antigravity', 'message': 'No quota windows returned by agy usage --json'})",
  "            else:",
  "                lines = [ln.strip() for ln in (r.stderr or r.stdout or '').splitlines() if ln.strip()]",
  "                err = lines[0] if lines else 'Please sign in with agy login'",
  "                if cached is not None:",
  "                    limits = cached['limits']",
  "                    agy_cached_at = cached_at",
  "                    agy_stale = age is None or age > AGY_TTL",
  "                    notes.append('Showing cached Antigravity limits: ' + err)",
  "                else:",
  "                    errors.append({'provider': 'Antigravity', 'message': err})",
  "        except subprocess.TimeoutExpired:",
  "            if cached is not None:",
  "                limits = cached['limits']",
  "                agy_cached_at = cached_at",
  "                notes.append('Antigravity quota refresh timed out; showing cached limits.')",
  "            else:",
  "                errors.append({'provider': 'Antigravity', 'message': 'Timed out fetching Antigravity quota (30s). Click Retry.'})",
  "        except Exception as e:",
  "            if cached is not None:",
  "                limits = cached['limits']",
  "                agy_cached_at = cached_at",
  "                notes.append('Showing cached Antigravity limits: ' + str(e))",
  "            else:",
  "                errors.append({'provider': 'Antigravity', 'message': str(e)})",
  "    if limits:",
  "        providers.append({'id': 'antigravity', 'name': 'Antigravity', 'limits': limits})",
  "# 2. Codex (only if installed; reads latest payload.rate_limits from session logs)",
  "if find_bin('codex'):",
  "    try:",
  "        cfiles = sorted(glob.glob(os.path.join(home, '.codex', 'sessions', '**', '*.jsonl'), recursive=True), key=lambda p: os.path.getmtime(p), reverse=True)",
  "        codex_rl = None",
  "        for fp in cfiles[:20]:",
  "            with open(fp, 'r', encoding='utf-8', errors='ignore') as f:",
  "                for line in f:",
  "                    if 'rate_limits' in line:",
  "                        try:",
  "                            pl = (json.loads(line).get('payload') or {})",
  "                            if pl.get('rate_limits'):",
  "                                codex_rl = pl['rate_limits']",
  "                        except Exception:",
  "                            pass",
  "            if codex_rl: break",
  "        if isinstance(codex_rl, dict):",
  "            climits = []",
  "            plan = codex_rl.get('plan_type')",
  "            for idx, key in enumerate(('primary', 'secondary')):",
  "                w = codex_rl.get(key)",
  "                if isinstance(w, dict) and w.get('used_percent') is not None:",
  "                    climits.append({'id': f'codex-{key}', 'label': win_label(w.get('window_minutes'), key.title()), 'order': idx, 'pct': round(float(w.get('used_percent') or 0), 1), 'disabled': False, 'reset': fmt_reset(w.get('resets_at'))})",
  "            if climits:",
  "                providers.append({'id': 'codex', 'name': f'Codex ({plan})' if plan else 'Codex', 'limits': climits})",
  "    except Exception as e:",
  "        errors.append({'provider': 'Codex', 'message': str(e)})",
  "# 3. OpenCode subproviders (opencode-go, zai, openrouter, aria-router, etc.)",
  "try:",
  "    def find_opencode_db():",
  "        cands = []",
  "        xdg = os.environ.get('XDG_DATA_HOME')",
  "        if xdg: cands.append(os.path.join(xdg, 'opencode', 'opencode.db'))",
  "        cands.append(os.path.join(home, '.local', 'share', 'opencode', 'opencode.db'))",
  "        cands.append(os.path.join(home, 'Library', 'Application Support', 'opencode', 'opencode.db'))",
  "        for envk in ('LOCALAPPDATA', 'APPDATA'):",
  "            v = os.environ.get(envk)",
  "            if v: cands.append(os.path.join(v, 'opencode', 'opencode.db'))",
  "        for c in cands:",
  "            if c and os.path.exists(c): return c",
  "        return None",
  "    op_db = find_opencode_db()",
  "    if op_db:",
  "        con = sqlite3.connect(Path(op_db).as_uri() + '?mode=ro', uri=True, timeout=2)",
  "        now_ms = int(time.time() * 1000)",
  "        cut24 = now_ms - 86400000",
  "        cut7d = now_ms - 7 * 86400000",
  "        stats = {}",
  "        cur = con.cursor()",
  "        tables = set(r[0] for r in cur.execute(\"select name from sqlite_master where type='table'\"))",
  "        tbl = 'session_v2' if 'session_v2' in tables else ('session' if 'session' in tables else None)",
  "        if tbl:",
  "            for model, tok, cost, upd in cur.execute('select model, coalesce(tokens_input,0)+coalesce(tokens_output,0)+coalesce(tokens_cache_read,0)+coalesce(tokens_cache_write,0), coalesce(cost,0), time_updated from ' + tbl + ' where model is not null'):",
  "                pid = 'opencode'",
  "                try:",
  "                    mj = json.loads(model)",
  "                    if isinstance(mj, dict):",
  "                        pid = str(mj.get('providerID') or mj.get('provider') or 'opencode')",
  "                except Exception:",
  "                    pass",
  "                st = stats.setdefault(pid, {'id': pid, 'tok24': 0, 'cost24': 0.0, 'tok7d': 0, 'cost7d': 0.0, 'tokAll': 0, 'costAll': 0.0, 'sessions': 0})",
  "                st['sessions'] += 1",
  "                st['tokAll'] += int(tok or 0); st['costAll'] += float(cost or 0)",
  "                if (upd or 0) >= cut7d:",
  "                    st['tok7d'] += int(tok or 0); st['cost7d'] += float(cost or 0)",
  "                if (upd or 0) >= cut24:",
  "                    st['tok24'] += int(tok or 0); st['cost24'] += float(cost or 0)",
  "        con.close()",
  "        subproviders = sorted([v for v in stats.values() if v['tokAll'] > 0 or v['costAll'] > 0], key=lambda x: (-x['tok24'], -x['tok7d'], -x['tokAll'], -x['sessions']))",
  "except Exception:",
  "    pass",
  "print(json.dumps({'ok': True, 'providers': providers, 'subproviders': subproviders, 'errors': errors, 'notes': notes, 'agyFound': agy_found, 'agyCalled': agy_called, 'agyCachedAt': agy_cached_at, 'agyStale': agy_stale}))"
].join("\n");

function sectionHeading(t, text, count, opts = {}) {
  let el = h_flex().h(28).flex_none().px(opts.px ?? 12).mt(opts.mt ?? 6).gap(6).items_center()
    .text_size(11.2).font_semibold().text_color(opts.color ?? t.dim)
    .child(div().child(text));
  if (count !== undefined && count !== null) el = el.child(div().opacity(0.75).child(String(count)));
  return el;
}

function banner(t, text) {
  return h_flex().flex_none().mx(12).mt(8).px(10).py(6).gap(6).rounded(7).bg(t.raised).items_center()
    .child(svg("mods/meherdr-tools/attention.svg").size(12).flex_none().text_color(t.blocked))
    .child(div().flex_1().min_w(0).text_size(11).line_height("16px").text_color(t.muted).child(text));
}

export default class MeherdrTools extends View {
  init(_props, cx) {
    this.part = props()?.part ?? "inbox";
    // GitHub views
    this.filter = "open";
    this.items = [];
    this.repo = null;
    this.repos = [];
    this.scanRoot = null;
    this.selectedRepoPath = null;
    this.req = 0;
    this.contextKey = null;
    // Shared load state (GitHub lists and usage)
    this.loading = false;
    this.loaded = false;
    this.loadedAt = 0;
    this.error = null;
    // Usage
    this.mode = "cost";
    this.range = "30d";
    this.breakdown = "model";
    this.usage = null;
    this.usageLoading = false;
    this.usageLoaded = false;
    this.usageLoadedAt = 0;
    this.usageReq = 0;
    this.limits = null;
    this.limitsLoading = false;
    this.limitsRefreshing = false;
    this.limitsLoadedAt = 0;
    this.limitsReq = 0;
    this.limitsError = null;
    this.searchInput = null;
    this.searchState = "idle";
    this.searchQuery = "";
    this.searchResults = [];
    this.searchError = null;
    this.searchTruncated = false;
    this.searchReq = 0;
    // Inbox
    this.seen = new Map();
    if (this.part === "usage") {
      this.searchInput = InputState.new({ placeholder: "Find usages of a symbol or text…" });
      this.searchInput.on("submit", (_e, cx) => this.runSearch(cx));
    }
    if (checking()) return;
    if (this.part === "inbox") {
      this.seedActivity();
      cx.timer.every(1000, (cx) => this.tickActivity(cx));
    } else if (this.part === "pr" || this.part === "issues" || this.part === "usage") {
      if (this.part === "usage") this.refreshUsage(cx);
      cx.timer.every(60000, (cx) => this.tick(cx));
    }
  }

  active() {
    return panelInfo().active === this.part;
  }

  tick(cx) {
    if (checking() || !window()?.visible) return;
    if (!this.active()) return;
    if (this.part === "usage") {
      if (this.usageLoading || this.limitsLoading) return;
      if (Date.now() - this.loadedAt < 55000) return;
      this.refreshUsage(cx);
      return;
    }
    if (this.loading) return;
    if (Date.now() - this.loadedAt < 55000) return;
    this.refreshGh(cx);
  }

  maybeActivate(cx) {
    if (checking() || !this.active()) return;
    if (this.part === "usage") {
      if (this.usageLoading || this.limitsLoading) return;
      if (Date.now() - this.loadedAt < 55000) return;
      this.refreshUsage(cx);
      return;
    }
    if (this.loading) return;
    if (Date.now() - this.loadedAt < 55000) return;
    this.refreshGh(cx);
  }

  openExternal(url) {
    if (!url) return;
    openUrl(url, (e) => notify({
      title: "Could not open link",
      body: String(e?.message ?? e?.stderr ?? e),
      level: "error",
    }));
  }

  // ---- GitHub: pull requests and issues ----

  gh(loc, args) {
    return exec("gh", args, { cwd: loc.cwd, on: loc.on, timeout: 20000 }).then((r) => {
      if (r.code !== 0) {
        const msg = (r.stderr || r.stdout || "").trim();
        throw new Error(msg || `gh exited with code ${r.code}`);
      }
      return r.stdout;
    }, (e) => {
      throw new Error(String(e?.message ?? e));
    });
  }

  resetContext(key) {
    this.contextKey = key;
    this.req++;
    this.items = [];
    this.repo = null;
    this.repos = [];
    this.scanRoot = null;
    this.selectedRepoPath = null;
    this.loading = false;
    this.loaded = false;
    this.loadedAt = 0;
    this.error = null;
  }

  activeRepoLabel(r) {
    if (!r) return "";
    return r.rel === "." ? baseName(r.path) || "root" : r.rel;
  }

  selectGhRepo(repoPath, cx) {
    if (this.selectedRepoPath === repoPath) return;
    this.selectedRepoPath = repoPath;
    if (this.scanRoot) {
      const prev = shared("meherdr.selectedRepo");
      const next = (prev && typeof prev === "object" && !Array.isArray(prev)) ? { ...prev } : {};
      next[this.scanRoot] = repoPath;
      setShared("meherdr.selectedRepo", next);
    }
    this.req++;
    this.items = [];
    this.repo = null;
    this.loaded = false;
    this.loadedAt = 0;
    this.error = null;
    this.refreshGh(cx);
    cx.notify();
  }

  setFilter(id, cx) {
    if (this.filter === id) return;
    this.filter = id;
    this.req++;
    this.items = [];
    this.loaded = false;
    this.loadedAt = 0;
    this.error = null;
    this.refreshGh(cx);
    cx.notify();
  }

  refreshGh(cx) {
    if (checking()) return;
    const loc = location();
    const key = contextKey(loc);
    if (key !== this.contextKey) this.resetContext(key);
    const part = this.part, filter = this.filter;
    const req = ++this.req;
    this.loading = true;
    this.error = null;
    cx.spawn(async (cx) => {
      try {
        // Discover root + child repos in monorepos (e.g., eva -> eva, eva-backend, eva-frontend).
        let targetCwd = loc.cwd;
        if (loc.cwd) {
          let scanRoot = loc.cwd;
          const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: loc.cwd, on: loc.on, timeout: 10000 }).catch(() => null);
          if (req !== this.req) return;
          if (top?.code === 0 && top.stdout.trim()) scanRoot = top.stdout.trim();
          const py = await pythonCommand(loc.on);
          const disc = await exec(py.cmd, [...py.prefix, "-c", DISCOVER_REPOS_SCRIPT, scanRoot], { cwd: scanRoot, on: loc.on, timeout: 15000 }).catch(() => null);
          if (req !== this.req) return;
          if (disc?.code === 0) {
            try {
              const parsed = JSON.parse(disc.stdout.trim() || "{}");
              if (Array.isArray(parsed.repos) && parsed.repos.length) {
                this.repos = parsed.repos;
                this.scanRoot = parsed.scanRoot || scanRoot;
                const savedMap = shared("meherdr.selectedRepo");
                const savedPath = savedMap && typeof savedMap === "object" ? savedMap[this.scanRoot] : null;
                const pick = this.selectedRepoPath || savedPath;
                const valid = pick && this.repos.find((r) => r.path === pick);
                this.selectedRepoPath = valid ? valid.path : this.repos[0].path;
                targetCwd = this.selectedRepoPath;
              }
            } catch { /* fall back to loc.cwd */ }
          }
        }
        const ghLoc = { ...loc, cwd: targetCwd };
        const fields = part === "pr"
          ? "number,title,state,isDraft,headRefName,author,updatedAt,url,reviewDecision,additions,deletions,labels"
          : "number,title,state,labels,author,updatedAt,url,comments";
        const repoCall = this.gh(ghLoc, ["repo", "view", "--json", "nameWithOwner,url,defaultBranchRef"]);
        const listCall = this.gh(ghLoc, [part === "pr" ? "pr" : "issue", "list", "--state", filter, "--limit", "40", "--json", fields]);
        const texts = await Promise.all([repoCall, listCall]);
        if (req !== this.req) return;
        let repo = null, items = [];
        try { repo = JSON.parse(texts[0] || "{}"); } catch { repo = null; }
        try { items = JSON.parse(texts[1] || "[]"); } catch { items = []; }
        this.repo = repo && typeof repo === "object" && !Array.isArray(repo) ? repo : null;
        this.items = Array.isArray(items) ? items.filter((x) => x && typeof x === "object") : [];
        this.loaded = true;
        this.error = null;
      } catch (e) {
        if (req !== this.req) return;
        this.error = ghErrorText(e?.message ?? e, part === "pr" ? "pull requests" : "issues");
      } finally {
        if (req === this.req) {
          this.loading = false;
          this.loadedAt = Date.now();
        }
        cx.notify();
      }
    });
  }

  prRow(t, pr) {
    const state = String(pr.state ?? "").toUpperCase();
    const draft = Boolean(pr.isDraft);
    const color = draft ? t.muted : state === "MERGED" ? t.ansi5 : state === "CLOSED" ? t.blocked : t.done;
    const icon = state === "MERGED" ? "mods/meherdr-tools/pr-merged.svg" : state === "CLOSED" ? "mods/meherdr-tools/pr-closed.svg" : "mods/meherdr-tools/pr.svg";
    const login = pr.author?.login ?? "";
    const updated = relTime(pr.updatedAt);
    const labels = Array.isArray(pr.labels) ? pr.labels.filter((l) => l && l.name) : [];
    const add = Number(pr.additions) || 0, del = Number(pr.deletions) || 0;
    const review = String(pr.reviewDecision ?? "").toUpperCase();
    const reviews = { APPROVED: ["Approved", t.done], CHANGES_REQUESTED: ["Changes requested", t.blocked], REVIEW_REQUIRED: ["Review required", t.muted] }[review] ?? null;
    let row = v_flex().id(`meherdr-pr-${pr.number}`).flex_none().px(12).py(9).gap(5).border_b(1).border_color(t.border)
      .hover((s) => s.bg(t.hover)).cursor_pointer().tooltip("Open on GitHub")
      .on_click(() => this.openExternal(pr.url))
      .child(h_flex().gap(8).items_start()
        .child(h_flex().mt(1).flex_none().child(svg(icon).size(15).text_color(color)))
        .child(v_flex().flex_1().min_w(0).gap(4)
          .child(h_flex().gap(6).items_center()
            .child(div().flex_none().text_size(11.5).text_color(t.dim).child(`#${pr.number}`))
            .child(div().flex_1().min_w(0).truncate().text_size(12.8).font_medium().text_color(t.foreground).child(pr.title ?? "Untitled"))
            .when(draft, (el) => el.child(pill(t, "Draft", t.muted)))
            .when(Boolean(reviews), (el) => el.child(pill(t, reviews[0], reviews[1]))))
          .child(h_flex().gap(8).items_center().text_size(11.2).text_color(t.dim)
            .when(Boolean(pr.headRefName), (el) => el.child(h_flex().gap(4).items_center().min_w(0).max_w(150).flex_none()
              .child(svg("mods/workspace-chrome/branch.svg").size(11).flex_none().text_color(t.dim))
              .child(div().min_w(0).truncate().child(pr.headRefName))))
            .when(Boolean(login), (el) => el.child(div().flex_none().child(`@${login}`)))
            .when(Boolean(updated), (el) => el.child(div().flex_none().child(updated)))
            .child(div().flex_1())
            .when(add > 0 || del > 0, (el) => el.child(h_flex().gap(5).flex_none()
              .when(add > 0, (x) => x.child(div().text_color(t.ansi2).child(`+${add}`)))
              .when(del > 0, (x) => x.child(div().text_color(t.ansi1).child(`−${del}`))))))));
    if (labels.length) {
      row = row.child(h_flex().pl(23).gap(5).items_center()
        .children(labels.slice(0, 3).map((l) => div().h(17).px(6).rounded(5).flex_none().flex().items_center().bg(t.raised)
          .border_1().border_color(t.border).text_size(10).text_color(t.muted).child(l.name)))
        .when(labels.length > 3, (el) => el.child(div().text_size(10).text_color(t.dim).child(`+${labels.length - 3}`))));
    }
    return row;
  }

  issueRow(t, issue) {
    const state = String(issue.state ?? "").toUpperCase();
    const closed = state === "CLOSED";
    const color = closed ? t.ansi5 : t.done;
    const icon = closed ? "mods/meherdr-tools/issue-closed.svg" : "mods/meherdr-tools/issue.svg";
    const login = issue.author?.login ?? "";
    const updated = relTime(issue.updatedAt);
    const labels = Array.isArray(issue.labels) ? issue.labels.filter((l) => l && l.name) : [];
    const comments = Number(issue.comments) || 0;
    let row = v_flex().id(`meherdr-issue-${issue.number}`).flex_none().px(12).py(9).gap(5).border_b(1).border_color(t.border)
      .hover((s) => s.bg(t.hover)).cursor_pointer().tooltip("Open on GitHub")
      .on_click(() => this.openExternal(issue.url))
      .child(h_flex().gap(8).items_start()
        .child(h_flex().mt(1).flex_none().child(svg(icon).size(15).text_color(color)))
        .child(v_flex().flex_1().min_w(0).gap(4)
          .child(h_flex().gap(6).items_center()
            .child(div().flex_none().text_size(11.5).text_color(t.dim).child(`#${issue.number}`))
            .child(div().flex_1().min_w(0).truncate().text_size(12.8).font_medium().text_color(t.foreground).child(issue.title ?? "Untitled")))
          .child(h_flex().gap(8).items_center().text_size(11.2).text_color(t.dim)
            .when(Boolean(login), (el) => el.child(div().flex_none().child(`@${login}`)))
            .when(Boolean(updated), (el) => el.child(div().flex_none().child(updated)))
            .child(div().flex_1())
            .when(comments > 0, (el) => el.child(div().flex_none().child(`${comments} comment${comments === 1 ? "" : "s"}`))))));
    if (labels.length) {
      row = row.child(h_flex().pl(23).gap(5).items_center()
        .children(labels.slice(0, 3).map((l) => div().h(17).px(6).rounded(5).flex_none().flex().items_center().bg(t.raised)
          .border_1().border_color(t.border).text_size(10).text_color(t.muted).child(l.name)))
        .when(labels.length > 3, (el) => el.child(div().text_size(10).text_color(t.dim).child(`+${labels.length - 3}`))));
    }
    return row;
  }

  renderGh(cx, t) {
    const part = this.part;
    const isPr = part === "pr";
    const noun = isPr ? "pull requests" : "issues";
    const key = contextKey();
    if (key !== this.contextKey) this.resetContext(key);
    this.maybeActivate(cx);
    const filters = isPr ? GH_FILTERS_PR : GH_FILTERS_ISSUES;
    const repoName = this.repo?.nameWithOwner ?? (isPr ? "Pull requests" : "Issues");
    const head = v_flex().flex_none().border_b(1).border_color(t.border)
      .child(h_flex().h(38).px(12).gap(8).items_center()
        .child(svg(isPr ? "mods/meherdr-tools/pr.svg" : "mods/meherdr-tools/issue.svg").size(15).flex_none().text_color(t.muted))
        .child(div().min_w(0).flex_1().truncate().text_size(12.5).font_medium().text_color(this.repo ? t.foreground : t.muted)
          .when(Boolean(this.repo?.url), (el) => el.tooltip(this.repo.url)).child(repoName))
        .when(this.loading && this.loaded, (el) => el.child(spinner(t, 12)))
        .child(iconButton(t, `meherdr-${part}-refresh`, "mods/meherdr-tools/refresh.svg", "Refresh", (_e, cx) => this.refreshGh(cx), { spin: this.loading && !this.loaded })))
      .when(this.repos.length > 1, (el) => el.child(h_flex().id(`meherdr-${part}-repo-bar`).flex_none().w_full().px(12).pb(8).gap(4).items_center().flex_wrap()
        .children(this.repos.map((r) => {
          const on = this.selectedRepoPath === r.path;
          return h_flex().id(`meherdr-${part}-repo-${r.path}`).h(22).px(7).flex_none().items_center().rounded(5).cursor_pointer().text_size(11)
            .when(on, (x) => x.bg(t.selected).text_color(t.foreground).font_medium())
            .when(!on, (x) => x.bg(t.raised).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
            .on_click((_e, cx) => this.selectGhRepo(r.path, cx))
            .child(this.activeRepoLabel(r));
        }))))
      .child(h_flex().px(12).pb(8).gap(8).items_center()
        .child(segmented(t, `meherdr-${part}-filter`, filters, this.filter, (id, cx) => this.setFilter(id, cx)))
        .child(div().flex_1())
        .when(this.loaded, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim)
          .child(`${this.items.length} ${this.items.length === 1 ? "item" : "items"}`))));
    let content;
    if (this.loading && !this.loaded) {
      content = [loadingState(t, `Loading ${noun}…`)];
    } else if (this.error && !this.loaded) {
      content = [stateBox(t, {
        icon: "mods/meherdr-tools/attention.svg", tone: "error", title: `Couldn't load ${noun}`,
        body: this.error, action: "Retry", id: `meherdr-${part}-retry`,
        onAction: (_e, cx) => this.refreshGh(cx),
      })];
    } else if (!this.loaded) {
      content = [];
    } else if (!this.items.length) {
      const filterLabel = this.filter === "all" ? "" : ` ${this.filter}`;
      content = [stateBox(t, {
        icon: isPr ? "mods/meherdr-tools/pr.svg" : "mods/meherdr-tools/issue.svg", tone: "done",
        title: `No${filterLabel} ${noun}`,
        body: "Nothing matches this filter in the repository.",
        action: this.repo?.url ? "Open on GitHub" : null, id: `meherdr-${part}-open-repo`,
        onAction: () => this.openExternal(this.repo?.url),
      })];
    } else {
      content = [];
      if (this.error) content.push(banner(t, this.error));
      for (const item of this.items) content.push(isPr ? this.prRow(t, item) : this.issueRow(t, item));
    }
    return v_flex().id(`meherdr-${part}`).size_full().min_h(0).text_color(t.foreground).text_size(13)
      .child(head)
      .child(v_flex().id(`meherdr-${part}-list`).flex_1().min_h(0).overflow_y_scrollbar().mode("hover").children(content));
  }

  // ---- Usage ----

  refreshUsage(cx, opts = {}) {
    if (checking()) return;
    this.refreshUsageData(cx, opts);
    this.refreshLimitsData(cx, opts);
  }

  refreshUsageData(cx, opts = {}) {
    const force = Boolean(opts.force);
    if (this.usageLoading && !force) return;
    const uReq = ++this.usageReq;
    this.usageLoading = true;
    this.error = null;
    cx.notify();

    // Run usage_scan.py independently so Cost/Tokens update quickly without
    // waiting for live quota CLI calls (which can take several seconds).
    cx.spawn(async (cx) => {
      try {
        const py = await pythonCommand();
        const uRes = await exec(py.cmd, [...py.prefix, appHome() + "/mods/meherdr-tools/usage_scan.py"], { timeout: 45000 })
          .catch((e) => ({ code: -1, stderr: String(e?.message ?? e) }));
        if (uReq !== this.usageReq) return;
        let nextUsage = null;
        let nextError = null;
        if (uRes.code !== 0) {
          nextError = (uRes.stderr || uRes.stdout || "").trim().split("\n").pop() || `python exited with code ${uRes.code}`;
        } else {
          let parsed = null;
          try { parsed = JSON.parse(uRes.stdout.trim() || "{}"); }
          catch { nextError = "Could not read usage data."; }
          if (!nextError) {
            if (parsed && parsed.ok) nextUsage = parsed;
            else if (parsed?.error === "missing") nextError = "No local usage data found on this machine yet.";
            else nextError = String(parsed?.error ?? "Unknown error while reading usage.");
          }
        }
        this.usage = nextUsage;
        this.error = nextError;
        this.usageLoaded = true;
        this.usageLoadedAt = Date.now();
        this.loaded = true;
        this.loadedAt = this.usageLoadedAt;
        this.evaluateUsageAlert(this.usage, this.limits);
      } catch (e) {
        if (uReq !== this.usageReq) return;
        this.error = String(e?.message ?? e);
      } finally {
        if (uReq === this.usageReq) this.usageLoading = false;
        cx.notify();
      }
    });
  }

  ingestLimitsResult(res) {
    if (res?.code === 0 && res.stdout?.trim()) {
      try {
        const lp = JSON.parse(res.stdout.trim());
        if (lp && lp.ok) {
          this.limits = lp;
          this.limitsError = null;
          return lp;
        }
        this.limitsError = String(lp?.error ?? "Could not read live quota limits.");
      } catch {
        this.limitsError = "Could not parse live quota limits response.";
      }
    } else {
      const msg = (res?.stderr || res?.stdout || "").trim().split("\n").pop();
      this.limitsError = msg || "Could not refresh live quota limits.";
    }
    return null;
  }

  refreshLimitsData(cx, opts = {}) {
    const force = Boolean(opts.force);
    if (this.limitsLoading) return;
    const lReq = ++this.limitsReq;
    this.limitsLoading = true;
    this.limitsError = null;
    cx.notify();

    // Two-phase load: snapshot returns the disk-cached Antigravity quota in
    // <100ms; if it is stale (or Refresh was clicked), agy usage --json runs
    // afterwards without blocking Cost/Tokens or the cached Limits view.
    cx.spawn(async (cx) => {
      try {
        const py = await pythonCommand();
        const call = (mode) => exec(py.cmd, [...py.prefix, "-c", LIMITS_SCRIPT, mode], { timeout: 35000 })
          .catch((e) => ({ code: -1, stdout: "", stderr: String(e?.message ?? e) }));
        const snapRes = await call("snapshot");
        if (lReq !== this.limitsReq) return;
        const snap = this.ingestLimitsResult(snapRes);
        if (snap) {
          this.limitsLoadedAt = Number(snap.agyCachedAt) > 0 ? Number(snap.agyCachedAt) * 1000 : Date.now();
          this.loaded = true;
          this.loadedAt = Date.now();
          this.evaluateUsageAlert(this.usage, this.limits);
          cx.notify();
          const needRefresh = Boolean(snap.agyFound) && !snap.agyCalled && (force || Boolean(snap.agyStale));
          if (needRefresh) {
            this.limitsRefreshing = true;
            cx.notify();
            const freshRes = await call("refresh");
            if (lReq !== this.limitsReq) return;
            const fresh = this.ingestLimitsResult(freshRes);
            if (fresh) {
              this.limitsLoadedAt = Date.now();
              this.loaded = true;
              this.loadedAt = Date.now();
              this.evaluateUsageAlert(this.usage, this.limits);
            }
          }
        }
      } catch (e) {
        if (lReq !== this.limitsReq) return;
        this.limitsError = String(e?.message ?? e);
      } finally {
        if (lReq === this.limitsReq) {
          this.limitsLoading = false;
          this.limitsRefreshing = false;
          this.loadedAt = Date.now();
        }
        cx.notify();
      }
    });
  }

  runSearch(cx) {
    if (checking() || !this.searchInput) return;
    const q = String(this.searchInput.value() ?? "").trim();
    this.searchQuery = q;
    this.searchError = null;
    this.searchTruncated = false;
    if (!q) { this.searchState = "idle"; this.searchResults = []; this.searchReq++; cx.notify(); return; }
    const loc = location();
    const req = ++this.searchReq;
    this.searchState = "loading";
    this.searchResults = [];
    cx.spawn(async (cx) => {
      try {
        let r;
        try {
          r = await exec("rg", ["-n", "--no-heading", "--color", "never", "--smart-case", "-F", "-M", "240", "-m", "25", "--", q], { cwd: loc.cwd, on: loc.on, timeout: 20000 });
        } catch (e) {
          throw new Error("ripgrep (rg) is not installed, or the project folder cannot be read.");
        }
        if (req !== this.searchReq) return;
        if (r.code === 1) { this.searchResults = []; this.searchState = "done"; this.searchTruncated = false; return; }
        if (r.code !== 0) {
          const msg = (r.stderr || r.stdout || "").trim().split("\n")[0] || `rg exited with code ${r.code}`;
          throw new Error(msg);
        }
        const lines = r.stdout.split("\n").filter(Boolean);
        this.searchTruncated = lines.length > 160;
        const results = [];
        for (const line of lines.slice(0, 160)) {
          const m = /^(.+?):(\d+):(.*)$/.exec(line);
          if (!m) continue;
          results.push({ file: m[1], line: Number(m[2]), text: m[3].replace(/\s+/g, " ").trim().slice(0, 300) });
        }
        this.searchResults = results;
        this.searchState = "done";
      } catch (e) {
        if (req !== this.searchReq) return;
        this.searchError = String(e?.message ?? e);
        this.searchState = "error";
      } finally {
        if (req === this.searchReq) cx.notify();
      }
    });
  }

  evaluateUsageAlert(data, limitsData = this.limits) {
    const budgetId = shared("meherdr.usageBudget") || "off";
    const budget = USAGE_BUDGETS.find((b) => b.id === budgetId) ?? USAGE_BUDGETS[0];
    const alerts = [];
    // 1. Live per-provider limit windows >= 90%
    for (const p of (limitsData?.providers ?? [])) {
      let worst = null;
      for (const l of (p.limits ?? [])) {
        if (l.disabled) continue;
        const pct = Math.round(Number(l.pct) || 0);
        if (pct >= 90 && (!worst || pct > worst.pct)) {
          worst = { provider: p.name || providerName(p.id), id: p.id, pct, label: `${l.label} (${pct}%)`, kind: "quota", at: Date.now() };
        }
      }
      if (worst) alerts.push(worst);
    }
    // 2. External override (if set)
    const extPct = Number(shared("meherdr.usagePct"));
    if (Number.isFinite(extPct) && extPct >= 90 && !alerts.length) {
      alerts.push({ provider: "Quota", id: "quota", pct: Math.round(extPct), label: `${Math.round(extPct)}% quota`, kind: "quota", at: Date.now() });
    }
    // 3. Optional daily budget per provider (from 24h range + OpenCode subproviders)
    const r24 = data?.ranges?.["24h"];
    const seenIds = new Set(alerts.map((a) => a.id));
    if (budget.kind && r24) {
      for (const prov of (r24.providers ?? [])) {
        const used = budget.kind === "cost" ? (Number(prov.cost) || 0) : (Number(prov.tokens) || 0);
        const pct = Math.round((used / budget.limit) * 100);
        if (pct >= 90 && !seenIds.has(prov.id)) {
          const usedText = budget.kind === "cost" ? `$${used.toFixed(2)}` : fmtCompact(used);
          alerts.push({ provider: providerName(prov.id), id: prov.id, pct, used, limit: budget.limit, label: `${usedText} / ${budget.label}`, kind: budget.kind, at: Date.now() });
          seenIds.add(prov.id);
        }
      }
      for (const sp of (limitsData?.subproviders ?? [])) {
        const used = budget.kind === "cost" ? (Number(sp.cost24) || 0) : (Number(sp.tok24) || 0);
        const pct = Math.round((used / budget.limit) * 100);
        if (pct >= 90 && !seenIds.has(sp.id)) {
          const usedText = budget.kind === "cost" ? `$${used.toFixed(2)}` : fmtCompact(used);
          alerts.push({ provider: providerName(sp.id), id: sp.id, pct, used, limit: budget.limit, label: `${usedText} / ${budget.label}`, kind: budget.kind, at: Date.now() });
          seenIds.add(sp.id);
        }
      }
    }
    const prevAlerts = Array.isArray(shared("meherdr.usageAlerts")) ? shared("meherdr.usageAlerts") : [];
    const prevKey = prevAlerts.map((a) => `${a.id}:${a.pct}`).join("|");
    const nextKey = alerts.map((a) => `${a.id}:${a.pct}`).join("|");
    if (nextKey !== prevKey) {
      setShared("meherdr.usageAlerts", alerts);
    }
    const top = alerts.length ? [...alerts].sort((a, b) => b.pct - a.pct)[0] : null;
    const prevTop = shared("meherdr.usageAlert");
    const wasAlert = prevTop && typeof prevTop === "object" && Number(prevTop.pct) >= 90;
    if (top) {
      setShared("meherdr.usageAlert", top);
      if (!wasAlert) {
        notify({ title: `${top.provider} usage warning (${top.pct}%)`, body: top.label, level: "warning" });
      }
    } else if (wasAlert) {
      setShared("meherdr.usageAlert", null);
    }
  }

  fmtUsd(v) {
    const n = Number(v) || 0;
    return n >= 1000 ? `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : `$${n.toFixed(2)}`;
  }

  fmtShortDay(iso) {
    if (!iso || iso.length < 10) return iso || "";
    const months = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
    const m = Number(iso.slice(5, 7));
    const d = Number(iso.slice(8, 10));
    return `${months[(m - 1) % 12] ?? ""} ${d}`.trim();
  }

  renderChart(t, days, mode, providers) {
    if (!days || !days.length) return null;
    const isCost = mode === "cost";
    const maxVal = Math.max(isCost ? 0.01 : 1, ...days.map((d) => isCost ? (Number(d.cost) || 0) : (Number(d.tokens) || 0)));
    const provOrder = providers.map((p) => p.id);
    const chartH = 88;
    const startLbl = this.fmtShortDay(days[0]?.day);
    const midLbl = days.length > 2 ? this.fmtShortDay(days[Math.floor(days.length / 2)]?.day) : "";
    const endLbl = days.length > 1 ? this.fmtShortDay(days[days.length - 1]?.day) : "";
    return v_flex().flex_none().gap(4).p(10).rounded(8).bg(t.raised).border_1().border_color(t.border)
      .child(h_flex().items_center().justify_between()
        .child(div().text_size(11).font_medium().text_color(t.muted).child(isCost ? "Daily cost" : "Daily processed tokens"))
        .child(div().text_size(10.2).text_color(t.dim).child(isCost ? this.fmtUsd(maxVal) : fmtCompact(maxVal))))
      .child(h_flex().h(chartH).w_full().items_end().gap(days.length > 35 ? 1 : 2).pt(4).border_b(1).border_color(t.border)
        .children(days.map((d) => {
          const total = isCost ? (Number(d.cost) || 0) : (Number(d.tokens) || 0);
          const colH = total > 0 ? Math.max(2, Math.round((total / maxVal) * (chartH - 6))) : 0;
          const tip = `${d.day}: ${isCost ? this.fmtUsd(d.cost) : fmtCompact(d.tokens)}`;
          const segments = [];
          for (const pid of provOrder) {
            const pv = d.providers?.[pid];
            const val = pv ? (isCost ? (Number(pv.cost) || 0) : (Number(pv.tokens) || 0)) : 0;
            if (val > 0 && total > 0) {
              const sh = Math.max(1, Math.round((val / total) * colH));
              segments.push(div().w_full().h(sh).bg(providerColor(pid, t)));
            }
          }
          return v_flex().id(`u-day-${d.day}`).flex_1().min_w(2).h_full().justify_end().tooltip(tip)
            .when(segments.length > 0, (el) => el.child(v_flex().w_full().overflow_hidden().rounded_t(2).children(segments)))
            .when(segments.length === 0, (el) => el.child(div().w_full().h(1).bg(t.border)));
        })))
      .child(h_flex().justify_between().text_size(9.8).text_color(t.dim)
        .child(div().child(startLbl))
        .when(Boolean(midLbl), (el) => el.child(div().child(midLbl)))
        .child(div().child(endLbl)));
  }

  usageCostTokensContent(t, mode) {
    const isCost = mode === "cost";
    const out = [];
    if (this.error) out.push(banner(t, this.error));
    const r = this.usage?.ranges?.[this.range] ?? { cost: 0, cacheSavings: 0, sessions: 0, tokens: {}, providers: [], models: [], days: [] };
    const tok = r.tokens ?? {};
    const processed = Number(tok.processed) || 0;
    const cached = Number(tok.cached) || 0;
    const uncached = Number(tok.uncached) || 0;
    const output = Number(tok.output) || 0;
    const reasoning = Number(tok.reasoning) || 0;
    const otherOutput = Math.max(0, output - reasoning);
    const totalCost = Number(r.cost) || 0;
    const cacheSavings = Number(r.cacheSavings) || 0;
    const providers = Array.isArray(r.providers) ? r.providers : [];
    const models = Array.isArray(r.models) ? r.models : [];
    const days = Array.isArray(r.days) ? r.days : [];

    // Hero total + per-provider breakdown
    const heroVal = isCost ? this.fmtUsd(totalCost) : fmtCompact(processed);
    const heroSub = isCost
      ? `${fmtFull(r.sessions)} session${r.sessions === 1 ? "" : "s"} · API estimate`
      : `${fmtFull(r.sessions)} session${r.sessions === 1 ? "" : "s"} · ${RANGE_LABEL[this.range] ?? this.range}`;
    out.push(v_flex().flex_none().px(12).pt(12).gap(10)
      .child(v_flex().gap(2)
        .child(div().text_size(26).font_bold().text_color(t.foreground).child(heroVal))
        .child(div().text_size(11).text_color(t.dim).child(heroSub)))
      .when(providers.length > 0, (el) => el.child(v_flex().gap(6)
        .children(providers.map((p) => {
          const shareBase = isCost ? totalCost : processed;
          const shareVal = isCost ? (Number(p.cost) || 0) : (Number(p.tokens) || 0);
          const pct = shareBase > 0 ? (shareVal / shareBase * 100) : 0;
          const col = providerColor(p.id, t);
          return v_flex().gap(1)
            .child(h_flex().gap(6).items_center()
              .child(div().size(7).rounded_full().flex_none().bg(col))
              .child(div().text_size(12).font_medium().text_color(t.foreground).child(providerName(p.id)))
              .child(div().text_size(10.8).text_color(t.dim).child(`${fmtFull(p.sessions)} sess`))
              .child(div().flex_1())
              .child(div().text_size(12).font_semibold().text_color(t.foreground).child(isCost ? this.fmtUsd(p.cost) : fmtCompact(p.tokens))))
            .child(div().pl(13).text_size(10.5).text_color(t.dim)
              .child(isCost
                ? `${pct.toFixed(1)}% of cost · ${fmtCompact(p.tokens)} tokens`
                : `${pct.toFixed(1)}% of tokens · ${this.fmtUsd(p.cost)}`));
        })))));

    // Daily chart
    const chart = this.renderChart(t, days, mode, providers);
    if (chart) out.push(div().px(12).pt(10).flex_none().child(chart));

    // Totals row
    const metric = (label, value) => v_flex().flex_1().min_w(0).gap(1)
      .child(div().text_size(10).text_color(t.dim).truncate().child(label))
      .child(div().text_size(12.2).font_semibold().text_color(t.foreground).truncate().child(value));
    out.push(v_flex().flex_none().px(12).pt(12).gap(6)
      .child(div().text_size(11.2).font_semibold().text_color(t.muted).child("Totals"))
      .child(h_flex().gap(6).items_start()
        .child(metric("Processed", fmtCompact(processed)))
        .child(metric("Cached", fmtCompact(cached)))
        .child(metric("Uncached", fmtCompact(uncached))))
      .child(h_flex().gap(6).items_start()
        .child(metric("Output", fmtCompact(output)))
        .child(metric("Cache savings", this.fmtUsd(cacheSavings)))
        .child(metric("Thinking", fmtCompact(reasoning)))));

    // Distribution bar
    if (isCost && providers.length > 0 && totalCost > 0) {
      out.push(v_flex().flex_none().px(12).pt(10).gap(5)
        .child(div().text_size(11.2).font_semibold().text_color(t.muted).child("Cost by provider"))
        .child(h_flex().h(6).w_full().rounded(3).overflow_hidden().bg(t.hover)
          .children(providers.filter((p) => (Number(p.cost) || 0) > 0).map((p) =>
            div().h_full().flex_grow(Math.max(1, Math.round((Number(p.cost) || 0) / totalCost * 1000))).bg(providerColor(p.id, t)))))
        .child(h_flex().gap(10).flex_wrap().text_size(10.4).text_color(t.dim)
          .children(providers.map((p) => h_flex().gap(4).items_center()
            .child(div().size(6).rounded(2).bg(providerColor(p.id, t)))
            .child(`${providerName(p.id)} ${this.fmtUsd(p.cost)}`)))));
    } else if (!isCost && processed > 0) {
      const segs = [
        { label: "Input", val: uncached, color: t.ansi4 },
        { label: "Cache read", val: cached, color: t.muted },
        { label: "Thinking", val: reasoning, color: t.ansi5 },
        { label: "Other output", val: otherOutput, color: t.foreground },
      ].filter((s) => s.val > 0);
      out.push(v_flex().flex_none().px(12).pt(10).gap(5)
        .child(div().text_size(11.2).font_semibold().text_color(t.muted).child("Tokens by type"))
        .child(h_flex().h(6).w_full().rounded(3).overflow_hidden().bg(t.hover)
          .children(segs.map((s) => div().h_full().flex_grow(Math.max(1, Math.round(s.val / processed * 1000))).bg(s.color))))
        .child(h_flex().gap(10).flex_wrap().text_size(10.4).text_color(t.dim)
          .children(segs.map((s) => h_flex().gap(4).items_center()
            .child(div().size(6).rounded(2).bg(s.color))
            .child(`${s.label} ${fmtCompact(s.val)}`)))));
    }

    // Breakdown table (Model | Day)
    out.push(h_flex().flex_none().px(12).pt(14).pb(4).items_center()
      .child(div().text_size(11.2).font_semibold().text_color(t.muted).child("Breakdown"))
      .child(div().flex_1())
      .child(segmented(t, "meherdr-usage-brk", [{ id: "model", label: "Model" }, { id: "day", label: "Day" }], this.breakdown, (id, cx) => { this.breakdown = id; cx.notify(); })));

    if (this.breakdown === "day") {
      const revDays = [...days].reverse();
      const base = isCost ? totalCost : processed;
      out.push(h_flex().flex_none().px(12).py(4).border_b(1).border_color(t.border).text_size(10).text_color(t.dim)
        .child(div().flex_1().child("Day"))
        .child(div().w(62).text_right().child("Cost"))
        .child(div().w(44).text_right().child("Share"))
        .child(div().w(54).text_right().child("Tokens")));
      for (const d of revDays) {
        const val = isCost ? (Number(d.cost) || 0) : (Number(d.tokens) || 0);
        const pct = base > 0 ? (val / base * 100) : 0;
        out.push(h_flex().flex_none().px(12).py(6).border_b(1).border_color(t.border).items_center().text_size(11.2)
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(d.day))
          .child(div().w(62).text_right().font_medium().text_color(t.foreground).child(this.fmtUsd(d.cost)))
          .child(div().w(44).text_right().text_color(t.dim).child(`${pct.toFixed(1)}%`))
          .child(div().w(54).text_right().text_color(t.muted).child(fmtCompact(d.tokens))));
      }
    } else {
      const sorted = isCost
        ? [...models].sort((a, b) => (b.cost - a.cost) || (b.tokens - a.tokens))
        : [...models].sort((a, b) => (b.tokens - a.tokens) || (b.cost - a.cost));
      const base = isCost ? totalCost : processed;
      out.push(h_flex().flex_none().px(12).py(4).border_b(1).border_color(t.border).text_size(10).text_color(t.dim)
        .child(div().w(18).child("#"))
        .child(div().flex_1().child("Model"))
        .child(div().w(62).text_right().child("Cost"))
        .child(div().w(44).text_right().child("Share"))
        .child(div().w(54).text_right().child("Tokens")));
      sorted.slice(0, 20).forEach((m, i) => {
        const val = isCost ? (Number(m.cost) || 0) : (Number(m.tokens) || 0);
        const pct = base > 0 ? (val / base * 100) : 0;
        const barW = Math.min(100, Math.max(pct > 0 ? 2 : 0, Math.round(pct * 2)));
        const col = providerColor(m.provider, t);
        out.push(h_flex().flex_none().px(12).py(6).border_b(1).border_color(t.border).items_center().text_size(11.2)
          .child(div().w(18).flex_none().text_size(10.2).text_color(t.dim).child(String(i + 1)))
          .child(v_flex().flex_1().min_w(0).pr(6).gap(3)
            .child(h_flex().gap(5).items_center().min_w(0)
              .child(div().size(6).rounded_full().flex_none().bg(col))
              .child(div().min_w(0).truncate().text_color(t.foreground).child(m.model)))
            .child(div().h(2).w_full().rounded(1).bg(t.hover)
              .child(div().h(2).rounded(1).bg(col).w(`${barW}%`))))
          .child(div().w(62).flex_none().text_right().font_medium()
            .text_color(m.priced ? t.foreground : t.dim)
            .child(m.priced ? this.fmtUsd(m.cost) : "Unpriced"))
          .child(div().w(44).flex_none().text_right().text_color(t.dim).child(`${pct.toFixed(1)}%`))
          .child(div().w(54).flex_none().text_right().text_color(t.muted).child(fmtCompact(m.tokens))));
      });
    }

    if (!providers.length && !models.length) {
      out.push(stateBox(t, {
        icon: "mods/meherdr-tools/usage.svg", title: "No usage in this range",
        body: "No provider usage records matched this date range.",
      }));
    }
    out.push(div().h(14).flex_none());
    return out;
  }

  usageLimitsContent(t) {
    const out = [];
    const liveProviders = this.limits?.providers ?? [];
    const errs = this.limits?.errors ?? [];
    const r24 = this.usage?.ranges?.["24h"];
    const budgetId = shared("meherdr.usageBudget") || "off";
    const budget = USAGE_BUDGETS.find((b) => b.id === budgetId) ?? USAGE_BUDGETS[0];

    // Summary bar
    const totalCrit = liveProviders.reduce(
      (n, p) => n + (p.limits ?? []).filter((l) => !l.disabled && Math.round(Number(l.pct) || 0) >= 90).length,
      0,
    );
    const limitsAt = this.limitsLoadedAt || this.loadedAt;
    if (liveProviders.length || limitsAt) {
      out.push(h_flex().flex_none().px(14).pt(12).pb(2).gap(8).items_center()
        .child(div().text_size(11).text_color(t.muted)
          .child(`${liveProviders.length} live provider${liveProviders.length === 1 ? "" : "s"}`))
        .when(totalCrit > 0, (el) => el.child(pill(t, `${totalCrit} at limit`, t.blocked)))
        .when(liveProviders.length > 0 && totalCrit === 0, (el) => el.child(pill(t, "All healthy", t.done)))
        .child(div().flex_1())
        .when(this.limitsRefreshing || (this.limitsLoading && Boolean(this.limits)), (el) => el.child(spinner(t, 10)))
        .when(Boolean(limitsAt), (el) => el.child(div().text_size(10.5).text_color(t.dim).child(`updated ${relTime(limitsAt)}`))));
    }

    // Live quota providers — compact single card per provider (Breakdown style)
    if (liveProviders.length) {
      for (const p of liveProviders) {
        const col = providerColor(p.id, t);
        const pCrit = (p.limits ?? []).filter((l) => !l.disabled && Math.round(Number(l.pct) || 0) >= 90).length;
        out.push(v_flex().flex_none().mx(14).mt(10).rounded(10).bg(t.raised).border_1().border_color(pCrit > 0 ? t.blocked + "66" : t.border).overflow_hidden()
          .child(h_flex().px(12).py(8).gap(7).items_center().bg(t.chrome).border_b(1).border_color(t.border)
            .child(div().size(7).rounded_full().flex_none().bg(col))
            .child(div().text_size(12).font_semibold().text_color(t.foreground).child(p.name || providerName(p.id)))
            .child(div().flex_1())
            .when(pCrit > 0, (el) => el.child(pill(t, `${pCrit} at limit`, t.blocked)))
            .when(pCrit === 0, (el) => el.child(div().text_size(10.2).text_color(t.dim).child("Healthy"))))
          .children((p.limits ?? []).map((l, idx) => {
            const disabled = Boolean(l.disabled);
            // Antigravity limits are stored as used %; its own /usage view
            // reports "Limit Remaining", so show the same remaining % here.
            const usedPct = disabled ? 0 : Math.max(0, Math.min(100, Math.round(Number(l.pct) || 0)));
            const remainingPct = Math.max(0, 100 - usedPct);
            const showRemaining = p.id === "antigravity";
            const shownPct = showRemaining ? remainingPct : usedPct;
            const isCrit = !disabled && usedPct >= 90;
            const isWarn = !disabled && usedPct >= 70 && usedPct < 90;
            const barPct = showRemaining ? remainingPct : usedPct;
            const barCol = isCrit ? t.blocked : isWarn ? t.ansi3 : col;
            return v_flex().flex_none().px(12).py(8).gap(5)
              .when(idx > 0, (el) => el.border_t(1).border_color(t.border))
              .when(isCrit, (el) => el.bg(t.blocked + "10"))
              .child(h_flex().gap(8).items_center()
                .child(div().flex_1().min_w(0).truncate().text_size(11.6).font_medium().text_color(disabled ? t.dim : t.foreground).child((p.id === "antigravity" && AGY_LIMIT_LABELS[l.id]) || l.label || "Quota"))
                .when(!disabled && Boolean(l.reset), (el) => el.child(div().flex_none().px(5).py(1).rounded(4).bg(t.surface).text_size(9.8).text_color(t.dim).child(`↻ ${l.reset}`)))
                .when(disabled, (el) => el.child(div().flex_none().px(5).py(1).rounded(4).bg(t.surface).text_size(9.8).text_color(t.dim).child("Disabled")))
                .when(!disabled, (el) => el.child(div().w(60).flex_none().text_right().text_size(12).font_semibold()
                  .text_color(isCrit ? t.blocked : isWarn ? t.ansi3 : t.foreground).child(showRemaining ? `${shownPct}% left` : `${shownPct}%`))))
              .when(!disabled, (el) => el.child(div().h(4).w_full().rounded(2).bg(t.surface).overflow_hidden()
                .child(div().h_full().rounded(2).bg(barCol).w(`${Math.max(barPct > 0 ? 2 : 0, barPct)}%`))))
              .when(disabled, (el) => el.child(div().text_size(10).text_color(t.dim).child("Paused while weekly limit is reached")));
          })));
      }
    } else {
      const errMsg = String(errs[0]?.message || this.limitsError || "");
      const needsLogin = /sign in|login|auth/i.test(errMsg);
      out.push(v_flex().flex_none().mx(14).mt(14).p(14).gap(8).rounded(10).bg(t.raised).border_1().border_color(t.border)
        .child(h_flex().gap(7).items_center()
          .child(svg("mods/meherdr-tools/usage.svg").size(15).flex_none().text_color(t.muted))
          .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child("Live quota limits unavailable")))
        .child(div().text_size(11.5).line_height("17px").text_color(t.muted)
          .child(needsLogin
            ? `${errMsg} — run \`agy login\` once in your terminal; after that, Herdr calls \`agy usage --json\` automatically.`
            : (errMsg || "Run `agy login` once in your terminal to enable automatic Antigravity quota limits.")))
        .child(h_flex().pt(2).gap(6).items_center()
          .child(button(t, "meherdr-limits-retry", "Retry", (_e, cx) => this.refreshUsage(cx, { force: true })))));
    }

    // 24h budget per provider (only when enabled)
    if (budget.kind && r24?.providers?.length) {
      out.push(v_flex().flex_none().px(14).pt(16).gap(8)
        .child(h_flex().items_center().justify_between()
          .child(div().text_size(11.5).font_semibold().text_color(t.muted).child("Daily budget"))
          .child(div().text_size(10.5).text_color(t.dim).child(`limit: ${budget.label}`)))
        .child(v_flex().rounded(10).bg(t.raised).border_1().border_color(t.border).overflow_hidden()
          .children(r24.providers.map((p, idx) => {
            const used = budget.kind === "cost" ? (Number(p.cost) || 0) : (Number(p.tokens) || 0);
            const pct = Math.round((used / budget.limit) * 100);
            const barCol = pct >= 90 ? t.blocked : pct >= 70 ? t.ansi3 : providerColor(p.id, t);
            return v_flex().flex_none().px(12).py(10).gap(6)
              .when(idx > 0, (el) => el.border_t(1).border_color(t.border))
              .child(h_flex().gap(7).items_center()
                .child(div().size(7).rounded_full().flex_none().bg(providerColor(p.id, t)))
                .child(div().flex_1().text_size(12).font_medium().text_color(t.foreground).child(providerName(p.id)))
                .child(div().text_size(11).text_color(t.dim).child(budget.kind === "cost" ? this.fmtUsd(used) : fmtCompact(used)))
                .child(div().w(38).text_right().text_size(12).font_semibold().text_color(barCol).child(`${pct}%`)))
              .child(div().h(6).w_full().rounded(3).bg(t.surface).overflow_hidden()
                .child(div().h_full().rounded(3).bg(barCol).w(`${Math.min(100, Math.max(pct > 0 ? 2 : 0, pct))}%`)));
          }))));
    }

    // OpenCode subproviders — crisp compact table
    const subproviders = this.limits?.subproviders ?? [];
    if (subproviders.length) {
      out.push(v_flex().flex_none().px(14).pt(16).gap(8)
        .child(h_flex().items_center().justify_between()
          .child(div().text_size(11.5).font_semibold().text_color(t.muted).child("OpenCode providers"))
          .child(div().text_size(10.5).text_color(t.dim).child("local token usage")))
        .child(v_flex().rounded(10).bg(t.raised).border_1().border_color(t.border).overflow_hidden()
          .child(h_flex().px(12).py(7).bg(t.chrome).border_b(1).border_color(t.border).text_size(10.2).font_medium().text_color(t.dim)
            .child(div().flex_1().child("Provider"))
            .child(div().w(54).text_right().child("24h"))
            .child(div().w(54).text_right().child("7d"))
            .child(div().w(58).text_right().child("All")))
          .children(subproviders.map((sp, idx) => {
            const col = providerColor(sp.id, t);
            const hasActivity = (sp.tokAll || 0) > 0;
            const used = budget.kind === "cost" ? (Number(sp.cost24) || 0) : (Number(sp.tok24) || 0);
            const pct = budget.kind ? Math.round((used / budget.limit) * 100) : null;
            const isCrit = pct !== null && pct >= 90;
            return h_flex().flex_none().px(12).py(8).gap(6).items_center()
              .when(idx > 0, (el) => el.border_t(1).border_color(t.border))
              .when(isCrit, (el) => el.bg(t.blocked + "14"))
              .child(h_flex().flex_1().min_w(0).gap(7).items_center()
                .child(div().size(7).rounded_full().flex_none().bg(col).opacity(hasActivity ? 1 : 0.45))
                .child(v_flex().min_w(0).flex_1()
                  .child(div().truncate().text_size(11.8).font_medium().text_color(hasActivity ? t.foreground : t.dim).child(providerName(sp.id)))
                  .child(div().text_size(9.8).text_color(t.dim)
                    .child(`${sp.sessions} sess${sp.costAll > 0 ? ` · ${this.fmtUsd(sp.costAll)}` : ""}`))))
              .child(div().w(54).flex_none().text_right().text_size(11.2)
                .text_color(isCrit ? t.blocked : sp.tok24 > 0 ? t.foreground : t.dim)
                .child(sp.tok24 > 0 ? fmtCompact(sp.tok24) : "—"))
              .child(div().w(54).flex_none().text_right().text_size(11.2)
                .text_color(sp.tok7d > 0 ? t.muted : t.dim)
                .child(sp.tok7d > 0 ? fmtCompact(sp.tok7d) : "—"))
              .child(div().w(58).flex_none().text_right().text_size(11.2)
                .text_color(sp.tokAll > 0 ? t.muted : t.dim)
                .child(sp.tokAll > 0 ? fmtCompact(sp.tokAll) : "—"));
          }))));
    }

    // Alert threshold card
    out.push(v_flex().flex_none().mx(14).mt(16).p(12).gap(8).rounded(10).bg(t.raised).border_1().border_color(t.border)
      .child(div().text_size(11).font_medium().text_color(t.muted).child("Daily alert threshold (≥90% per provider)"))
      .child(h_flex().gap(5).items_center().flex_wrap()
        .children(USAGE_BUDGETS.map((b) => {
          const on = budgetId === b.id;
          return div().id(`meherdr-budget-${b.id}`).h(23).px(8).flex_none().flex().items_center().rounded(5).cursor_pointer().text_size(10.8)
            .when(on, (el) => el.bg(t.selected).text_color(t.foreground).font_semibold())
            .when(!on, (el) => el.bg(t.surface).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
            .on_click((_e, cx) => {
              setShared("meherdr.usageBudget", b.id);
              this.evaluateUsageAlert(this.usage, this.limits);
              cx.notify();
            })
            .child(b.label);
        }))));

    // Notes footer
    const notes = this.limits?.notes ?? [];
    if (notes.length) {
      out.push(v_flex().flex_none().px(14).pt(10).gap(2)
        .children(notes.map((n) => div().text_size(10.2).text_color(t.dim).child(`· ${n}`))));
    }

    out.push(div().h(16).flex_none());
    return out;
  }

  usageSearchBody(t) {
    const q = this.searchQuery;
    if (this.searchState === "error") {
      return [stateBox(t, {
        icon: "mods/workspace-chrome/search.svg", tone: "error", title: "Search failed",
        body: this.searchError, action: "Retry", id: "meherdr-usages-retry",
        onAction: (_e, cx) => this.runSearch(cx),
      })];
    }
    if (this.searchState === "loading") return [loadingState(t, `Finding usages of “${q}”…`)];
    if (this.searchState === "idle") {
      const loc = location();
      return [stateBox(t, {
        icon: "mods/workspace-chrome/search.svg", title: "Find usages",
        body: "Search the active project for a symbol or text with ripgrep. Press Enter in the search box to run it.",
        note: `Folder: ${baseName(loc.cwd)}${loc.on ? " on " + loc.on : ""}`,
      })];
    }
    if (!this.searchResults.length) {
      return [stateBox(t, {
        icon: "mods/workspace-chrome/search.svg", title: `No usages of “${q}”`,
        body: "Try a shorter symbol or switch to another active project.",
        action: "Search again", id: "meherdr-usages-again",
        onAction: (_e, cx) => this.runSearch(cx),
      })];
    }
    const out = [];
    const mono = settings().font_family ?? "JetBrains Mono";
    out.push(h_flex().flex_none().px(12).pt(8).pb(4).gap(6).items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(11.2).text_color(t.muted)
        .child(`${this.searchResults.length}${this.searchTruncated ? "+" : ""} usages of “${q}”`))
      .child(div().flex_none().text_size(10.8).text_color(t.dim).child(baseName(location().cwd))));
    let lastFile = null;
    let shown = 0;
    for (const r of this.searchResults) {
      if (shown >= 140) break;
      if (r.file !== lastFile) {
        lastFile = r.file;
        const parts = r.file.split("/");
        const name = parts.pop();
        const dir = parts.join("/");
        out.push(h_flex().flex_none().px(12).pt(8).pb(3).gap(5).items_center().min_w(0)
          .child(div().min_w(0).truncate().text_size(11.2).font_medium().text_color(t.foreground).child(name))
          .when(Boolean(dir), (el) => el.child(div().min_w(0).truncate().text_size(10.8).text_color(t.dim).child(dir))));
      }
      out.push(h_flex().flex_none().px(12).min_h(22).py(1).gap(8).items_start()
        .child(div().w(36).flex_none().text_right().text_size(10.8).text_color(t.dim).font_family(mono).child(String(r.line)))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).font_family(mono).text_color(t.muted).child(r.text || " ")));
      shown++;
    }
    if (this.searchTruncated || this.searchResults.length > shown) {
      out.push(div().px(12).py(8).text_size(11).text_color(t.dim).child(`Showing the first ${shown} matches. Refine the search to see more.`));
    }
    out.push(div().h(12).flex_none());
    return out;
  }

  renderUsage(cx, t) {
    this.maybeActivate(cx);
    const inSearch = this.mode === "usages";
    const isRefreshing = this.mode === "limits" ? this.limitsLoading : this.usageLoading;
    const modeLoading = this.mode === "limits" ? (this.limitsLoading && !this.limits) : (this.usageLoading && !this.usageLoaded);
    const head = v_flex().flex_none().border_b(1).border_color(t.border)
      .child(h_flex().h(38).px(12).gap(8).items_center()
        .child(svg("mods/meherdr-tools/usage.svg").size(15).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_medium().text_color(t.foreground)
          .child(inSearch ? "Find usages" : "Usage"))
        .when(!inSearch && isRefreshing && this.loaded, (el) => el.child(spinner(t, 12)))
        .child(iconButton(t, "meherdr-usage-search-toggle", "mods/workspace-chrome/search.svg", inSearch ? "Back to Usage" : "Find usages", (_e, cx) => {
          this.mode = inSearch ? "cost" : "usages";
          cx.notify();
        }, { active: inSearch }))
        .when(!inSearch, (el) => el.child(iconButton(t, "meherdr-usage-refresh", "mods/meherdr-tools/refresh.svg", "Refresh usage", (_e, cx) => this.refreshUsage(cx, { force: true }), { spin: isRefreshing }))))
      .when(!inSearch, (el) => el.child(h_flex().px(12).pb(8).gap(6).items_center()
        .child(segmented(t, "meherdr-usage-mode", USAGE_MODES, this.mode, (id, cx) => { this.mode = id; cx.notify(); }))
        .child(div().flex_1())
        .when(this.mode === "cost" || this.mode === "tokens", (x) => x.child(segmented(t, "meherdr-usage-range", USAGE_RANGES, this.range, (id, cx) => { this.range = id; cx.notify(); })))));
    let content;
    if (inSearch) {
      content = this.usageSearchBody(t);
    } else if (modeLoading) {
      content = [loadingState(t, this.mode === "limits" ? "Checking live limits…" : "Reading usage data…")];
    } else if (this.mode === "limits") {
      content = this.usageLimitsContent(t);
    } else if (!this.usage) {
      content = [stateBox(t, {
        icon: "mods/meherdr-tools/usage.svg", tone: this.error ? "error" : "muted",
        title: this.error ? "Couldn't read usage" : "No usage data",
        body: this.error ?? "Usage is read from local provider stores with nothing sent anywhere.",
        action: "Retry", id: "meherdr-usage-retry", onAction: (_e, cx) => this.refreshUsage(cx, { force: true }),
      })];
    } else {
      content = this.usageCostTokensContent(t, this.mode === "tokens" ? "tokens" : "cost");
    }
    return v_flex().id("meherdr-usage").size_full().min_h(0).text_color(t.foreground).text_size(13)
      .child(head)
      .when(inSearch && Boolean(this.searchInput), (el) => el.child(h_flex().id("meherdr-usage-search").mx(12).mt(8).h(34).flex_none().px(10).gap(8).items_center().rounded(8)
        .border_1().border_color(t.border).bg(t.input).cursor_text()
        .child(svg("mods/workspace-chrome/search.svg").size(14).flex_none().text_color(t.dim))
        .child(Input.new(this.searchInput).flex_1().h_full().text_size(12.5).text_color(t.foreground))
        .when(this.searchState === "loading", (x) => x.child(spinner(t, 12)))))
      .child(v_flex().id("meherdr-usage-list").flex_1().min_h(0).overflow_y_scrollbar().mode("hover").children(content));
  }

  // ---- Inbox ----

  eventFor(a, token, now, cardsByTab) {
    const card = cardsByTab.get(a.tab);
    return {
      key: `${a.address}|${token}`,
      address: a.address,
      space: a.space,
      tab: a.tab,
      status: a.status,
      at: now,
      since: a.since ?? null,
      title: card?.title ?? a.tab_name ?? "Conversation",
      spaceName: a.space_name ?? card?.space?.name ?? "Workspace",
      agent: a.program?.name ?? a.app ?? "agent",
    };
  }

  seedActivity() {
    const list = agents();
    const activity = activityLog();
    const keys = new Set(activity.map((e) => e && e.key).filter(Boolean));
    const now = Date.now();
    let cardsByTab = null;
    let changed = false;
    for (const a of list) {
      this.seen.set(a.address, tokenOf(a));
      if (a.status === "blocked" || a.status === "done") {
        const token = tokenOf(a);
        const key = `${a.address}|${token}`;
        if (keys.has(key)) continue;
        if (!cardsByTab) cardsByTab = new Map(conversationCards().map((c) => [c.tab.id, c]));
        activity.unshift(this.eventFor(a, token, now, cardsByTab));
        keys.add(key);
        changed = true;
      }
    }
    if (changed) {
      activity.sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0));
      setShared("meherdr.activity", activity.slice(0, 30));
    }
  }

  tickActivity(cx) {
    if (checking() || window()?.visible === false) return;
    const list = agents();
    const byAddr = new Map(list.map((a) => [a.address, a]));
    const now = Date.now();
    const fresh = [];
    for (const a of list) {
      const token = tokenOf(a);
      if (this.seen.get(a.address) !== token) {
        this.seen.set(a.address, token);
        if (a.status === "blocked" || a.status === "done") fresh.push({ a, token });
      }
    }
    const live = new Set(list.map((a) => a.address));
    for (const addr of [...this.seen.keys()]) if (!live.has(addr)) this.seen.delete(addr);

    const existing = activityLog();
    // Auto-clear alerts once the agent resumes working, becomes idle, or is gone.
    let pruned = existing.filter((e) => {
      if (!e || now - (Number(e.at) || 0) >= 7 * 86400000) return false;
      const cur = byAddr.get(e.address);
      if (!cur) return false;
      if (cur.status === "working" || cur.status === "idle") return false;
      return true;
    });
    let changed = pruned.length !== existing.length;
    if (fresh.length) {
      const cardsByTab = new Map(conversationCards().map((c) => [c.tab.id, c]));
      const keys = new Set(pruned.map((e) => e && e.key).filter(Boolean));
      for (const { a, token } of fresh) {
        const key = `${a.address}|${token}`;
        if (keys.has(key)) continue;
        pruned.unshift(this.eventFor(a, token, now, cardsByTab));
        keys.add(key);
        changed = true;
      }
    }
    if (changed) {
      pruned = pruned
        .sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))
        .slice(0, 30);
      setShared("meherdr.activity", pruned);
    }

    const dis = dismissedMap();
    const cleaned = {};
    let disChanged = false;
    for (const a of list) {
      if (dis[a.address] === tokenOf(a)) cleaned[a.address] = dis[a.address];
    }
    const oldKeys = Object.keys(dis);
    const newKeys = Object.keys(cleaned);
    if (oldKeys.length !== newKeys.length || newKeys.some((k) => cleaned[k] !== dis[k])) {
      setShared("meherdr.dismissed", cleaned);
      disChanged = true;
    }
    if (changed || disChanged) cx.notify();
  }

  inboxAttentionCard(t, c) {
    const a = c.agent;
    const blocked = c.status === "blocked";
    const color = blocked ? t.blocked : t.done;
    const space = c.space;
    const when = a?.since ?? c.tab.changed_at;
    return v_flex().id(`meherdr-inbox-need-${c.tab.id}`).flex_none().rounded(9).px(8).py(7).gap(4)
      .bg(t.raised).border_1().border_color(t.border).hover((s) => s.bg(t.selected)).cursor_pointer()
      .tooltip(`${space.name} / ${c.tab.name}`)
      .on_click((_e, cx) => { jumpToCard(c); cx.notify(); })
      .child(h_flex().gap(6).items_center()
        .child(avatar(t, space.name, spaceColor(space, c.spaceIndex, t), 16))
        .child(div().min_w(0).flex_1().truncate().text_size(11.3).text_color(t.muted).child(space.name))
        .when(Boolean(when), (el) => el.child(div().flex_none().text_size(10.8).text_color(t.dim).child(relTime(when)))))
      .child(h_flex().gap(7).items_center()
        .child(svg(blocked ? "mods/meherdr-tools/attention.svg" : "mods/workspace-chrome/circle-check.svg").size(14).flex_none().text_color(color))
        .child(div().flex_1().min_w(0).truncate().text_size(13).font_medium().text_color(t.foreground).child(c.title))
        .child(pill(t, blocked ? "Needs you" : "Done", color)))
      .child(h_flex().gap(6).items_center().pl(21)
        .child(svg("mods/workspace-chrome/branch.svg").size(11).flex_none().text_color(t.dim))
        .child(div().min_w(0).flex_1().truncate().text_size(11.2).text_color(t.dim).child(folderLabel(space)))
        .child(h_flex().id(`meherdr-inbox-dismiss-${a?.address ?? c.tab.id}`).h(22).px(7).flex_none().gap(4).items_center().rounded(6)
          .bg(t.hover).text_size(10.8).text_color(t.muted).hover((s) => s.bg(t.selected).text_color(t.foreground)).cursor_pointer()
          .tooltip(blocked ? "Dismiss until this agent needs you again" : "Mark as read")
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => { if (a) dismissAgent(a); cx.notify(); })
          .child(svg("mods/workspace-chrome/x.svg").size(10).flex_none())
          .child(blocked ? "Dismiss" : "Mark read")));
  }

  inboxWorkingCard(t, c) {
    const space = c.space;
    const since = c.tab.working_since ?? c.agent?.since ?? c.tab.changed_at;
    return v_flex().id(`meherdr-inbox-working-${c.tab.id}`).flex_none().rounded(8).px(8).py(6).gap(3).hover((s) => s.bg(t.hover)).cursor_pointer()
      .tooltip(`${space.name} / ${c.tab.name}`)
      .on_click((_e, cx) => { jumpToCard(c); cx.notify(); })
      .child(h_flex().gap(6).items_center()
        .child(avatar(t, space.name, spaceColor(space, c.spaceIndex, t), 16))
        .child(div().min_w(0).flex_1().truncate().text_size(11.3).text_color(t.muted).child(space.name))
        .when(Boolean(since), (el) => el.child(div().flex_none().text_size(10.8).text_color(t.dim).child(relTime(since)))))
      .child(h_flex().gap(7).items_center()
        .child(spinner(t, 13, t.working))
        .child(div().flex_1().min_w(0).truncate().text_size(12.6).font_medium().text_color(t.foreground).child(c.title))
        .child(div().flex_none().text_size(11).text_color(t.working).child("Working")));
  }

  inboxRecentRow(t, e, liveCard) {
    const blocked = e.status === "blocked";
    const color = blocked ? t.blocked : t.done;
    const icon = blocked ? "mods/meherdr-tools/attention.svg" : "mods/workspace-chrome/circle-check.svg";
    const canJump = Boolean(liveCard);
    return h_flex().id(`meherdr-inbox-recent-${e.key}`).flex_none().gap(8).items_center().rounded(8).px(8).py(5)
      .when(canJump, (el) => el.hover((s) => s.bg(t.hover)).cursor_pointer().on_click((_e, cx) => { jumpToCard(liveCard); cx.notify(); }))
      .tooltip(canJump ? `${e.spaceName} / ${e.title}` : `${e.spaceName} / ${e.title} (closed)`)
      .child(h_flex().size(20).flex_none().items_center().justify_center().rounded(6).bg(t.raised)
        .child(svg(icon).size(12).text_color(color)))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(h_flex().gap(6).items_center()
          .child(div().min_w(0).flex_1().truncate().text_size(12.2).text_color(canJump ? t.foreground : t.muted).child(e.title || "Conversation"))
          .child(div().flex_none().text_size(10.5).text_color(t.dim).child(relTime(e.at))))
        .child(h_flex().gap(5).items_center().text_size(10.8).text_color(t.dim)
          .child(div().flex_none().text_color(color).child(blocked ? "Needed you" : "Finished"))
          .child(div().flex_none().child("·"))
          .child(div().min_w(0).truncate().child(e.spaceName || "Workspace"))
          .when(Boolean(e.agent), (x) => x.child(div().flex_none().child("· " + e.agent)))));
  }

  inboxConversationRow(t, c, dis) {
    const space = c.space;
    const a = c.agent;
    const wasAttention = c.status === "blocked" || c.status === "done";
    const dismissed = wasAttention && a && isDismissed(a, dis);
    const statusText = c.status === "blocked" ? "Needs you" : c.status === "done" ? "Done" : c.status === "working" ? "Working"
      : c.status === "idle" ? (a?.program?.name ?? "Idle") : (c.lead?.program?.name ?? "shell");
    const statusColor = dismissed ? t.dim : c.status === "blocked" ? t.blocked : c.status === "done" ? t.done : c.status === "working" ? t.working : t.dim;
    const when = a?.since ?? c.tab.changed_at;
    return h_flex().id(`meherdr-inbox-conv-${c.tab.id}`).flex_none().gap(8).items_center().rounded(8).px(8).py(6).hover((s) => s.bg(t.hover)).cursor_pointer()
      .tooltip(`${space.name} / ${c.tab.name}`)
      .on_click((_e, cx) => { jumpToCard(c); cx.notify(); })
      .child(avatar(t, space.name, spaceColor(space, c.spaceIndex, t), 18))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().gap(6).items_center()
          .child(div().min_w(0).flex_1().truncate().text_size(12.5).text_color(t.foreground).child(c.title))
          .when(Boolean(when), (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(relTime(when)))))
        .child(h_flex().gap(5).items_center().text_size(11).text_color(t.dim)
          .child(div().min_w(0).truncate().child(space.name))
          .child(div().flex_none().child("·"))
          .child(div().min_w(0).truncate().child(folderLabel(space)))
          .child(div().flex_1())
          .when(dismissed, (el) => el.child(div().flex_none().text_color(t.dim).child("Dismissed")))
          .when(!dismissed, (el) => el.child(div().flex_none().text_color(statusColor).child(statusText)))));
  }

  renderInbox(cx, t) {
    const cards = conversationCards();
    const dis = dismissedMap();
    const needs = cards.filter((c) => (c.status === "blocked" || c.status === "done") && (c.agent ? !isDismissed(c.agent, dis) : true));
    needs.sort((a, b) => ((a.status === "blocked" ? 0 : 1) - (b.status === "blocked" ? 0 : 1)) || ((b.agent?.since ?? 0) - (a.agent?.since ?? 0)));
    const liveTabs = new Map(cards.map((c) => [c.tab.id, c]));
    const liveAgents = new Map(agents().map((a) => [a.address, a]));
    const shownKeys = new Set(needs.map((c) => (c.agent ? `${c.agent.address}|${tokenOf(c.agent)}` : "")));
    const cutoff = Date.now() - 24 * 3600000;
    const recent = activityLog()
      .filter((e) => {
        if (!e || (Number(e.at) || 0) < cutoff || shownKeys.has(e.key)) return false;
        const cur = liveAgents.get(e.address);
        // Hide alerts that have already been answered/resolved (working or idle).
        if (!cur || cur.status === "working" || cur.status === "idle") return false;
        return true;
      })
      .sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))
      .slice(0, 6);

    const out = [];
    const rawAlerts = shared("meherdr.usageAlerts");
    const usageAlerts = Array.isArray(rawAlerts) ? rawAlerts.filter((a) => a && Number(a.pct) >= 90) : [];
    const rawUsageAlert = shared("meherdr.usageAlert");
    const fallbackAlert = !usageAlerts.length && rawUsageAlert && typeof rawUsageAlert === "object" && Number(rawUsageAlert.pct) >= 90 ? [rawUsageAlert] : [];
    const allUsageAlerts = [...usageAlerts, ...fallbackAlert];
    for (const ua of allUsageAlerts) {
      out.push(h_flex().id(`meherdr-inbox-usage-alert-${ua.id ?? ua.provider ?? "q"}`).flex_none().mt(6).px(10).py(8).gap(8).rounded(9)
        .bg(t.blocked + "22").border_1().border_color(t.blocked).cursor_pointer().hover((s) => s.bg(t.blocked + "33"))
        .on_click(() => { setShared("meherdr.panel", "usage"); run("layout.select", { stack: "panel-body", child: "usage" }); run("layout.show", { id: "panel" }); })
        .child(svg("mods/meherdr-tools/attention.svg").size(14).flex_none().text_color(t.blocked))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().text_size(12.2).font_semibold().text_color(t.foreground).child(`${ua.provider || "Usage"} warning (${ua.pct}%)`))
          .child(div().text_size(11).text_color(t.muted).truncate().child(ua.label || "Usage reached ≥90%")))
        .child(pill(t, "≥90%", t.blocked)));
    }
    if (needs.length) {
      out.push(sectionHeading(t, "Needs you", needs.length, { px: 6, color: t.muted }));
      for (const c of needs) out.push(this.inboxAttentionCard(t, c));
    }
    if (recent.length) {
      out.push(h_flex().h(28).flex_none().px(6).mt(6).gap(6).items_center()
        .child(div().text_size(11.2).font_semibold().text_color(t.muted).child("Recent"))
        .child(div().text_size(11.2).font_semibold().text_color(t.muted).opacity(0.75).child(String(recent.length)))
        .child(div().flex_1())
        .child(div().id("meherdr-inbox-clear-recent").px(6).py(2).rounded(4).text_size(10.8).text_color(t.dim).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { setShared("meherdr.activity", []); cx.notify(); })
          .child("Clear")));
      for (const e of recent) out.push(this.inboxRecentRow(t, e, liveTabs.get(e.tab)));
    }
    if (!allUsageAlerts.length && !needs.length && !recent.length) {
      out.push(stateBox(t, {
        icon: "mods/meherdr-tools/inbox.svg", title: "All caught up",
        body: "Notifications appear here when an agent needs you, finishes work, or hits ≥90% usage.",
      }));
    }
    const notifCount = allUsageAlerts.length + needs.length;
    const summary = notifCount
      ? `${notifCount} notification${notifCount === 1 ? "" : "s"}`
      : "All caught up";
    return v_flex().id("meherdr-inbox").size_full().min_h(0).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(12).gap(8).items_center().border_b(1).border_color(t.border)
        .child(svg("mods/meherdr-tools/inbox.svg").size(15).flex_none().text_color(t.muted))
        .child(div().flex_none().text_size(12.5).font_medium().text_color(t.foreground).child("Inbox"))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(needs.length ? t.muted : t.dim).child(summary))
        .when(needs.length > 0, (el) => el.child(button(t, "meherdr-inbox-dismiss-all", "Dismiss all", (_e, cx) => {
          dismissAgents(needs.map((c) => c.agent).filter(Boolean));
          cx.notify();
        }))))
      .child(v_flex().id("meherdr-inbox-list").flex_1().min_h(0).overflow_y_scrollbar().mode("hover").px(8).pb(10).gap(2).children(out));
  }

  // ---- Panel tab strip ----

  renderTabs() {
    const t = theme();
    const info = panelInfo();
    const current = info.active ?? info.last;
    const list = agents(), dis = dismissedMap();
    const needs = list.filter((a) => (a.status === "blocked" || a.status === "done") && !isDismissed(a, dis)).length;
    return h_flex().id("meherdr-panel-tabs").size_full().px(8).items_center().gap(1).bg(t.background).border_b(1).border_color(t.border)
      .children(PANEL_TABS.map((item) => {
        const on = item.id === current;
        return h_flex().id(`meherdr-panel-tab-${item.id}`).h(28).px(8).flex_none().gap(5).items_center().rounded(6).cursor_pointer()
          .when(on, (el) => el.bg(t.selected).text_color(t.foreground))
          .when(!on, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => { openPanel(item.id); cx.notify(); })
          .child(div().text_size(12).font_medium().child(item.label))
          .when(item.id === "inbox" && needs > 0, (el) => el.child(div().h(16).min_w(16).px(4).flex_none().flex().items_center().justify_center().rounded(8)
            .bg(t.blocked).text_color("#ffffff").text_size(9.5).font_semibold().child(String(needs))));
      }))
      .child(div().flex_1())
      .child(iconButton(t, "meherdr-panel-close", "mods/workspace-chrome/x.svg", "Hide panel", () => run("layout.hide", { id: "panel" }), { size: 13 }));
  }

  render(cx) {
    const t = theme();
    switch (this.part) {
      case "tabs": return this.renderTabs();
      case "pr":
      case "issues": return this.renderGh(cx, t);
      case "usage": return this.renderUsage(cx, t);
      default: return this.renderInbox(cx, t);
    }
  }
}
