#!/usr/bin/env node
/* =============================================================================
 * gen-tokens.js — Phase 4 deterministic token generator (generalized)
 *
 * PURPOSE
 *   Turn the mined token DATA into value-exact, ready-to-ship CSS + machine JSON.
 *   Token VALUES are facts taken verbatim from the extraction; this script never
 *   hand-authors a value. Component recipes are re-authored elsewhere.
 *
 * INPUTS
 *   argv[2] || ./run.config.json — keys used:
 *     captureDir      (required) where extract-tokens.js wrote its JSON
 *     outDir          (required) design-system output root
 *     themeOutputMap  { themeName: "outputSelector" }  e.g. {light:":root", dark:".dark"}
 *     namingStrategy  "preserve" | "prefix" | "remap"  (default preserve)
 *     tokenPrefix     prefix applied when namingStrategy === "prefix" (or remap)
 *     fontRoleMap     { role: { source, alt } }  role = heading|sans|mono|...
 *     label           friendly project label for headers
 *     usageMode       "internal" | "shipping"  (shipping forces remap)
 *   FILES (in captureDir):
 *     _tokens-merged.json   (required) { "--token": { theme: value } }
 *     _classes.json         (required) [ { sel, decls } ]
 *     computed-tokens.json  (optional) resolved values from the Phase 2b pass;
 *                           merged in as ground truth when raw CSS is sparse.
 *
 * OUTPUTS
 *   outDir/tokens/colors.css      theme blocks mapped via themeOutputMap
 *   outDir/tokens/typography.css  type-* classes + font role stacks
 *   outDir/tokens.json            machine-readable token + typography map
 * ========================================================================== */
"use strict";

const fs = require("fs");
const path = require("path");
const { expect, done } = require("./lib/expect");

// ---- config ---------------------------------------------------------------
const cfgPath = path.resolve(process.argv[2] || "run.config.json");
if (!fs.existsSync(cfgPath)) {
  console.error(`[gen-tokens] config not found: ${cfgPath}`);
  process.exit(1);
}
let cfg;
try { cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8")); }
catch (e) { console.error(`[gen-tokens] could not parse config: ${e.message}`); process.exit(1); }
const cfgDir = path.dirname(cfgPath);
const resolveCfgPath = (p) => (!p ? null : path.isAbsolute(p) ? p : path.resolve(cfgDir, p));

const captureDir = resolveCfgPath(cfg.captureDir);
const outDir = resolveCfgPath(cfg.outDir);
if (!captureDir) { console.error("[gen-tokens] required config field `captureDir` is missing."); process.exit(1); }
if (!outDir) { console.error("[gen-tokens] required config field `outDir` is missing."); process.exit(1); }

const label = cfg.label || "design system";
let namingStrategy = cfg.namingStrategy || "preserve";
const tokenPrefix = cfg.tokenPrefix || "";
if (cfg.usageMode === "shipping" && namingStrategy !== "remap") {
  console.warn("[gen-tokens] usageMode=shipping → forcing namingStrategy=remap for trade-dress safety.");
  namingStrategy = "remap";
}
const fontRoleMap = cfg.fontRoleMap && typeof cfg.fontRoleMap === "object" ? cfg.fontRoleMap : {};

// ---- inputs ---------------------------------------------------------------
const mergedPath = path.join(captureDir, "_tokens-merged.json");
const classesPath = path.join(captureDir, "_classes.json");
const computedPath = path.join(captureDir, "computed-tokens.json");

if (!fs.existsSync(mergedPath)) {
  console.error(`[gen-tokens] missing ${mergedPath}\n  Run scripts/extract-tokens.js (Phase 2) first.`);
  process.exit(1);
}
const merged = JSON.parse(fs.readFileSync(mergedPath, "utf8"));
const classes = fs.existsSync(classesPath) ? JSON.parse(fs.readFileSync(classesPath, "utf8")) : [];

// ---- merge in the computed-style pass (Phase 2b) if present ---------------
// Accept either a flat { "--token": { theme: value } } shape, or an object with
// a `.tokens` field of that shape. Computed (resolved) values are treated as
// ground truth and FILL IN gaps / missing themes — never silently overwrite an
// already-present raw value (raw CSS authoring intent wins when both exist).
let computedMerged = {};
// Hoisted: the end-of-run expectations need these, and they were previously scoped inside the
// try{} below — so a zero computed merge on a computed-primary route could not be asserted on.
let classification = null;
let computedWins = false;
if (fs.existsSync(computedPath)) {
  try {
    const raw = JSON.parse(fs.readFileSync(computedPath, "utf8"));
    const candidate = raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw.tokens && typeof raw.tokens === "object" ? raw.tokens : raw)
      : {};
    for (const [tok, val] of Object.entries(candidate)) {
      if (!tok.startsWith("--")) continue;
      if (val && typeof val === "object" && !Array.isArray(val)) computedMerged[tok] = val;
    }
    // Whether computed values FILL GAPS or WIN OUTRIGHT depends on the route.
    //
    // classify-target.js sets computedStyleMandatory on non-token-driven targets, where
    // SKILL.md is explicit that the computed pass is the PRIMARY token source. Letting raw
    // CSS win there contradicts that doctrine and actively corrupts the table: a target
    // compiled by LightningCSS emits `light-dark()` as
    //   --tok: var(--lightningcss-light, <light>) var(--lightningcss-dark, <dark>);
    // i.e. BOTH values concatenated, switched by making one side collapse to nothing. As a
    // token value that is garbage — and it drags in --lightningcss-* refs that nothing
    // defines, so verify-refs fails on dangling vars. The resolved value is the only usable
    // one. When the route says computed is primary, computed wins.
    try { classification = JSON.parse(fs.readFileSync(path.join(captureDir, "classification.json"), "utf8")); } catch { /* optional */ }
    computedWins = !!(classification && classification.computedStyleMandatory);

    const before = Object.keys(merged).length;
    let overridden = 0;
    for (const [tok, themeMap] of Object.entries(computedMerged)) {
      merged[tok] = merged[tok] || {};
      for (const [theme, value] of Object.entries(themeMap)) {
        if (value == null) continue;
        if (merged[tok][theme] == null) { merged[tok][theme] = value; continue; }
        if (computedWins && merged[tok][theme] !== value) { merged[tok][theme] = value; overridden++; }
      }
    }
    console.log(`[gen-tokens] merged computed-tokens.json: ` +
      `${Object.keys(computedMerged).length} resolved tokens (table ${before} → ${Object.keys(merged).length})` +
      (computedWins ? `; route=${classification.route} → computed is PRIMARY, overrode ${overridden} raw value(s).` : `.`));
  } catch (e) {
    console.warn(`[gen-tokens] could not parse computed-tokens.json (${e.message}); ignoring.`);
  }
}

const names = Object.keys(merged).sort();
if (names.length === 0) {
  console.warn("[gen-tokens] WARNING: no tokens to emit. The target is not token-driven and no");
  console.warn("  computed-tokens.json was supplied. colors.css will be a documented stub.");
  console.warn("  Run the Phase 2b computed-style pass and re-run this script.");
}

// theme set = union of all theme keys present across tokens
const themeSet = new Set();
for (const n of names) Object.keys(merged[n] || {}).forEach(t => themeSet.add(t));

// ---- naming strategy ------------------------------------------------------
// preserve: keep source names. prefix: tokenPrefix + name. remap: prefix +
// stable name (we keep the structure but namespace it for trade-dress safety).
const renameCache = {};
function renameToken(name) {
  if (renameCache[name]) return renameCache[name];
  let out = name;
  if (namingStrategy === "prefix" || namingStrategy === "remap") {
    const p = tokenPrefix || (namingStrategy === "remap" ? "ds" : "");
    if (p) out = `--${p}-${name.replace(/^--/, "")}`;
  }
  renameCache[name] = out;
  return out;
}
// rewrite var() references inside a value so internal token links stay valid
function rewriteVarRefs(value) {
  if (namingStrategy === "preserve") return value;
  return String(value).replace(/var\(\s*(--[a-z0-9-_]+)/gi, (full, ref) =>
    full.replace(ref, merged[ref] ? renameToken(ref) : ref));
}

// ---- group for readable section comments ----------------------------------
const groups = {};
for (const n of names) {
  const g = n.replace(/^--/, "").split(/[-_]/)[0] || "_";
  (groups[g] = groups[g] || []).push(n);
}
const groupOrder = Object.keys(groups).sort((a, b) => a.localeCompare(b));

function emitVars(themeKey, indent = "  ") {
  let out = "";
  for (const g of groupOrder) {
    const lines = [];
    for (const n of groups[g]) {
      const v = merged[n][themeKey];
      if (v != null) lines.push(`${indent}${renameToken(n)}: ${rewriteVarRefs(v)};`);
    }
    if (lines.length) out += `\n${indent}/* ${g} */\n` + lines.join("\n") + "\n";
  }
  return out;
}

// ---- themeOutputMap: detected theme -> output selector --------------------
// Default: light → :root, dark → .dark, everything else → .theme-<name>.
const defaultOutSel = (theme) =>
  theme === "light" ? ":root" : theme === "dark" ? ".dark" : `.theme-${theme.replace(/_/g, "-")}`;
const themeOutputMap = cfg.themeOutputMap && typeof cfg.themeOutputMap === "object" ? cfg.themeOutputMap : {};
function outSelFor(theme) {
  return themeOutputMap[theme] || defaultOutSel(theme);
}

// order themes: light first, dark next, then the rest (stable, readable)
const orderedThemes = [...themeSet].sort((a, b) => {
  const rank = (t) => (t === "light" ? 0 : t === "dark" ? 1 : 2);
  return rank(a) - rank(b) || a.localeCompare(b);
});

fs.mkdirSync(path.join(outDir, "tokens"), { recursive: true });

// ---- colors.css -----------------------------------------------------------
const colorHeader = `/* =============================================================================
 * ${label} — color tokens
 * Derived deterministically from the target's token system
 * (${names.length} tokens × ${orderedThemes.length} theme${orderedThemes.length === 1 ? "" : "s"}: ${orderedThemes.join(", ") || "none"}).
 * Token VALUES only; semantics are documented in foundations/colors.md.
 * naming-strategy: ${namingStrategy}${tokenPrefix ? ` (prefix "${tokenPrefix}")` : ""}.
 * ========================================================================== */
`;
let colorCss = colorHeader;
if (orderedThemes.length === 0) {
  colorCss += `\n:root {\n  /* No CSS custom properties were extracted from the target.\n` +
    `     Run the Phase 2b computed-style pass and re-run gen-tokens.js. */\n}\n`;
} else {
  for (const theme of orderedThemes) {
    const sel = outSelFor(theme);
    const body = emitVars(theme);
    if (body.trim()) colorCss += `\n${sel} {${body}}\n`;
  }
}
fs.writeFileSync(path.join(outDir, "tokens", "colors.css"), colorCss, "utf8");

// ---- typography.css -------------------------------------------------------
// type-* classes (the conventional type-scale family). Map literal font-family
// values onto role tokens (--font-<role>) using fontRoleMap[role].source.
const typeRules = classes
  .filter(r => /^\.type-[a-z0-9-]+$/i.test(r.sel))
  .sort((a, b) => a.sel.localeCompare(b.sel))
  .filter((r, i, arr) => arr.findIndex(x => x.sel === r.sel) === i);

// build role stacks: lead with the open `alt`, document the `source`.
const roleEntries = Object.entries(fontRoleMap);
function roleStack(role, alt) {
  const sys = role === "mono"
    ? `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`
    : `ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  const lead = alt ? `"${alt}", ` : "";
  return `${lead}${sys}`;
}
// map a source family name -> role var, longest source name first (so
// "Neue Montreal Mono" wins over "Neue Montreal").
const sourceToRole = roleEntries
  .filter(([, v]) => v && v.source)
  .map(([role, v]) => ({ role, source: String(v.source) }))
  .sort((a, b) => b.source.length - a.source.length);

function mapFontFamily(value) {
  for (const { role, source } of sourceToRole) {
    const esc = source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(esc, "i").test(value)) return `var(--font-${role})`;
  }
  return value;
}

let typoHeader = `/* =============================================================================
 * ${label} — typography
 * Type scale extracted deterministically from the target (.type-* classes).
 * Font ROLES are documented in foundations/fonts.md. ACTIVE faces are the
 * free / open-licensed look-alikes; commercial source faces are NOT bundled.
 * Lead a --font-* stack with a licensed family name to switch to the exact font.
 * ========================================================================== */

:root {
`;
if (roleEntries.length) {
  for (const [role, v] of roleEntries) {
    const src = v && v.source ? ` source: ${v.source}.` : "";
    const alt = v && v.alt ? v.alt : "";
    typoHeader += `  /* ${role}${src}${alt ? ` active: ${alt} (open).` : ""} */\n`;
    typoHeader += `  --font-${role}: ${roleStack(role, alt)};\n`;
  }
} else {
  typoHeader += `  /* No fontRoleMap configured — add roles to run.config.json fontRoleMap. */\n`;
}
typoHeader += `}\n`;

let typo = typoHeader;
for (const r of typeRules) {
  const d = { ...r.decls };
  if (d["font-family"]) d["font-family"] = mapFontFamily(d["font-family"]);
  typo += `\n.${r.sel.replace(/^\./, "")} {\n`;
  for (const [k, v] of Object.entries(d)) typo += `  ${k}: ${v};\n`;
  typo += `}\n`;
}
fs.writeFileSync(path.join(outDir, "tokens", "typography.css"), typo, "utf8");

// ---- tokens.json ----------------------------------------------------------
const colorOut = {};
for (const n of names) colorOut[renameToken(n)] = Object.fromEntries(
  Object.entries(merged[n]).map(([t, v]) => [t, v == null ? null : rewriteVarRefs(v)])
);
const tokensJson = {
  meta: {
    label,
    source: cfg.targetUrl || "(target)",
    namingStrategy,
    tokenPrefix: tokenPrefix || null,
    colorTokenCount: names.length,
    themes: orderedThemes,
    computedTokensMerged: Object.keys(computedMerged).length,
    fontRoles: Object.keys(fontRoleMap),
  },
  color: colorOut,
  typography: Object.fromEntries(typeRules.map(r => {
    const d = { ...r.decls };
    if (d["font-family"]) d["font-family"] = mapFontFamily(d["font-family"]);
    return [r.sel.replace(/^\./, ""), d];
  })),
};
fs.writeFileSync(path.join(outDir, "tokens.json"), JSON.stringify(tokensJson, null, 2), "utf8");

// ---- report ---------------------------------------------------------------
console.log(`[gen-tokens] config: ${cfgPath}`);
console.log(`[gen-tokens] colors.css   : ${names.length} tokens × ${orderedThemes.length} themes (${orderedThemes.join(", ") || "none"}), groups: ${groupOrder.length}`);
orderedThemes.forEach(t => console.log(`   ${t} → ${outSelFor(t)}`));
console.log(`[gen-tokens] typography.css: ${typeRules.length} type-* classes, roles: ${roleEntries.map(([r]) => r).join(", ") || "none"}`);
console.log(`[gen-tokens] tokens.json   : written (naming: ${namingStrategy})`);
if (typeRules.length) console.log(`[gen-tokens] type classes : ${typeRules.map(r => r.sel).join(", ")}`);
console.log(`[gen-tokens] output → ${path.join(outDir, "tokens")}/{colors,typography}.css, ${path.join(outDir, "tokens.json")}`);

// ---- the token layer IS the deliverable; it may not be empty -----------------------------
// Emitting a documented "stub" colors.css and exiting 0 is how 533 resolved tokens got
// silently discarded on the first run (the computed-tokens.json shape mismatch): the build
// carried on, agents authored recipes against a token layer that did not exist, and every gate
// downstream had nothing to verify against.
console.log("\n[gen-tokens] expectations:");
expect(cfg, "tokens.count", names.length,
  "The generated token layer is EMPTY. This is the deliverable — everything downstream " +
  "references it. Do not proceed with a stub: check that Phase 2 parsed CSS at all, and that " +
  "computed-tokens.json is the pivoted { \"--token\": { theme: value } } map gen-tokens expects " +
  "(the Phase 2b recipe describes an ARRAY, which this script silently ignores).");
expect(cfg, "tokens.themes", orderedThemes.length,
  "No themes were emitted. Even a single-theme target must yield :root. Check cfg.themeOutputMap.");
if (computedWins) {
  expect(cfg, "tokens.computedMerged", Object.keys(computedMerged).length,
    `classification.route=${(classification && classification.route) || "?"} means the computed-style ` +
    "pass is the PRIMARY token source — and it contributed ZERO tokens. The raw-CSS values on a " +
    "utility-compiled target are sparse by definition, so the token layer is now built on the " +
    "weaker source. Re-run Phase 2b and confirm computed-tokens.json is the pivoted map, not an array.");
}
done(cfg, "gen-tokens");
