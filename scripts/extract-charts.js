// extract-charts.js — Mine the CHART/data-viz token family from CSS.
//
// PURPOSE
//   Deterministically extract the data-visualization palette and any chart
//   styling tokens using the shared at-rule-aware walker (lib/css-parse).
//   Targets the chart-* custom-property family (e.g. --chart-1, --chart-color-*,
//   --chart-grid, --chart-axis, --chart-tooltip-*) across theme roots, plus a
//   configurable list of extra data-viz families (graph/series/sparkline/gauge/
//   metric/legend/axis/grid/plot). Reports each token's value per theme so the
//   chart palette can be reproduced exactly. Also notes chart-related class /
//   markup signals in captured HTML. Values are facts; never authored.
//
// INPUTS
//   config (argv[2] || ./run.config.json):
//     captureDir (required) — dir with localized CSS (and *.html)
//     charts.familyRe — OPTIONAL regex (string) for the data-viz var families
//     themeSelectors — "auto" or explicit selector list (for per-theme values)
//   files: <captureDir>/**/*.css (+ *.html for class/markup signals)
//
// OUTPUT
//   <captureDir>/charts-data.json
const fs = require("fs");
const path = require("path");
const { walkRules, collectVarSelectors } = require("./lib/css-parse");

// ---------- config ----------
const cfgPath = path.resolve(process.argv[2] || "run.config.json");
if (!fs.existsSync(cfgPath)) { console.error(`[extract-charts] config not found: ${cfgPath}`); process.exit(1); }
const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
const cfgDir = path.dirname(cfgPath);
const resolveRel = (p) => path.isAbsolute(p) ? p : path.resolve(cfgDir, p);
if (!cfg.captureDir) { console.error("[extract-charts] cfg.captureDir is required."); process.exit(1); }
const CAP = resolveRel(cfg.captureDir);
if (!fs.existsSync(CAP)) { console.error(`[extract-charts] captureDir missing: ${CAP}`); process.exit(1); }
const OUT = path.join(CAP, "charts-data.json");

const ch = cfg.charts || {};
const FAMILY_RE = new RegExp(ch.familyRe ||
  "^--(chart|graph|series|sparkline|gauge|viz|dataviz|plot|legend|axis|gridline|metric)\\b", "i");

// ---------- collect CSS + HTML ----------
function walkFiles(dir, test, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, test, acc);
    else if (test(e.name)) acc.push(p);
  }
  return acc;
}
let css = "";
const cssFiles = walkFiles(CAP, (n) => /\.css$/i.test(n));
for (const f of cssFiles) css += "\n" + fs.readFileSync(f, "utf8");
const htmlFiles = walkFiles(CAP, (n) => /\.html$/i.test(n));
if (!cssFiles.length) {
  for (const f of htmlFiles) {
    const html = fs.readFileSync(f, "utf8");
    for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) css += "\n" + m[1];
  }
}

// ---------- determine theme selectors (mirror extract-tokens convention) ----------
// If themeSelectors is "auto"/absent, treat the var-heavy selectors as theme roots
// and key them by their selector text. Otherwise use the explicit list.
let themeMap = {}; // themeName -> selector
const ts = cfg.themeSelectors;
if (Array.isArray(ts) && ts.length) {
  // explicit: array of selectors, or array of {name, selector}
  ts.forEach((t, i) => {
    if (typeof t === "string") themeMap[t] = t;
    else if (t && t.selector) themeMap[t.name || t.selector] = t.selector;
  });
} else {
  // auto: pick selectors that define many custom props as theme roots
  const roots = collectVarSelectors(css, 3);
  for (const r of roots) {
    // friendly theme name from selector
    let name = r.selector;
    if (/^:root\b/.test(r.selector)) name = "root";
    else if (/prefers-color-scheme:\s*dark/i.test(r.selector)) name = "dark";
    else name = r.selector.replace(/[^\w.-]/g, "").replace(/^\./, "");
    if (!themeMap[name]) themeMap[name] = r.selector;
  }
}

// ---------- collect chart vars per theme ----------
// var -> { definedIn: Set(selectors), values: { selector: value } }
const charts = {};
const themeSelectorSet = new Set(Object.values(themeMap));
walkRules(css, ({ selectors, decls }) => {
  for (const [k, v] of Object.entries(decls)) {
    if (!k.startsWith("--") || !FAMILY_RE.test(k)) continue;
    const e = (charts[k] = charts[k] || { values: {}, selectors: new Set() });
    for (const sel of selectors) {
      e.selectors.add(sel);
      // record value keyed by the friendly theme name when the selector is a theme root
      e.values[sel] = v;
    }
  }
});

if (!Object.keys(charts).length) {
  const empty = {
    generatedAt: new Date().toISOString(), captureDir: CAP,
    note: "No chart/data-viz token family found. The target may not expose a chart palette as CSS vars (could be JS-driven / canvas). Lean on the computed-style pass or screenshots if charts matter.",
    familyRe: FAMILY_RE.source, chartTokenCount: 0, chartTokens: {}, palette: [], byTheme: {},
    classSignals: {}, markupSignals: {},
  };
  // still scan HTML for chart class/markup signals before bailing
  scanHtmlSignals(empty);
  fs.writeFileSync(OUT, JSON.stringify(empty, null, 2));
  console.warn("[extract-charts] no chart token family found; wrote charts-data.json with markup signals only");
  process.exit(0);
}

// ---------- build per-theme value table ----------
// Map known theme selectors to friendly names; merge each var across themes.
const selToTheme = {};
for (const [name, sel] of Object.entries(themeMap)) selToTheme[sel] = name;

const chartTokens = {};   // var -> { theme: value }
for (const [name, e] of Object.entries(charts)) {
  const perTheme = {};
  for (const [sel, val] of Object.entries(e.values)) {
    const themeName = selToTheme[sel] || sel;
    perTheme[themeName] = val;
  }
  chartTokens[name] = perTheme;
}

// numeric/series palette = chart vars that look like an indexed series (--chart-1, --chart-color-3, etc.)
const palette = Object.keys(chartTokens)
  .filter(k => /(?:^|[-_])(\d+)$/.test(k))
  .sort((a, b) => {
    const na = +(a.match(/(\d+)$/) || [])[1] || 0;
    const nb = +(b.match(/(\d+)$/) || [])[1] || 0;
    return na - nb;
  });

// group by sub-family (the segment after chart-, e.g. chart-grid -> "grid")
const byGroup = {};
for (const k of Object.keys(chartTokens)) {
  const seg = k.replace(/^--/, "").split("-").slice(1).join("-").split("-")[0] || "(root)";
  (byGroup[seg] = byGroup[seg] || []).push(k);
}

// ---------- HTML class/markup signals ----------
function scanHtmlSignals(target) {
  const classSignals = {};
  const markupSignals = {};
  const inc = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
  const CHART_CLASS = /\b(chart|graph|sparkline|gauge|legend|axis|recharts|nivo|d3|visx|plot|series)[\w-]*/gi;
  const MARKUP = [
    { name: "svgChartHints", re: /class="[^"]*(chart|recharts|nivo|visx|plot)[^"]*"/gi },
    { name: "canvas", re: /<canvas\b/gi },
    { name: "rechartsRoot", re: /recharts-(wrapper|surface)/gi },
  ];
  for (const f of htmlFiles) {
    const html = fs.readFileSync(f, "utf8");
    let m; CHART_CLASS.lastIndex = 0;
    while ((m = CHART_CLASS.exec(html))) inc(classSignals, m[0].toLowerCase());
    for (const sig of MARKUP) { sig.re.lastIndex = 0; const n = (html.match(sig.re) || []).length; if (n) inc(markupSignals, sig.name, n); }
  }
  target.classSignals = Object.fromEntries(Object.entries(classSignals).sort((a, b) => b[1] - a[1]).slice(0, 40));
  target.markupSignals = markupSignals;
}

const out = {
  generatedAt: new Date().toISOString(),
  captureDir: CAP,
  cssFilesScanned: cssFiles.length,
  note: "Chart/data-viz tokens mined from the chart-* (configurable) custom-property family across detected theme roots. palette = indexed series colors in order (--chart-1, --chart-2, …). byTheme gives the full value table. classSignals/markupSignals show chart library/markup usage in the captured HTML.",
  familyRe: FAMILY_RE.source,
  themesDetected: Object.keys(themeMap),
  chartTokenCount: Object.keys(chartTokens).length,
  palette,
  byGroup: Object.fromEntries(Object.entries(byGroup).sort((a, b) => b[1].length - a[1].length)),
  byTheme: chartTokens,
};
scanHtmlSignals(out);
fs.writeFileSync(OUT, JSON.stringify(out, null, 2));

console.log("[extract-charts] css files:", cssFiles.length, "| html files:", htmlFiles.length);
console.log("  chart tokens:", out.chartTokenCount, "| series palette length:", palette.length);
console.log("  groups:", Object.keys(byGroup).join(", "));
console.log("  markup signals:", JSON.stringify(out.markupSignals));
console.log("  wrote", OUT);
