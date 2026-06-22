// extract-breakpoints.js — Mine the RESPONSIVE breakpoint system from CSS.
//
// PURPOSE
//   Deterministically extract every media/container query breakpoint using the
//   shared at-rule-aware walker (lib/css-parse). Handles BOTH classic syntax
//   (min-width / max-width / min-height / max-height) AND the modern range
//   syntax (width >= 48rem, 768px <= width, height > 30em) AND container queries
//   (@container (min-width: ...) / (width >= ...)). Reports the distinct
//   breakpoint VALUES (normalized to px when the unit is px/rem/em) ranked by how
//   many rules each gates, plus the raw query strings. Values are facts.
//
// INPUTS
//   config (argv[2] || ./run.config.json):
//     captureDir (required) — dir containing localized CSS (and/or *.html)
//   files: <captureDir>/**/*.css  (falls back to inline <style> in *.html)
//
// OUTPUT
//   <captureDir>/breakpoints-data.json
const fs = require("fs");
const path = require("path");
const { walkRules } = require("./lib/css-parse");

// ---------- config ----------
const cfgPath = path.resolve(process.argv[2] || "run.config.json");
if (!fs.existsSync(cfgPath)) { console.error(`[extract-breakpoints] config not found: ${cfgPath}`); process.exit(1); }
const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
const cfgDir = path.dirname(cfgPath);
const resolveRel = (p) => path.isAbsolute(p) ? p : path.resolve(cfgDir, p);
if (!cfg.captureDir) { console.error("[extract-breakpoints] cfg.captureDir is required."); process.exit(1); }
const CAP = resolveRel(cfg.captureDir);
if (!fs.existsSync(CAP)) { console.error(`[extract-breakpoints] captureDir missing: ${CAP}`); process.exit(1); }
const OUT = path.join(CAP, "breakpoints-data.json");

// assume 16px root unless config overrides (for rem/em -> px normalization)
const REM_PX = (cfg.breakpoints && cfg.breakpoints.remBasePx) || 16;

// ---------- collect CSS ----------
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
if (!cssFiles.length) {
  for (const f of walkFiles(CAP, (n) => /\.html$/i.test(n))) {
    const html = fs.readFileSync(f, "utf8");
    for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) css += "\n" + m[1];
  }
}
if (!css.trim()) {
  const empty = {
    generatedAt: new Date().toISOString(), captureDir: CAP,
    warning: "No CSS found in captureDir — run localize/extract first.",
    breakpoints: [], containerBreakpoints: [], queries: [], containerQueries: [], containerNames: [],
  };
  fs.writeFileSync(OUT, JSON.stringify(empty, null, 2));
  console.warn("[extract-breakpoints] no CSS; wrote empty breakpoints-data.json"); process.exit(0);
}

// ---------- value normalization ----------
function toPx(numStr, unit) {
  const n = parseFloat(numStr);
  if (Number.isNaN(n)) return null;
  if (unit === "px" || unit === "") return Math.round(n);
  if (unit === "rem" || unit === "em") return Math.round(n * REM_PX);
  return null; // vw/vh/ch/etc. — keep raw, don't fake a px value
}

// Extract every (feature : value) pair AND every range comparison from a query
// params string. Returns [{ feature, op, raw, px }].
function parseQuery(params) {
  const out = [];
  // classic: (min-width: 768px), (max-height: 30em), (width: 600px)
  for (const m of params.matchAll(/\(\s*(min|max)?-?(width|height)\s*:\s*([\d.]+)(px|rem|em|vw|vh|ch|%)?\s*\)/gi)) {
    const minmax = (m[1] || "").toLowerCase();
    const feature = m[2].toLowerCase();
    const op = minmax === "min" ? ">=" : minmax === "max" ? "<=" : "=";
    out.push({ feature, op, raw: `${m[3]}${m[4] || ""}`, px: toPx(m[3], (m[4] || "").toLowerCase()) });
  }
  // range syntax: (width >= 48rem) | (768px <= width) | (height > 30em) | (width < 600px)
  // feature OP value
  for (const m of params.matchAll(/\(\s*(width|height)\s*(<=|>=|<|>|=)\s*([\d.]+)(px|rem|em|vw|vh|ch|%)?\s*\)/gi)) {
    out.push({ feature: m[1].toLowerCase(), op: m[2], raw: `${m[3]}${m[4] || ""}`, px: toPx(m[3], (m[4] || "").toLowerCase()) });
  }
  // range syntax: value OP feature  (e.g. 768px <= width)
  for (const m of params.matchAll(/\(\s*([\d.]+)(px|rem|em|vw|vh|ch|%)?\s*(<=|>=|<|>|=)\s*(width|height)\s*\)/gi)) {
    // flip the operator so it reads feature-relative
    const flip = { "<=": ">=", ">=": "<=", "<": ">", ">": "<", "=": "=" }[m[3]];
    out.push({ feature: m[4].toLowerCase(), op: flip, raw: `${m[1]}${m[2] || ""}`, px: toPx(m[1], (m[2] || "").toLowerCase()) });
  }
  return out;
}

// ---------- walk: count rules under each media/container query ----------
const mediaQueryRules = {};      // raw params -> rule count
const containerQueryRules = {};  // raw params -> rule count
const bpAccum = {};              // "min-width 768px" key -> { feature, op, px, raw, rules }
const cbpAccum = {};             // container variant
const containerNames = new Set();

function recordBp(accum, parsed, rulesAdded) {
  for (const p of parsed) {
    const key = `${p.feature}|${p.op}|${p.raw}`;
    const e = (accum[key] = accum[key] || { feature: p.feature, op: p.op, raw: p.raw, px: p.px, rules: 0 });
    e.rules += rulesAdded;
  }
}

walkRules(css, ({ atChain }) => {
  // For each rule, attribute it to the *innermost* media/container query it sits in.
  for (const a of atChain) {
    if (a.name === "media") {
      mediaQueryRules[a.params] = (mediaQueryRules[a.params] || 0) + 1;
    } else if (a.name === "container") {
      containerQueryRules[a.params] = (containerQueryRules[a.params] || 0) + 1;
      // capture optional container name: @container sidebar (min-width: ...)
      const nameMatch = a.params.match(/^\s*([a-zA-Z_][\w-]*)\s*(?=\()/);
      if (nameMatch) containerNames.add(nameMatch[1]);
    }
  }
});

// Now turn the per-query rule counts into per-breakpoint counts.
for (const [params, rules] of Object.entries(mediaQueryRules)) recordBp(bpAccum, parseQuery(params), rules);
for (const [params, rules] of Object.entries(containerQueryRules)) recordBp(cbpAccum, parseQuery(params), rules);

function finalize(accum) {
  return Object.values(accum)
    .sort((a, b) => (a.px ?? Infinity) - (b.px ?? Infinity) || b.rules - a.rules)
    .map(e => ({ feature: e.feature, op: e.op, value: e.raw, px: e.px, rulesGated: e.rules }));
}
const sortCount = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([params, rules]) => ({ query: params.trim(), rulesGated: rules }));

const breakpoints = finalize(bpAccum);
const containerBreakpoints = finalize(cbpAccum);

const out = {
  generatedAt: new Date().toISOString(),
  captureDir: CAP,
  cssFilesScanned: cssFiles.length,
  remBasePx: REM_PX,
  note: "Breakpoints mined from @media and @container queries. Both classic (min/max-width) AND modern range syntax (width >= …, … <= width) are normalized to a feature/op/value triple; px is the px-equivalent (rem/em × remBasePx); vw/vh/ch are left without a px. rulesGated = how many rules each breakpoint condition gates (proxy for importance).",
  breakpoints,
  containerBreakpoints,
  containerNames: [...containerNames].sort(),
  // distinct px widths used as min-width (the canonical responsive scale)
  minWidthScalePx: [...new Set(breakpoints.filter(b => b.feature === "width" && b.op === ">=" && b.px != null).map(b => b.px))].sort((a, b) => a - b),
  rawMediaQueries: sortCount(mediaQueryRules),
  rawContainerQueries: sortCount(containerQueryRules),
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 2));

console.log("[extract-breakpoints] css files:", cssFiles.length);
console.log("  media breakpoints:", breakpoints.length, "| container breakpoints:", containerBreakpoints.length);
console.log("  min-width scale (px):", JSON.stringify(out.minWidthScalePx));
console.log("  container names:", JSON.stringify(out.containerNames));
console.log("  wrote", OUT);
