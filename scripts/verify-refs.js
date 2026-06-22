#!/usr/bin/env node
/* =============================================================================
 * verify-refs.js — deterministic CSS/HTML reference checker (a BUILD gate).
 *
 * Generalized from apps/vice/design-system/_build/verify-refs.js (which hardcoded
 * the host-provided allowlist and the four Render `.theme.*` strings). This
 * version reads the allowlist and the expected theme selectors from config +
 * tokens.json, so it works for any extracted system.
 *
 * PURPOSE: scan every var(--x) reference vs every --x definition across the
 * output dir and FAIL (exit 1) if any reference is HARD-broken (used without a
 * fallback AND never defined AND not on the host-provided allowlist). Also:
 *   - confirm every theme in tokens.json has a defining selector present in the
 *     emitted color CSS (so the explorer/toggle actually has values),
 *   - report --z-* (z-index) definition sources (should be exactly ONE file),
 *   - check brace balance per CSS file.
 *
 * INPUTS (config keys + files):
 *   - process.argv[2] || ./run.config.json
 *   - cfg.outDir                  — design-system output dir to scan (req.)
 *   - cfg.hostProvidedVars        — allowlist of var names defined by the
 *                                   consumer/runtime (e.g. ["--font-geist-sans"]);
 *                                   not flagged as broken. Optional array.
 *   - cfg.themeOutputMap          — { themeKey: selector } expected in the CSS
 *   - cfg.tokenPrefix             — if set, also allow `${tokenPrefix}-*` host vars
 *   - <outDir>/tokens.json        — meta.themes (the theme parity check)
 *   - <outDir>/tokens/colors.css  — (or any *colors*.css) — theme selector check
 *
 * OUTPUT: console report + non-zero exit on any HARD failure.
 * ========================================================================== */
"use strict";
const fs = require("fs");
const path = require("path");

const cfgPath = path.resolve(process.argv[2] || "run.config.json");
if (!fs.existsSync(cfgPath)) {
  console.error(`[verify-refs] config not found: ${cfgPath}\n` +
    `Usage: node verify-refs.js [path/to/run.config.json]`);
  process.exit(1);
}
const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
const cfgDir = path.dirname(cfgPath);
const rel = (p) => (p ? (path.isAbsolute(p) ? p : path.resolve(cfgDir, p)) : null);

const DS = rel(cfg.outDir);
if (!DS || !fs.existsSync(DS)) {
  console.error(`[verify-refs] cfg.outDir missing or not found: ${DS}`);
  process.exit(1);
}

// ---------- gather files to scan ----------
function walk(dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "_build" || e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (/\.(css|html)$/.test(e.name)) acc.push(p);
  }
  return acc;
}
const files = walk(DS);
if (!files.length) {
  console.error(`[verify-refs] no .css/.html files under ${DS}`);
  process.exit(1);
}

// ---------- host-provided / runtime-defined allowlist (config-driven) ----------
const ALLOW = new Set([
  // generic browser/anchor-positioning + popper runtime vars common to many UIs
  "--available-height", "--available-width", "--anchor-width", "--anchor-height",
  "--transform-origin",
  ...(Array.isArray(cfg.hostProvidedVars) ? cfg.hostProvidedVars : []),
]);
const allowPrefixes = [];
if (cfg.tokenPrefix) allowPrefixes.push(`--${String(cfg.tokenPrefix).replace(/^--/, "")}`);
// radix/popper family is host-provided when present
const allowRe = /^--radix-/;
const isAllowed = (name) =>
  ALLOW.has(name) || allowRe.test(name) || allowPrefixes.some((p) => name.startsWith(p));

// ---------- masking: ignore var()/defs that live in prose, not in CSS ----------
// A `var(--x)` written inside a CSS comment or in HTML body text is documentation,
// not a live reference — a real CSS engine never sees it. We blank those regions
// (preserving newlines so line numbers stay accurate) before scanning.
const blank = (s) => s.replace(/[^\n]/g, " ");
function maskCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, blank);
}
function maskHtml(html) {
  // keep ONLY CSS contexts: <style>…</style> blocks and style="…" attributes.
  // Everything else (body prose, comments, attributes) is blanked.
  let out = "";
  let i = 0; const n = html.length;
  const lower = html.toLowerCase();
  while (i < n) {
    const styleOpen = lower.indexOf("<style", i);
    const attrIdx = lower.indexOf('style="', i);
    // choose the nearest CSS context start
    let next = -1, kind = null;
    if (styleOpen !== -1 && (attrIdx === -1 || styleOpen < attrIdx)) { next = styleOpen; kind = "block"; }
    else if (attrIdx !== -1) { next = attrIdx; kind = "attr"; }
    if (next === -1) { out += blank(html.slice(i)); break; }
    out += blank(html.slice(i, next));
    if (kind === "block") {
      const gt = html.indexOf(">", next);
      const close = lower.indexOf("</style", gt === -1 ? next : gt);
      const end = close === -1 ? n : close;
      // blank the opening tag itself, keep the CSS body (with comments masked)
      const tagEnd = gt === -1 ? next : gt + 1;
      out += blank(html.slice(next, tagEnd));
      out += maskCssComments(html.slice(tagEnd, end));
      i = end;
    } else {
      const valStart = next + 'style="'.length;
      const valEnd = html.indexOf('"', valStart);
      const end = valEnd === -1 ? n : valEnd;
      out += blank(html.slice(next, valStart));
      out += html.slice(valStart, end);
      i = end;
    }
  }
  return out;
}

// ---------- scan definitions + references ----------
const defined = new Set();
const refs = []; // {name, hasFallback, file, line}
const braceIssues = [];
for (const f of files) {
  const rawTxt = fs.readFileSync(f, "utf8");
  const isHtml = f.endsWith(".html");
  const txt = isHtml ? maskHtml(rawTxt) : maskCssComments(rawTxt);
  // definitions: "--name:" as a declaration. Avoid matching var(--name, ...)
  // (those have '(' immediately before the name).
  for (const m of txt.matchAll(/(^|[\s;{])(--[\w-]+)\s*:/g)) defined.add(m[2]);
  // references: var(--name  then , (fallback) or )
  const lines = txt.split(/\r?\n/);
  lines.forEach((ln, i) => {
    for (const m of ln.matchAll(/var\(\s*(--[\w-]+)\s*([,)])/g)) {
      refs.push({ name: m[1], hasFallback: m[2] === ",", file: path.relative(DS, f), line: i + 1 });
    }
  });
  // brace balance (CSS only; HTML braces in scripts are fine)
  if (f.endsWith(".css")) {
    const ob = (txt.match(/{/g) || []).length, cb = (txt.match(/}/g) || []).length;
    if (ob !== cb) braceIssues.push({ file: path.relative(DS, f), open: ob, close: cb });
  }
}

const hardBroken = refs.filter((r) => !r.hasFallback && !defined.has(r.name) && !isAllowed(r.name));
const softMissing = refs.filter((r) => r.hasFallback && !defined.has(r.name) && !isAllowed(r.name));

// ---------- z-index definition sources ----------
const zDefs = {};
for (const f of files) {
  const rawTxt = fs.readFileSync(f, "utf8");
  const txt = f.endsWith(".html") ? maskHtml(rawTxt) : maskCssComments(rawTxt);
  for (const m of txt.matchAll(/(^|[\s;{])(--z-[\w-]+)\s*:/g)) {
    const r = path.relative(DS, f);
    (zDefs[r] = zDefs[r] || new Set()).add(m[2]);
  }
}

// ---------- theme parity: every theme in tokens.json has a defining selector ----------
const themeReport = [];
let themeFailures = 0;
const tjPath = path.join(DS, "tokens.json");
let themes = [];
if (fs.existsSync(tjPath)) {
  try {
    const tj = JSON.parse(fs.readFileSync(tjPath, "utf8"));
    themes = (tj.meta && Array.isArray(tj.meta.themes)) ? tj.meta.themes : [];
  } catch (e) { console.warn(`[verify-refs] could not parse tokens.json: ${e.message}`); }
}
// find the color CSS (named colors.css, or any *color*.css)
const colorCssFiles = files.filter((f) => /colors?\.css$/i.test(path.basename(f)));
const colorCss = colorCssFiles.map((f) => fs.readFileSync(f, "utf8")).join("\n");
const themeOutputMap = cfg.themeOutputMap || {};
if (themes.length && colorCss) {
  for (const t of themes) {
    // the selector the theme should be emitted under, else the theme key itself
    const sel = themeOutputMap[t];
    // accept either the mapped selector OR the raw theme key appearing in CSS
    // (e.g. ".theme.light_high_contrast"). Match the meaningful token of the selector.
    const needles = [];
    if (sel) needles.push(sel);
    needles.push(t);                       // raw key
    needles.push(t.replace(/_/g, "-"));    // dash form
    const present = needles.some((n) => colorCss.includes(n));
    themeReport.push(`${t}:${present ? "✓" : "✗"}`);
    if (!present) themeFailures++;
  }
} else if (themes.length && !colorCss) {
  themeFailures += themes.length;
  themes.forEach((t) => themeReport.push(`${t}:✗(no color css)`));
}

// ---------- report ----------
console.log(`[verify-refs] outDir: ${DS}`);
console.log(`files scanned: ${files.length}`);
console.log(`distinct vars defined: ${defined.size}`);
console.log(`total var() references: ${refs.length}`);

console.log(`\n=== HARD broken refs (no def, no fallback, not allowlisted) ===`);
console.log(hardBroken.length
  ? hardBroken.map((r) => `  ${r.name}  @ ${r.file}:${r.line}`).join("\n")
  : "  NONE ✅");

console.log(`\n=== soft missing (undefined but has fallback / host-provided?) ===`);
const softUniq = [...new Set(softMissing.map((r) => r.name))];
console.log(softUniq.length ? softUniq.map((n) => `  ${n}`).join("\n") : "  NONE");

console.log(`\n=== --z-* definition sources (should be exactly ONE file) ===`);
const zFiles = Object.entries(zDefs);
if (!zFiles.length) console.log("  (no --z-* tokens defined)");
else zFiles.forEach(([f, set]) => console.log(`  ${f}: ${set.size} z-tokens`));
const zSourceWarn = zFiles.length > 1;
if (zSourceWarn) console.log(`  ⚠ --z-* defined across ${zFiles.length} files — consolidate to one.`);

console.log(`\n=== theme parity (themes in tokens.json present in color CSS) ===`);
console.log("  " + (themeReport.length ? themeReport.join("  ") : "(no themes in tokens.json)"));

if (braceIssues.length) {
  console.log(`\n=== BRACE IMBALANCE ===`);
  braceIssues.forEach((b) => console.log(`  ${b.file}: { ${b.open} vs } ${b.close}`));
}

// ---------- verdict ----------
const failures = [];
if (hardBroken.length) failures.push(`${hardBroken.length} hard-broken var() reference(s)`);
if (themeFailures) failures.push(`${themeFailures} theme(s) missing a defining selector`);
if (braceIssues.length) failures.push(`${braceIssues.length} file(s) with unbalanced braces`);

console.log("");
if (failures.length) {
  console.error(`[verify-refs] FAIL — ${failures.join("; ")}`);
  process.exit(1);
}
console.log(`[verify-refs] PASS ✅${zSourceWarn ? " (warning: z-tokens split across files)" : ""}`);
process.exit(0);
