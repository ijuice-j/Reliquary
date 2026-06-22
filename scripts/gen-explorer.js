#!/usr/bin/env node
/* =============================================================================
 * gen-explorer.js — self-contained design-system "token explorer" page.
 *
 * Generalized from apps/vice/design-system/_build/gen-explorer.js (which was
 * hardcoded to Render's 4-theme/.dark/.high-contrast output). This version is
 * config-driven: it reads the theme set from tokens.json (meta.themes) and the
 * theme→selector mapping from cfg.themeOutputMap, so the toggle and the swatch
 * value columns adapt to whatever themes the extraction produced.
 *
 * PURPOSE: emit `<outDir>/preview/explorer.html` — a single static file that
 * renders EVERYTHING extracted, value-exact:
 *   - all color swatches grouped by family, with per-theme value columns,
 *   - a live theme toggle (one button per theme in tokens.json),
 *   - the full type scale rendered in role fonts,
 *   - the spacing / radius / shadow / control+icon / z-index / motion scales.
 * Values are read from tokens.json + the emitted tokens/*.css — never authored.
 *
 * INPUTS (config keys + files):
 *   - process.argv[2] || ./run.config.json   — the run config
 *   - cfg.outDir                              — design-system output dir (req.)
 *   - cfg.themeOutputMap                      — { themeKey: selector } e.g.
 *                                               { light: ":root", dark: ".dark" }
 *   - cfg.label                               — name shown in the explorer chrome
 *   - <outDir>/tokens.json                    — { meta.themes, color, typography }
 *   - <outDir>/tokens/index.css               — linked for live values (if present)
 *   - <outDir>/tokens/*.css                   — scanned for spacing/radius/etc.
 *
 * OUTPUT:
 *   - <outDir>/preview/explorer.html
 * ========================================================================== */
"use strict";
const fs = require("fs");
const path = require("path");

// ---------- config loading (shared pattern) ----------
const cfgPath = path.resolve(process.argv[2] || "run.config.json");
if (!fs.existsSync(cfgPath)) {
  console.error(`[gen-explorer] config not found: ${cfgPath}\n` +
    `Usage: node gen-explorer.js [path/to/run.config.json]`);
  process.exit(1);
}
const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
const cfgDir = path.dirname(cfgPath);
// resolve a config path relative to the config file's dir (then cwd fallback)
const rel = (p) => {
  if (!p) return null;
  if (path.isAbsolute(p)) return p;
  const a = path.resolve(cfgDir, p);
  return a;
};

const outDir = rel(cfg.outDir);
if (!outDir) { console.error("[gen-explorer] cfg.outDir is required"); process.exit(1); }
const tokensJsonPath = path.join(outDir, "tokens.json");
if (!fs.existsSync(tokensJsonPath)) {
  console.error(`[gen-explorer] ${tokensJsonPath} not found — run gen-tokens.js first.`);
  process.exit(1);
}
const tj = JSON.parse(fs.readFileSync(tokensJsonPath, "utf8"));
const label = cfg.label || (tj.meta && tj.meta.source) || "design system";

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// ---------- themes (from tokens.json, fall back to themeOutputMap) ----------
let themes = (tj.meta && Array.isArray(tj.meta.themes) && tj.meta.themes.length)
  ? tj.meta.themes.slice()
  : Object.keys(cfg.themeOutputMap || { light: ":root" });
if (!themes.length) themes = ["light"];
// the selector each theme maps onto in the emitted CSS (for the toggle JS)
const themeOutputMap = cfg.themeOutputMap || { light: ":root" };
// a stable, human label for each theme key
const themeLabel = (t) => t.replace(/_/g, " ").replace(/\bhigh contrast\b/i, "HC").replace(/\b\w/g, (c) => c.toUpperCase());

// ---------- colors grouped by family ----------
const colorMap = tj.color || {};
const colorNames = Object.keys(colorMap);
const groups = {};
for (const n of colorNames) {
  const g = n.replace(/^--/, "").split("-")[0] || "misc";
  (groups[g] = groups[g] || []).push(n);
}
const groupKeys = Object.keys(groups).sort((a, b) => groups[b].length - groups[a].length);

function swatch(name) {
  const v = colorMap[name] || {};
  const vals = themes.map((t) =>
    `<span class="sw-val"><b>${esc(themeAbbrev(t))}</b> ${esc(v[t] != null ? v[t] : "—")}</span>`).join("");
  return `<div class="sw">
    <div class="sw-chip" style="background:var(${esc(name)})"></div>
    <div class="sw-meta">
      <code class="sw-name">${esc(name)}</code>
      ${vals}
    </div>
  </div>`;
}
// short letter(s) per theme for the value column labels
function themeAbbrev(t) {
  if (/dark/.test(t) && /high/.test(t)) return "DHC";
  if (/light/.test(t) && /high/.test(t)) return "LHC";
  if (/^dark/.test(t)) return "D";
  if (/^light/.test(t)) return "L";
  return t.slice(0, 2).toUpperCase();
}

const colorSections = groupKeys.map((g) => `
  <section class="grp" id="c-${esc(g)}">
    <h3>${esc(g)} <span class="count">${groups[g].length}</span></h3>
    <div class="sw-grid">${groups[g].map(swatch).join("")}</div>
  </section>`).join("");

// ---------- typography ----------
const typo = tj.typography || {};
const typoRows = Object.entries(typo).map(([cls, d]) => {
  const specs = ["font-size", "font-weight", "line-height", "letter-spacing"]
    .filter((k) => d && d[k]).map((k) => `${k.replace("font-", "")}: ${d[k]}`).join(" · ");
  return `<div class="ty-row">
    <div class="ty-sample ${esc(cls)}">${esc(label)} · ${esc(cls)}</div>
    <div class="ty-meta"><code>.${esc(cls)}</code><span>${esc(specs)}</span></div>
  </div>`;
}).join("");

// ---------- scales from the emitted token CSS ----------
const tokensDir = path.join(outDir, "tokens");
function rootVars(file) {
  const p = path.join(tokensDir, file);
  if (!fs.existsSync(p)) return [];
  const css = fs.readFileSync(p, "utf8");
  const out = [], seen = new Set();
  // capture every custom-property DEFINITION (--x: value;). var() usages are
  // `var(--x)` and won't match this (no colon directly after the name+space).
  for (const m of css.matchAll(/(?:^|[\s;{])(--[\w-]+)\s*:\s*([^;{}]+);/g)) {
    const n = m[1].trim();
    if (seen.has(n)) continue;
    seen.add(n);
    out.push([n, m[2].trim()]);
  }
  return out;
}
// scan whatever CSS files exist (names vary by extraction) and merge defs
const cssFiles = fs.existsSync(tokensDir)
  ? fs.readdirSync(tokensDir).filter((f) => f.endsWith(".css") && f !== "colors.css" && f !== "typography.css" && f !== "index.css")
  : [];
const allVars = [];
const seenVar = new Set();
for (const f of cssFiles) {
  for (const [n, v] of rootVars(f)) {
    if (seenVar.has(n)) continue;
    seenVar.add(n);
    allVars.push([n, v]);
  }
}
const pick = (re) => allVars.filter(([n]) => re.test(n));
const spaceScale = pick(/^--space(-|$)/);
const ctrlH = pick(/^--control-h/);
const icons = pick(/^--icon-/);
const radii = pick(/^--radius-/);
const shadows = pick(/^--shadow-/);
const zs = pick(/^--z-/);
const durations = pick(/^--duration/);
const eases = pick(/--ease|--easing|cubic|--motion/);

const spaceDemo = spaceScale.map(([n, v]) =>
  `<div class="sd"><span class="sd-name"><code>${esc(n)}</code> ${esc(v)}</span><span class="sd-bar" style="width:var(${esc(n)})"></span></div>`).join("");
const radiusDemo = radii.map(([n, v]) =>
  `<div class="rd"><div class="rd-box" style="border-radius:var(${esc(n)})"></div><code>${esc(n)}</code><span>${esc(v)}</span></div>`).join("");
const shadowDemo = shadows.map(([n]) =>
  `<div class="shd"><div class="shd-box" style="box-shadow:var(${esc(n)})"></div><code>${esc(n)}</code></div>`).join("");
const chipList = (arr) => arr.map(([n, v]) =>
  `<div class="chip"><code>${esc(n)}</code><span>${esc(v)}</span></div>`).join("");

// optional section helper — only render a section if it has content
const section = (heading, sub, body) =>
  body && body.trim()
    ? `\n    <h2>${esc(heading)}${sub ? ` <span class="sub" style="display:inline">${esc(sub)}</span>` : ""}</h2>\n    ${body}\n`
    : "";

// theme toggle buttons (one per theme)
const themeButtons = themes.map((t, i) =>
  `<button data-theme="${esc(t)}" aria-pressed="${i === 0 ? "true" : "false"}">${esc(themeLabel(t))}</button>`).join("\n      ");

// the index.css link is relative from preview/ → ../tokens/index.css
const hasTokensIndex = fs.existsSync(path.join(tokensDir, "index.css"));

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(label)} — token explorer</title>
${hasTokensIndex ? `<link rel="stylesheet" href="../tokens/index.css">` : `<!-- no tokens/index.css found; swatches use inline var() only -->`}
<style>
  body { margin:0; background: var(--page-primary, #fff); color: var(--text-primary, #111);
         font-family: var(--font-sans, system-ui, sans-serif); }
  .topbar { position: sticky; top:0; z-index:10; display:flex; align-items:center; gap:16px;
            padding:14px 24px; background: var(--page-secondary,#fafafa);
            border-bottom:1px solid var(--border-primary,#e3e3e3); flex-wrap:wrap; }
  .topbar h1 { font-size:16px; margin:0; font-family: var(--font-heading, sans-serif); }
  .seg { margin-left:auto; display:inline-flex; border:1px solid var(--border-primary,#ccc); }
  .seg button { background:transparent; color:var(--text-secondary,#666); border:0; padding:6px 12px;
                font:inherit; font-size:13px; cursor:pointer; }
  .seg button[aria-pressed="true"] { background: var(--text-link,#8a05ff); color:#fff; }
  main { padding: 24px; max-width: 1400px; margin:0 auto; }
  h2 { font-family: var(--font-heading, sans-serif); font-size:22px; margin:40px 0 8px; }
  h2:first-child { margin-top:8px; }
  .sub { color: var(--text-secondary,#666); font-size:13px; margin:0 0 16px; }
  .grp { margin:18px 0 26px; }
  .grp h3 { font-size:13px; text-transform:uppercase; letter-spacing:.06em; color:var(--text-secondary,#777);
            margin:0 0 10px; border-bottom:1px solid var(--border-primary,#eee); padding-bottom:6px; }
  .grp h3 .count { color:var(--text-faint,#aaa); margin-left:6px; }
  .sw-grid { display:grid; grid-template-columns: repeat(auto-fill, minmax(190px,1fr)); gap:10px; }
  .sw { display:flex; gap:10px; align-items:center; border:1px solid var(--border-primary,#eee); padding:8px; }
  .sw-chip { width:38px; height:38px; flex:0 0 auto; border:1px solid rgba(128,128,128,.35); position:relative;
             background-image: linear-gradient(45deg,#bbb 25%,transparent 25%),linear-gradient(-45deg,#bbb 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#bbb 75%),linear-gradient(-45deg,transparent 75%,#bbb 75%);
             background-size:10px 10px; background-position:0 0,0 5px,5px -5px,-5px 0; }
  .sw-meta { min-width:0; display:flex; flex-direction:column; gap:1px; }
  .sw-name { font-size:11px; font-family: var(--font-mono, monospace); word-break:break-all; }
  .sw-val { font-size:10.5px; color:var(--text-secondary,#777); font-family: var(--font-mono, monospace); }
  .sw-val b { color: var(--text-faint,#999); display:inline-block; min-width:26px; }
  .ty-row { display:flex; align-items:baseline; gap:20px; padding:10px 0; border-bottom:1px solid var(--border-primary,#f0f0f0); }
  .ty-sample { flex:1; min-width:0; color: var(--text-strong, #111); }
  .ty-meta { flex:0 0 320px; display:flex; flex-direction:column; gap:2px; text-align:right; }
  .ty-meta code { font-size:12px; color: var(--text-link,#8a05ff); font-family:var(--font-mono,monospace); }
  .ty-meta span { font-size:11px; color: var(--text-secondary,#777); font-family:var(--font-mono,monospace); }
  .sd { display:flex; align-items:center; gap:14px; padding:3px 0; }
  .sd-name { flex:0 0 280px; font-size:12px; font-family:var(--font-mono,monospace); color:var(--text-secondary,#666); }
  .sd-bar { height:14px; background: var(--text-link,#8a05ff); display:inline-block; max-width:100%; }
  .row { display:flex; flex-wrap:wrap; gap:18px; }
  .rd { text-align:center; font-size:11px; font-family:var(--font-mono,monospace); color:var(--text-secondary,#777); }
  .rd-box { width:70px; height:54px; background: var(--text-link,#8a05ff); margin-bottom:6px; }
  .shd { text-align:center; font-size:11px; font-family:var(--font-mono,monospace); color:var(--text-secondary,#777); }
  .shd-box { width:90px; height:60px; background: var(--page-primary,#fff); border:1px solid var(--border-primary,#eee); margin-bottom:8px; }
  .chip { display:inline-flex; flex-direction:column; gap:2px; border:1px solid var(--border-primary,#eee); padding:6px 10px; font-family:var(--font-mono,monospace); }
  .chip code { font-size:11px; color: var(--text-link,#8a05ff); }
  .chip span { font-size:11px; color: var(--text-secondary,#777); }
  .empty { color: var(--text-faint,#999); font-size:13px; font-style:italic; }
</style>
</head>
<body>
  <div class="topbar">
    <h1>${esc(label)} · explorer</h1>
    <div class="seg" role="group" aria-label="theme">
      ${themeButtons}
    </div>
  </div>
  <main>
    ${section("Colors",
      `${colorNames.length} tokens × ${themes.length} theme${themes.length === 1 ? "" : "s"} (swatches show the active theme; per-theme values listed)`,
      colorSections || `<p class="empty">No color tokens in tokens.json.</p>`)}
    ${section("Typography",
      `${Object.keys(typo).length} type classes — rendered in the role fonts.`,
      typoRows || `<p class="empty">No type classes extracted.</p>`)}
    ${section("Spacing scale", "bars drawn at each token's width.",
      spaceDemo ? `<div>${spaceDemo}</div>` : "")}
    ${section("Radius", "", radiusDemo ? `<div class="row">${radiusDemo}</div>` : "")}
    ${section("Elevation (shadows)", "", shadowDemo ? `<div class="row">${shadowDemo}</div>` : "")}
    ${section("Control & icon sizes", "", chipList(ctrlH.concat(icons)))}
    ${section("Z-index ladder", "", chipList(zs))}
    ${section("Motion", "", chipList(durations.concat(eases)))}
  </main>
  <script>
    // Theme toggle: apply the configured selector for the chosen theme key.
    // themeOutputMap maps a theme key to the CSS selector that defines it
    // (e.g. {"light":":root","dark":".dark","light_high_contrast":".high-contrast"}).
    var THEME_MAP = ${JSON.stringify(themeOutputMap)};
    var root = document.documentElement;
    // collect every class/attribute used by any theme so we can clear them first
    function clearThemes() {
      Object.keys(THEME_MAP).forEach(function (k) { applySelector(THEME_MAP[k], false); });
    }
    function applySelector(sel, on) {
      if (!sel || sel === ":root" || sel === "html") return;
      // class selectors (possibly compound like ".dark.high-contrast")
      var classes = (sel.match(/\\.[A-Za-z0-9_-]+/g) || []).map(function (c) { return c.slice(1); });
      classes.forEach(function (c) { root.classList.toggle(c, on); });
      // attribute selectors like [data-theme="dark"]
      var attr = sel.match(/\\[([a-z-]+)\\s*=\\s*["']?([^"'\\]]+)["']?\\]/i);
      if (attr) { if (on) root.setAttribute(attr[1], attr[2]); else root.removeAttribute(attr[1]); }
    }
    document.querySelectorAll('.seg button').forEach(function (b) {
      b.addEventListener('click', function () {
        document.querySelectorAll('.seg button').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
        clearThemes();
        applySelector(THEME_MAP[b.dataset.theme], true);
      });
    });
  </script>
</body>
</html>`;

const previewDir = path.join(outDir, "preview");
fs.mkdirSync(previewDir, { recursive: true });
const outPath = path.join(previewDir, "explorer.html");
fs.writeFileSync(outPath, html, "utf8");

console.log(`[gen-explorer] wrote ${path.relative(process.cwd(), outPath)}`);
console.log(`  colors: ${colorNames.length} | themes: ${themes.join(", ")} | type classes: ${Object.keys(typo).length}`);
console.log(`  space: ${spaceScale.length} | radius: ${radii.length} | shadow: ${shadows.length} | z: ${zs.length} | duration: ${durations.length}`);
