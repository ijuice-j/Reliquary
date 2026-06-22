// classify-target.js — route the extraction pipeline by classifying the target.
//
// Reads representative captured HTML (and any localized CSS) and scores the target as one
// of: token-driven | utility-compiled | css-in-js | inline | shadow-dom | mixed.
// The classification decides whether raw-CSS token extraction (Phase 2) will work, or
// whether the computed-style pass (Phase 2b) is MANDATORY as the primary token source.
//
// Signals (all deterministic, derived from the captured DOM/CSS — no guessing):
//   - custom-property count: # of distinct --vars defined across <style>/linked CSS
//   - theme blocks: prefers-color-scheme / [data-theme] / .dark / .theme.* var roots
//   - semantic-vs-hashed class ratio: human class names vs hashed (css-modules / css-in-js
//     / atomic) class names on elements
//   - utility-class density: short atomic utilities (Tailwind-like: px-3, h-10, flex, …)
//   - runtime <style>: count + bytes of inline/injected <style> (css-in-js / styled signal)
//   - inline style= usage: per-element inline styles (inline/atomic signal)
//   - shadow DOM: <template shadowrootmode> / declared shadow roots / custom elements
//
// INPUTS
//   config (argv[2] || ./run.config.json): captureDir, captureMode (optional override),
//     themeSelectors
//   files: <captureDir>/*.html (+ optional <captureDir>/static/**/*.css from localize.js)
//
// OUTPUTS
//   <captureDir>/classification.json  — full signal table + scores + verdict + route
//   prints the recommended route and whether the computed-style pass is mandatory

const fs = require("fs");
const path = require("path");
const { loadConfig, require_ } = require("./lib/config");
const cssParse = require("./lib/css-parse");

const { cfg, resolve } = loadConfig();
const CAP = resolve(require_(cfg, "captureDir", "Where the captured *.html live (Phase 1)."));

if (!fs.existsSync(CAP)) {
  console.error(`\n[classify] captureDir does not exist: ${CAP}\nRun Phase 1 (capture) first.\n`);
  process.exit(1);
}

const htmlFiles = fs.readdirSync(CAP).filter(f => f.endsWith(".html") && fs.statSync(path.join(CAP, f)).isFile());
if (!htmlFiles.length) {
  console.error(`\n[classify] No *.html files found directly in ${CAP}. Capture pages first.\n`);
  process.exit(1);
}

// ---- gather inputs ----
const htmls = htmlFiles.map(f => ({ file: f, html: fs.readFileSync(path.join(CAP, f), "utf8") }));

// linked/localized CSS (from localize.js), if present — gives us full var/theme coverage.
function findCss(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) findCss(p, acc);
    else if (e.name.toLowerCase().endsWith(".css")) acc.push(p);
  }
  return acc;
}
const cssFiles = findCss(path.join(CAP, "static"));
const linkedCss = cssFiles.map(f => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } }).join("\n");

// inline <style> across pages (runtime/css-in-js signal)
let inlineStyleCss = "", inlineStyleCount = 0, inlineStyleBytes = 0;
for (const { html } of htmls) {
  for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    inlineStyleCount++;
    inlineStyleBytes += m[1].length;
    inlineStyleCss += "\n" + m[1];
  }
}

const allCss = linkedCss + "\n" + inlineStyleCss;

// ---- signal: custom properties + theme roots ----
const varDefs = new Set();
for (const m of allCss.matchAll(/(^|[\s;{])(--[\w-]+)\s*:/g)) varDefs.add(m[2]);
// also count vars defined via inline style="--x:..." on elements
let inlineVarDefs = 0;
for (const { html } of htmls) {
  for (const m of html.matchAll(/style="([^"]*)"/gi)) {
    if (/--[\w-]+\s*:/.test(m[1])) inlineVarDefs += (m[1].match(/--[\w-]+\s*:/g) || []).length;
  }
}

// theme blocks: prefers-color-scheme, [data-theme], .dark, .theme.* var roots
const themeSignals = {
  prefersColorScheme: /@media[^{]*prefers-color-scheme/i.test(allCss),
  dataTheme: /\[data-theme/i.test(allCss) || htmls.some(h => /\bdata-theme=/i.test(h.html)),
  darkClass: /(^|[\s,.])\.dark\b/.test(allCss) || htmls.some(h => /class="[^"]*\bdark\b/i.test(h.html)),
  themeDot: /\.theme\.[a-z]/i.test(allCss),
};
// var roots with many vars (token roots) via the shared walker (at-rule-aware, safe)
let themeVarRoots = 0;
try { themeVarRoots = cssParse.collectVarSelectors(allCss, 5).length; } catch { /* tolerate */ }

// ---- signal: class-name shape (semantic vs hashed) + utility density ----
const HASHED = [
  /^[a-z]{1,3}[A-Za-z0-9]*_[A-Za-z0-9]{4,}$/, // css-modules: Button_root__x1Y2
  /^css-[0-9a-z]{5,}$/i,                       // emotion/styled: css-1ab2c3
  /^sc-[A-Za-z0-9]{5,}$/,                      // styled-components: sc-bdVaJa
  /^[a-z0-9]{6,}$/i,                           // bare hash-ish chunk (no separators, long)
  /^_[A-Za-z0-9]{5,}$/,                        // some compilers: _1x2y3z
];
const UTILITY = /^-?(?:[a-z]+:)*(?:[mp][xytrbl]?|gap|space|flex|grid|inline|block|hidden|w|h|min|max|text|font|leading|tracking|rounded|border|bg|fill|stroke|shadow|z|top|right|bottom|left|inset|justify|items|content|self|order|col|row|absolute|relative|fixed|sticky|overflow|opacity|cursor|transition|duration|ease|scale|rotate|translate|ring|outline|aspect|size)(?:-[\w./[\]%#()-]+)?$/;
function classShape(cls) {
  if (cls.length <= 1) return "other";
  if (UTILITY.test(cls)) return "utility";
  // semantic: contains a dash-joined word and is human-readable, not hashed
  if (/^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/i.test(cls) && !HASHED.some(re => re.test(cls))) return "semantic";
  if (HASHED.some(re => re.test(cls))) return "hashed";
  if (/^[a-z][a-z0-9]*$/i.test(cls)) return "semantic"; // single readable word
  return "other";
}

const shape = { semantic: 0, hashed: 0, utility: 0, other: 0 };
const classFreq = {};
let elementsWithClass = 0;
for (const { html } of htmls) {
  for (const m of html.matchAll(/\sclass="([^"]*)"/gi)) {
    elementsWithClass++;
    for (const c of m[1].split(/\s+/).filter(Boolean)) {
      classFreq[c] = (classFreq[c] || 0) + 1;
      shape[classShape(c)]++;
    }
  }
}
const totalClassTokens = shape.semantic + shape.hashed + shape.utility + shape.other;

// ---- signal: inline style= density ----
let inlineStyleAttrs = 0;
for (const { html } of htmls) inlineStyleAttrs += (html.match(/\sstyle="/gi) || []).length;

// ---- signal: shadow DOM ----
const shadow = {
  declarativeRoots: htmls.reduce((n, h) => n + (h.html.match(/<template\b[^>]*shadowroot(?:mode)?=/gi) || []).length, 0),
  customElements: (() => {
    const set = new Set();
    for (const { html } of htmls) for (const m of html.matchAll(/<([a-z][a-z0-9]*-[a-z0-9-]+)\b/gi)) set.add(m[1].toLowerCase());
    return [...set];
  })(),
};

// ---- derive ratios ----
const ratio = (a, b) => (b > 0 ? +(a / b).toFixed(3) : 0);
const semanticRatio = ratio(shape.semantic, totalClassTokens);
const hashedRatio = ratio(shape.hashed, totalClassTokens);
const utilityRatio = ratio(shape.utility, totalClassTokens);
const inlineStyleDensity = ratio(inlineStyleAttrs, elementsWithClass || 1);

// ---- score each route (0..1-ish weighted evidence) ----
const themeBlockCount = Object.values(themeSignals).filter(Boolean).length + (themeVarRoots >= 2 ? 1 : 0);
const scores = {
  "token-driven":
    Math.min(1, varDefs.size / 80) * 0.5 +
    Math.min(1, themeBlockCount / 3) * 0.3 +
    Math.min(1, semanticRatio + 0.0) * 0.2,
  "utility-compiled":
    Math.min(1, utilityRatio * 1.4) * 0.7 +
    Math.min(1, Object.keys(classFreq).length / 300) * 0.3,
  "css-in-js":
    Math.min(1, hashedRatio * 1.6) * 0.5 +
    Math.min(1, inlineStyleCount / 20) * 0.3 +
    Math.min(1, inlineStyleBytes / 50000) * 0.2,
  "inline":
    Math.min(1, inlineStyleDensity * 2) * 0.7 +
    Math.min(1, inlineVarDefs / 50) * 0.3,
  "shadow-dom":
    Math.min(1, shadow.declarativeRoots / 5) * 0.7 +
    Math.min(1, shadow.customElements.length / 8) * 0.3,
};
for (const k of Object.keys(scores)) scores[k] = +scores[k].toFixed(3);

// rank; "mixed" if the top two are close and both meaningful
const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
const [topName, topScore] = ranked[0];
const [secondName, secondScore] = ranked[1];
let verdict = topScore < 0.15 ? "inline" : topName; // weakest fallback = inline/atomic
if (topScore >= 0.15 && secondScore >= 0.15 && topScore - secondScore < 0.12) verdict = "mixed";

// config override wins (captureMode != auto)
const override = cfg.captureMode && cfg.captureMode !== "auto" ? cfg.captureMode : null;
const route = override || verdict;

// the computed-style pass is the PRIMARY source for anything that isn't cleanly token-driven
const computedMandatory = route !== "token-driven";

const recommendation = {
  "token-driven": "Phase 2 raw-CSS token extraction works directly. The computed-style pass (Phase 2b) is recommended to resolve oklch/color-mix/var() chains, but raw CSS is the primary source.",
  "utility-compiled": "Atomic/utility classes carry the values, not named tokens. The computed-style pass (Phase 2b) is the PRIMARY token source; mine utility usage for the scale.",
  "css-in-js": "Styles are hashed/runtime-injected; named tokens will be sparse. The computed-style pass (Phase 2b) is MANDATORY as the primary source.",
  "inline": "Values live in element-level inline styles; there is little reusable CSS. The computed-style pass (Phase 2b) is MANDATORY.",
  "shadow-dom": "Styles are encapsulated in shadow roots; linked CSS won't reach them. The computed-style pass (Phase 2b) is MANDATORY and must pierce shadow roots (capture with composed/deep selectors).",
  "mixed": "Multiple strategies in play. Run BOTH raw-CSS extraction AND the computed-style pass; treat computed values as the tie-breaker / primary where named tokens are missing.",
}[route];

const out = {
  meta: {
    captureDir: CAP,
    pages: htmlFiles,
    cssFilesScanned: cssFiles.length,
    overridden: !!override,
    generatedAt: new Date().toISOString(),
  },
  signals: {
    customProperties: { defined: varDefs.size, inlineVarDefs },
    theme: { ...themeSignals, themeVarRoots, themeBlockCount },
    classShape: { ...shape, total: totalClassTokens, distinctClasses: Object.keys(classFreq).length },
    ratios: { semanticRatio, hashedRatio, utilityRatio, inlineStyleDensity },
    runtimeStyle: { inlineStyleTags: inlineStyleCount, inlineStyleBytes },
    inlineStyleAttrs,
    shadowDom: { declarativeRoots: shadow.declarativeRoots, customElementCount: shadow.customElements.length, customElements: shadow.customElements.slice(0, 30) },
    elementsWithClass,
  },
  scores,
  ranked: ranked.map(([name, score]) => ({ name, score })),
  verdict,
  route,
  computedStyleMandatory: computedMandatory,
  recommendation,
};

const outPath = path.join(CAP, "classification.json");
fs.writeFileSync(outPath, JSON.stringify(out, null, 2), "utf8");

// ---- report ----
console.log("[classify] pages:", htmlFiles.length, "| linked CSS files:", cssFiles.length, "| inline <style>:", inlineStyleCount);
console.log("[classify] custom properties defined:", varDefs.size, "| theme blocks:", themeBlockCount, "| token var-roots:", themeVarRoots);
console.log("[classify] class shape — semantic:", shape.semantic, "hashed:", shape.hashed, "utility:", shape.utility,
  `(sem ${semanticRatio} / hash ${hashedRatio} / util ${utilityRatio})`);
console.log("[classify] scores:", ranked.map(([n, s]) => `${n}=${s}`).join("  "));
console.log("[classify] ROUTE:", route + (override ? " (config override)" : ""));
console.log("[classify] computed-style pass (Phase 2b):", computedMandatory ? "MANDATORY (primary source)" : "recommended (raw CSS is primary)");
console.log("[classify] " + recommendation);
console.log("[classify] wrote", outPath);
