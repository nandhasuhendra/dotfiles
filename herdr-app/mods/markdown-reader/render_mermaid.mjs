// Renders a Mermaid diagram to a cached Catppuccin Mocha (dark) or Latte (light)
// PNG using the local Playwright Chromium installation. Works on Linux, macOS
// and Windows; no shell or Python is required by the caller.
// Usage: node render_mermaid.mjs --out <png> [--mode dark|light] (--code <code> | --code-file <file>)
// Legacy: node render_mermaid.mjs <code-file> <png> [dark|light]
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const argv = process.argv.slice(2);
let code = null;
let codeFile = null;
let outPng = null;
let mode = "dark";

for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--code") code = argv[++i] ?? "";
  else if (a === "--code-file") codeFile = argv[++i] ?? null;
  else if (a === "--out") outPng = argv[++i] ?? null;
  else if (a === "--mode") mode = argv[++i] === "light" ? "light" : "dark";
  else if (a === "--help" || a === "-h") {
    console.log("Usage: node render_mermaid.mjs --out <png> [--mode dark|light] (--code <code> | --code-file <file>)");
    process.exit(0);
  }
}
// Legacy positional form: <code-file> <out-png> [dark|light]
if (argv.length && !argv[0].startsWith("--")) {
  codeFile = argv[0] ?? null;
  outPng = argv[1] ?? outPng;
  if (argv[2] === "light") mode = "light";
}
if (code === null && codeFile) code = fs.readFileSync(codeFile, "utf8");
if (code === null || !outPng) {
  console.error("Usage: node render_mermaid.mjs --out <png> [--mode dark|light] (--code <code> | --code-file <file>)");
  process.exit(2);
}

// Fast path: reuse an existing valid PNG cache without launching Chromium.
function readPngSize(filePath) {
  try {
    const fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(24);
    const n = fs.readSync(fd, buf, 0, 24, 0);
    fs.closeSync(fd);
    if (n === 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      const w = buf.readUInt32BE(16);
      const h = buf.readUInt32BE(20);
      if (w > 0 && h > 0) return [w, h];
    }
  } catch {}
  return null;
}

if (fs.existsSync(outPng)) {
  const cached = readPngSize(outPng);
  if (cached) {
    console.log(`${cached[0]} ${cached[1]}`);
    process.exit(0);
  }
}

function platformCacheRoot() {
  if (process.platform === "win32") {
    return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "herdr-mermaid");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Caches", "herdr-mermaid");
  }
  return path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "herdr-mermaid");
}

const cacheDir = platformCacheRoot();
const mermaidJsPath = path.join(cacheDir, "mermaid.min.js");
fs.mkdirSync(cacheDir, { recursive: true });
fs.mkdirSync(path.dirname(outPng), { recursive: true });

function safeReaddir(dir) {
  try { return fs.readdirSync(dir); } catch { return []; }
}

function npmCacheRoots() {
  const home = os.homedir();
  const roots = [];
  if (process.env.npm_config_cache) roots.push(process.env.npm_config_cache);
  if (process.platform === "win32") {
    if (process.env.LOCALAPPDATA) roots.push(path.join(process.env.LOCALAPPDATA, "npm-cache"));
    if (process.env.APPDATA) roots.push(path.join(process.env.APPDATA, "npm-cache"), path.join(process.env.APPDATA, "npm"));
  } else {
    roots.push(path.join(home, ".npm"));
  }
  return [...new Set(roots)];
}

function globalModuleDirs() {
  const home = os.homedir();
  const dirs = [
    "/usr/local/lib/node_modules",
    "/opt/homebrew/lib/node_modules",
    "/usr/lib/node_modules",
    path.join(home, ".npm-global", "lib", "node_modules"),
    path.join(home, ".local", "lib", "node_modules"),
  ];
  if (process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, "npm", "node_modules"));
  const nvm = path.join(home, ".nvm", "versions", "node");
  if (fs.existsSync(nvm)) for (const v of safeReaddir(nvm)) dirs.push(path.join(nvm, v, "lib", "node_modules"));
  return dirs;
}

// Locate Playwright from normal resolution, project/global node_modules, or npm's npx cache.
function loadPlaywright() {
  for (const name of ["playwright", "playwright-core"]) {
    try { return require(name); } catch { /* try next */ }
  }
  // node_modules next to the script, the app's working folder, and the home folder.
  const bases = [path.dirname(fileURLToPath(import.meta.url)), process.cwd(), os.homedir()];
  const dirs = [];
  for (const base of bases) {
    let d = path.resolve(base);
    for (let i = 0; i < 8; i++) {
      dirs.push(path.join(d, "node_modules"));
      const parent = path.dirname(d);
      if (parent === d) break;
      d = parent;
    }
  }
  dirs.push(...globalModuleDirs());
  for (const cacheRoot of npmCacheRoots()) {
    const npxDir = path.join(cacheRoot, "_npx");
    for (const d of safeReaddir(npxDir)) dirs.push(path.join(npxDir, d, "node_modules"));
  }
  const seen = new Set();
  for (const dir of dirs) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    for (const name of ["playwright", "playwright-core"]) {
      try { return require(path.join(dir, name)); } catch { /* try next */ }
    }
  }
  throw new Error("Playwright not found. Install it with `npm i -g playwright` and `npx playwright install chromium`.");
}

function playwrightCacheDirs() {
  const home = os.homedir();
  const dirs = [];
  const env = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (env && env !== "0") dirs.push(env);
  if (process.platform === "win32") {
    if (process.env.LOCALAPPDATA) dirs.push(path.join(process.env.LOCALAPPDATA, "ms-playwright"));
  } else if (process.platform === "darwin") {
    dirs.push(path.join(home, "Library", "Caches", "ms-playwright"));
  } else {
    dirs.push(path.join(home, ".cache", "ms-playwright"));
  }
  return dirs;
}

function chromiumCandidates(msDir, e) {
  const out = [];
  if (e.startsWith("chromium_headless_shell-")) {
    if (process.platform === "win32") {
      out.push(path.join(msDir, e, "chrome-headless-shell-win64", "chrome-headless-shell.exe"));
      out.push(path.join(msDir, e, "chrome-headless-shell-win32", "chrome-headless-shell.exe"));
    } else if (process.platform === "darwin") {
      out.push(path.join(msDir, e, "chrome-headless-shell-mac-arm64", "chrome-headless-shell"));
      out.push(path.join(msDir, e, "chrome-headless-shell-mac-x64", "chrome-headless-shell"));
      out.push(path.join(msDir, e, "chrome-headless-shell-mac", "chrome-headless-shell"));
    } else {
      out.push(path.join(msDir, e, "chrome-headless-shell-linux64", "chrome-headless-shell"));
      out.push(path.join(msDir, e, "chrome-headless-shell-linux", "chrome-headless-shell"));
    }
  } else if (e.startsWith("chromium-")) {
    if (process.platform === "win32") {
      out.push(path.join(msDir, e, "chrome-win64", "chrome.exe"));
      out.push(path.join(msDir, e, "chrome-win", "chrome.exe"));
    } else if (process.platform === "darwin") {
      const apps = [
        ["chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"],
        ["chrome-mac-x64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"],
        ["chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"],
        ["chrome-mac-arm64", "Chromium.app", "Contents", "MacOS", "Chromium"],
      ];
      for (const parts of apps) out.push(path.join(msDir, e, ...parts));
    } else {
      out.push(path.join(msDir, e, "chrome-linux64", "chrome"));
      out.push(path.join(msDir, e, "chrome-linux", "chrome"));
    }
  }
  return out;
}

function findChromiumExecutable() {
  for (const msDir of playwrightCacheDirs()) {
    if (!fs.existsSync(msDir)) continue;
    const entries = fs.readdirSync(msDir).sort().reverse();
    for (const e of entries) {
      for (const bin of chromiumCandidates(msDir, e)) {
        if (fs.existsSync(bin)) return bin;
      }
    }
  }
  // Fall back to a system browser when Playwright's own browser download is missing.
  const home = os.homedir();
  const system = [];
  if (process.platform === "win32") {
    for (const root of [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA]) {
      if (!root) continue;
      system.push(
        path.join(root, "Google", "Chrome", "Application", "chrome.exe"),
        path.join(root, "Microsoft", "Edge", "Application", "msedge.exe"),
        path.join(root, "Chromium", "Application", "chrome.exe"),
      );
    }
  } else if (process.platform === "darwin") {
    system.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      path.join(home, "Applications", "Google Chrome.app", "Contents", "MacOS", "Google Chrome"),
    );
  } else {
    system.push("/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium", "/usr/bin/microsoft-edge");
  }
  for (const bin of system) if (fs.existsSync(bin)) return bin;
  return undefined;
}

const hasLocalMermaid = fs.existsSync(mermaidJsPath) && fs.statSync(mermaidJsPath).size > 50000;
const mermaidScriptTag = hasLocalMermaid
  ? `<script>${fs.readFileSync(mermaidJsPath, "utf8")}</script>`
  : `<script src="https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js"></script>`;

const escaped = code
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;");

const isLight = mode === "light";
const palette = isLight
  ? {
      pageBg: "#eff1f5",
      wrapBg: "#e6e9ef",
      wrapBorder: "#ccd0da",
      themeVariables: {
        darkMode: false,
        background: "#e6e9ef",
        primaryColor: "#dce0e8",
        primaryTextColor: "#4c4f69",
        primaryBorderColor: "#8839ef",
        secondaryColor: "#eff1f5",
        secondaryTextColor: "#4c4f69",
        secondaryBorderColor: "#1e66f5",
        tertiaryColor: "#f5f6fa",
        tertiaryTextColor: "#4c4f69",
        tertiaryBorderColor: "#bcc0cc",
        lineColor: "#1e66f5",
        textColor: "#4c4f69",
        clusterBkg: "#eff1f5",
        clusterBorder: "#bcc0cc",
        edgeLabelBackground: "#e6e9ef",
        fontFamily: "Inter, DejaVu Sans, sans-serif",
        fontSize: "14px",
      },
    }
  : {
      pageBg: "#1e1e2e",
      wrapBg: "#181825",
      wrapBorder: "#313244",
      themeVariables: {
        darkMode: true,
        background: "#181825",
        primaryColor: "#313244",
        primaryTextColor: "#cdd6f4",
        primaryBorderColor: "#cba6f7",
        secondaryColor: "#262637",
        secondaryTextColor: "#cdd6f4",
        secondaryBorderColor: "#89b4fa",
        tertiaryColor: "#1e1e2e",
        tertiaryTextColor: "#cdd6f4",
        tertiaryBorderColor: "#45475a",
        lineColor: "#89b4fa",
        textColor: "#cdd6f4",
        clusterBkg: "#1e1e2e",
        clusterBorder: "#45475a",
        edgeLabelBackground: "#181825",
        fontFamily: "Inter, DejaVu Sans, sans-serif",
        fontSize: "14px",
      },
    };

const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: ${palette.pageBg};
    font-family: "Inter", "JetBrains Mono", "DejaVu Sans", sans-serif;
  }
  #mermaid-wrap {
    display: inline-block;
    padding: 20px;
    background: ${palette.wrapBg};
    border: 1px solid ${palette.wrapBorder};
    border-radius: 10px;
  }
</style>
${mermaidScriptTag}
</head>
<body>
  <div id="mermaid-wrap">
    <pre class="mermaid">${escaped}</pre>
  </div>
  <script>
    window.__renderDone = false;
    window.__renderError = null;
    (async () => {
      try {
        mermaid.initialize({
          startOnLoad: false,
          theme: "base",
          themeVariables: ${JSON.stringify(palette.themeVariables)},
          flowchart: { curve: "basis", htmlLabels: true, useMaxWidth: false },
          sequence: { useMaxWidth: false }
        });
        await mermaid.run({ querySelector: ".mermaid" });
        window.__renderDone = true;
      } catch (e) {
        window.__renderError = String(e && e.message ? e.message : e);
        window.__renderDone = true;
      }
    })();
  </script>
</body>
</html>`;

const { chromium } = loadPlaywright();
const executablePath = findChromiumExecutable();

let browser;
try {
  browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
  });
} catch (e) {
  throw new Error("Could not start Chromium for Mermaid. Run `npx playwright install chromium`. " + String(e?.message ?? e));
}

try {
  const page = await browser.newPage({
    viewport: { width: 1600, height: 1200 },
    deviceScaleFactor: 2,
  });
  await page.setContent(html, { waitUntil: hasLocalMermaid ? "load" : "networkidle", timeout: 20000 });
  await page.waitForFunction(() => window.__renderDone === true, { timeout: 20000 });
  const err = await page.evaluate(() => window.__renderError);
  if (err) {
    console.error("MERMAID_ERROR: " + err);
    process.exit(1);
  }
  const el = page.locator("#mermaid-wrap");
  await el.screenshot({ path: outPng });
  // Print the PNG's pixel dimensions so the viewer can keep its aspect ratio
  // without shelling out to Python or any other image tool.
  const png = fs.readFileSync(outPng);
  if (png.length < 24 || png.toString("ascii", 1, 4) !== "PNG") {
    console.error("MERMAID_ERROR: rendered image is not a PNG");
    process.exit(1);
  }
  console.log(`${png.readUInt32BE(16)} ${png.readUInt32BE(20)}`);
} finally {
  await browser.close();
}
