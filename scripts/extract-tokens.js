#!/usr/bin/env node
/* =============================================================================
 * extract-tokens.js — Phase 2 deterministic CSS token extraction (generalized)
 *
 * PURPOSE
 *   Mine the ground-truth token system out of a target site's captured CSS:
 *   theme-scoped custom properties, @font-face faces, semantic component class
 *   declarations, and token groupings. Emits DATA only (never authored values)
 *   for the BUILD phase (gen-tokens.js) to turn into value-exact CSS.
 *
 * INPUTS
 *   argv[2] || ./run.config.json  — the run config. Keys used:
 *     captureDir      (required) dir holding the localized clone / captured CSS
 *     outDir          (optional) only used to resolve relative captureDir sanity
 *     themeSelectors  "auto" (detect) | explicit array of theme selectors, OR
 *                     an object { themeName: "selector" } to name themes
 *     skipPaths       path-prefix fragments to exclude when discovering CSS
 *   CSS files: every *.css found recursively under captureDir (skipPaths-filtered).
 *
 * OUTPUTS (written into captureDir)
 *   _tokens-merged.json  { "--token": { theme: value|null, ... } }
 *   _tokens-base.json    { "--token": value }  base/:root vars (non-theme-scoped)
 *   _fonts.json          [ @font-face decls ]
 *   _classes.json        [ { sel, decls } ]   semantic component class rules
 *   _token-groups.json   { groupPrefix: count }  (sorted desc)
 *
 * If the target is NOT token-driven (few/zero custom props), the token files are
 * written EMPTY-BUT-VALID and a clear warning tells you to lean on the Phase 2b
 * computed-style pass (computed-tokens.json) as the primary source.
 * ========================================================================== */
"use strict";

const fs = require("fs");
const path = require("path");
const { walkRules, collectVarSelectors, fontFaces, classDeclMap } = require("./lib/css-parse");
const { expect, done } = require("./lib/expect");

// ---- config loading -------------------------------------------------------
const cfgPath = path.resolve(process.argv[2] || "run.config.json");
if (!fs.existsSync(cfgPath)) {
  console.error(`[extract-tokens] config not found: ${cfgPath}\n` +
    `Pass the path as argv[2] or create ./run.config.json (see config/run.config.example.json).`);
  process.exit(1);
}
let cfg;
try {
  cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
} catch (e) {
  console.error(`[extract-tokens] could not parse config ${cfgPath}: ${e.message}`);
  process.exit(1);
}
const cfgDir = path.dirname(cfgPath);

// Resolve a config path relative to the config file's dir (fallback to cwd).
function resolveCfgPath(p) {
  if (!p) return null;
  return path.isAbsolute(p) ? p : path.resolve(cfgDir, p);
}

const captureDir = resolveCfgPath(cfg.captureDir);
if (!captureDir) {
  console.error("[extract-tokens] required config field `captureDir` is missing.");
  process.exit(1);
}
if (!fs.existsSync(captureDir)) {
  console.error(`[extract-tokens] captureDir does not exist: ${captureDir}\n` +
    `Run Phase 1 capture/localize first — there is nothing to extract yet.`);
  process.exit(1);
}

const skipPaths = Array.isArray(cfg.skipPaths) ? cfg.skipPaths : [];
const themeSel = cfg.themeSelectors == null ? "auto" : cfg.themeSelectors;

// ---- discover & read CSS --------------------------------------------------
function walkDir(dir, acc) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch { return acc; }
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    const rel = path.relative(captureDir, full).split(path.sep).join("/");
    if (skipPaths.some(sp => ("/" + rel).includes(sp))) continue;
    if (ent.isDirectory()) {
      if (ent.name === "node_modules" || ent.name === ".git") continue;
      walkDir(full, acc);
    } else if (ent.isFile() && ent.name.toLowerCase().endsWith(".css")) {
      acc.push(full);
    }
  }
  return acc;
}

const cssFiles = walkDir(captureDir, []);
const outFiles = {
  merged: path.join(captureDir, "_tokens-merged.json"),
  base: path.join(captureDir, "_tokens-base.json"),
  fonts: path.join(captureDir, "_fonts.json"),
  classes: path.join(captureDir, "_classes.json"),
  groups: path.join(captureDir, "_token-groups.json"),
};

function writeAll({ merged, base, fonts, classes, groups }) {
  fs.writeFileSync(outFiles.merged, JSON.stringify(merged, null, 2));
  fs.writeFileSync(outFiles.base, JSON.stringify(base, null, 2));
  fs.writeFileSync(outFiles.fonts, JSON.stringify(fonts, null, 2));
  fs.writeFileSync(outFiles.classes, JSON.stringify(classes, null, 2));
  fs.writeFileSync(outFiles.groups, JSON.stringify(groups, null, 2));
}

if (cssFiles.length === 0) {
  console.warn(`[extract-tokens] No .css files found under ${captureDir}.`);
  console.warn("  Writing empty-but-valid token files. This target is not CSS-token-driven");
  console.warn("  (or the localize step has not produced CSS). Lean on the Phase 2b");
  console.warn("  computed-style pass (computed-tokens.json) as the PRIMARY token source.");
  writeAll({ merged: {}, base: {}, fonts: [], classes: [], groups: {} });
  process.exit(0);
}

const css = cssFiles.map(f => {
  try { return fs.readFileSync(f, "utf8"); } catch { return ""; }
}).join("\n");

// ---- theme detection ------------------------------------------------------
// A "theme" is a selector (or @media prefers-color-scheme block) that defines a
// bundle of custom properties. We map each detected theme to a stable name.

const PREFERS_RE = /prefers-color-scheme\s*:\s*(dark|light)/i;

// `light`/`dark` as a selector segment: must START at a delimiter (so we don't
// match inside "lightning"/"highlight") and must NOT be followed by another
// letter (so "lightbox" is rejected, but "light_high_contrast" / "light." pass).
const SCHEME_RE = /(?:^|[.\[\s=_>~+-])(light|dark)(?![a-z])/;

// Normalize an arbitrary selector into a readable theme key (preserve specifics
// like "light_high_contrast" / a custom [data-theme="x"] value when present).
function themeNameFor(selector) {
  const s = selector.toLowerCase();
  const hc = /high[_\-\s]?contrast/.test(s) ? "_high_contrast" : "";
  // explicit data-theme attribute value wins (covers light/dark/custom names)
  const attr = s.match(/data-theme\s*=\s*["']?([a-z0-9_-]+)/);
  if (attr) {
    const v = attr[1];
    if (/^(light|dark)/.test(v)) return v.replace(/[_-]?high[_-]?contrast.*/, "") + hc;
    return v + hc;
  }
  const m = s.match(SCHEME_RE);
  if (m) return m[1] + hc;
  return null;
}

// Collect { themeName: { '--x': value } } from the CSS.
const themeVars = {};        // detected theme -> vars
const baseVars = {};         // :root / * / html non-theme vars
const detectedThemeSelectors = []; // for reporting

function addVars(theme, vars) {
  themeVars[theme] = themeVars[theme] || {};
  Object.assign(themeVars[theme], vars);
}

if (themeSel === "auto") {
  // 1) selector-scoped theme roots (>=3 custom props) via the shared walker.
  const varSelectors = collectVarSelectors(css, 1);
  for (const { selector, vars } of varSelectors) {
    const sel = selector.trim();
    // base/root scope: :root, html, *, body — no theme qualifier
    const isRootish = /^(:root|html|body|\*)\b/.test(sel) && !themeNameFor(sel);
    if (isRootish) {
      Object.assign(baseVars, vars);
      // a :root may ALSO be the default (light) theme on many sites — record it
      // as the light theme baseline so single-theme sites still produce output.
      addVars("light", vars);
      continue;
    }
    const tname = themeNameFor(sel);
    if (tname) {
      addVars(tname, vars);
      detectedThemeSelectors.push(`${sel} → ${tname}`);
    }
  }

  // 2) prefers-color-scheme @media blocks (vars nested inside).
  walkRules(css, ({ selectors, decls, atChain }) => {
    const vars = Object.fromEntries(Object.entries(decls).filter(([k]) => k.startsWith("--")));
    if (!Object.keys(vars).length) return;
    const media = atChain.find(a => a.name === "media" && PREFERS_RE.test(a.params || ""));
    if (!media) return;
    const scheme = (media.params.match(PREFERS_RE) || [, "light"])[1].toLowerCase();
    // hint from the selector inside the media (e.g. :root within @media dark)
    addVars(scheme, vars);
    detectedThemeSelectors.push(`@media(${scheme}) ${selectors.join(",")} → ${scheme}`);
  });
} else {
  // explicit selectors: array (auto-name) or object { name: selector }
  let entries;
  if (Array.isArray(themeSel)) {
    entries = themeSel.map(sel => [themeNameFor(sel) || sel.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "") || "theme", sel]);
  } else if (themeSel && typeof themeSel === "object") {
    entries = Object.entries(themeSel);
  } else {
    console.error("[extract-tokens] `themeSelectors` must be \"auto\", an array, or an object.");
    process.exit(1);
  }
  // build a selector -> vars index once
  const bySel = {};
  for (const { selector, vars } of collectVarSelectors(css, 1)) {
    bySel[selector.trim()] = Object.assign(bySel[selector.trim()] || {}, vars);
  }
  for (const [name, sel] of entries) {
    const target = sel.trim();
    // match exact selector, or a comma-group member containing it
    const matched = {};
    for (const [s, vars] of Object.entries(bySel)) {
      if (s === target || s.split(",").map(x => x.trim()).includes(target)) Object.assign(matched, vars);
    }
    addVars(name, matched);
    detectedThemeSelectors.push(`${target} → ${name} (${Object.keys(matched).length})`);
  }
  // still capture base/root vars for reference
  for (const { selector, vars } of collectVarSelectors(css, 1)) {
    if (/^(:root|html|body|\*)\b/.test(selector.trim()) && !themeNameFor(selector)) Object.assign(baseVars, vars);
  }
}

// ---- merged token table: var -> { theme: value|null } ---------------------
const themeNames = Object.keys(themeVars).sort();
const allVarNames = new Set();
themeNames.forEach(t => Object.keys(themeVars[t]).forEach(k => allVarNames.add(k)));

const merged = {};
for (const v of [...allVarNames].sort()) {
  merged[v] = {};
  for (const t of themeNames) merged[v][t] = themeVars[t][v] ?? null;
}

// ---- token groups (by first segment after --) ----------------------------
const groups = {};
for (const v of Object.keys(merged)) {
  const g = v.replace(/^--/, "").split(/[-_]/)[0] || "_";
  (groups[g] = groups[g] || []).push(v);
}
const groupCounts = Object.fromEntries(
  Object.entries(groups).sort((a, b) => b[1].length - a[1].length).map(([k, v]) => [k, v.length])
);

// ---- @font-face -----------------------------------------------------------
const fonts = fontFaces(css);

// ---- semantic component class declarations --------------------------------
// Keep the proven semantic family filter, but make it broad + generalized.
const FAMILY = /(type|button|btn|input|field|link|page|text|surface|bg|badge|status|menu|tooltip|notification|toast|modal|dialog|shell|stepper|tab|nav|switch|toggle|checkbox|radio|card|panel|table|chip|pill|dropdown|select|divider|separator|focus|logs|chart|banner|avatar|skeleton|spinner|loader|progress|breadcrumb|segmented|alert|popover|sheet|drawer|accordion|slider|label|heading|title|caption|body|display|prose)/i;
const classRules = [];
const seenClass = new Set();
for (const { sel, decls } of classDeclMap(css)) {
  if (sel.length > 200) continue;
  if (!FAMILY.test(sel)) continue;
  if (!Object.keys(decls).length) continue;
  const key = sel + "::" + JSON.stringify(decls);
  if (seenClass.has(key)) continue;
  seenClass.add(key);
  classRules.push({ sel, decls });
}

// ---- write ----------------------------------------------------------------
writeAll({ merged, base: baseVars, fonts, classes: classRules, groups: groupCounts });

// ---- report ---------------------------------------------------------------
console.log(`[extract-tokens] config: ${cfgPath}`);
console.log(`[extract-tokens] css files: ${cssFiles.length}, total bytes: ${css.length}`);
console.log(`[extract-tokens] theme detection mode: ${themeSel === "auto" ? "auto" : "explicit"}`);
console.log(`[extract-tokens] themes (${themeNames.length}): ` +
  (themeNames.length ? themeNames.map(t => `${t}=${Object.keys(themeVars[t]).length}`).join(", ") : "(none)"));
if (detectedThemeSelectors.length) {
  console.log("[extract-tokens] theme roots:");
  detectedThemeSelectors.slice(0, 16).forEach(s => console.log("   " + s));
}
console.log(`[extract-tokens] merged token count: ${Object.keys(merged).length}`);
console.log(`[extract-tokens] base/:root vars: ${Object.keys(baseVars).length}`);
console.log(`[extract-tokens] @font-face: ${fonts.length}`);
console.log(`[extract-tokens] semantic class rules: ${classRules.length}`);
console.log(`[extract-tokens] top groups: ` +
  Object.entries(groupCounts).slice(0, 16).map(([k, v]) => `${k}(${v})`).join(", "));

if (Object.keys(merged).length < 8) {
  console.warn("\n[extract-tokens] WARNING: very few custom properties were found " +
    `(${Object.keys(merged).length}). This target is likely NOT token-driven ` +
    "(utility-compiled, CSS-in-JS, or inline/atomic).");
  console.warn("  Treat the Phase 2b computed-style pass (computed-tokens.json) as the");
  console.warn("  PRIMARY source of token values; raw-CSS extraction will be sparse.");
}
console.log(`\n[extract-tokens] wrote: ${Object.values(outFiles).map(p => path.basename(p)).join(", ")} → ${captureDir}`);

// ---- a zero here is a broken parser, not an empty target ------------------
// A SPARSE token table is legitimate (utility-compiled targets keep their values in classes).
// But zero CSS parsed at all, or zero class rules, means the walker shattered — which is
// exactly how the escaped-quote bug hid every @font-face and left the licensing gate with an
// empty list to approve.
console.log("\n[extract-tokens] expectations:");
expect(cfg, "css.bytesParsed", css.length,
  "No CSS was parsed at all. Either captureDir holds no stylesheets (re-run Phase 1) or the " +
  "file discovery is filtering everything out (check cfg.skipPaths).");
expect(cfg, "classes.ruleCount", classRules.length,
  "Zero class rules parsed from non-empty CSS. The CSS walker is shattering — this is the " +
  "signature of the escaped-quote desync (a `\\\"` inside a selector opening a phantom string " +
  "and swallowing thousands of chars). Do NOT proceed: every downstream count is undercounted.");
expect(cfg, "fonts.faceCount", fonts.length,
  "Zero @font-face rules. If the target really does ship webfonts, the walker is broken — and " +
  "this exact zero is what let the Phase 6 licensing gate inspect an EMPTY LIST, find no " +
  "commercial fonts in it, and report PASS on a proprietary typeface. If the target genuinely " +
  "uses only system fonts, waive it (and note that fonts declared via --font-* tokens rather " +
  "than @font-face still need checking by hand).");
done(cfg, "extract-tokens");
