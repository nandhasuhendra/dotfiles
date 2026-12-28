// Renders a Mermaid diagram to a cached Catppuccin Mocha PNG using the local
// Playwright Chromium installation.
// Usage: node render_mermaid.mjs <code-file> <out-png>
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const codeFile = process.argv[2];
const outPng = process.argv[3];

if (!codeFile || !outPng) {
  console.error("Usage: node render_mermaid.mjs <code-file> <out-png>");
  process.exit(2);
}

const code = fs.readFileSync(codeFile, "utf8");
const cacheDir = path.join(os.homedir(), ".cache", "herdr-mermaid");
const mermaidJsPath = path.join(cacheDir, "mermaid.min.js");
fs.mkdirSync(cacheDir, { recursive: true });
fs.mkdirSync(path.dirname(outPng), { recursive: true });

// Locate Playwright from existing npx cache or global/local node_modules
function loadPlaywright() {
  const candidates = [
    "playwright",
    "playwright-core",
  ];
  const npxDir = path.join(os.homedir(), ".npm", "_npx");
  if (fs.existsSync(npxDir)) {
    for (const d of fs.readdirSync(npxDir)) {
      const p1 = path.join(npxDir, d, "node_modules", "playwright");
      const p2 = path.join(npxDir, d, "node_modules", "playwright-core");
      if (fs.existsSync(p1)) candidates.push(p1);
      if (fs.existsSync(p2)) candidates.push(p2);
    }
  }
  for (const c of candidates) {
    try { return require(c); } catch { /* try next */ }
  }
  throw new Error("Playwright not found in local caches");
}

function findChromiumExecutable() {
  const msDir = path.join(os.homedir(), ".cache", "ms-playwright");
  if (!fs.existsSync(msDir)) return undefined;
  const entries = fs.readdirSync(msDir).sort().reverse();
  for (const e of entries) {
    if (e.startsWith("chromium_headless_shell-")) {
      const bin = path.join(msDir, e, "chrome-headless-shell-linux64", "chrome-headless-shell");
      if (fs.existsSync(bin)) return bin;
    }
  }
  for (const e of entries) {
    if (e.startsWith("chromium-")) {
      const bin = path.join(msDir, e, "chrome-linux64", "chrome");
      if (fs.existsSync(bin)) return bin;
    }
  }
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

const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: #1e1e2e;
    font-family: "Inter", "JetBrains Mono", "DejaVu Sans", sans-serif;
  }
  #mermaid-wrap {
    display: inline-block;
    padding: 20px;
    background: #181825;
    border: 1px solid #313244;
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
            fontSize: "14px"
          },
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

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
});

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
} finally {
  await browser.close();
}
