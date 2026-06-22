#!/usr/bin/env node
/* =============================================================================
 * scope-components.js — scope component recipe selectors under a root class.
 *
 * Generalized from apps/vice/design-system/_build/scope-components.js (hardcoded
 * to `.vds` and a fixed components dir). Config-driven: the scope class comes
 * from cfg.scopeClass and the directory from cfg.outDir/components.
 *
 * PURPOSE: prefix ONLY top-level rule selectors (and direct children of
 * @media/@supports/@container) with `.<scopeClass> ` so bare component class
 * names (.btn, .badge, .table, …) only apply inside <... class="<scopeClass>">,
 * avoiding collisions with the consumer's utilities/app classes.
 *
 * Leaves alone (by design): :root token blocks, html/*, @keyframes internals,
 * at-rule preludes, and nested (&) rules — those are already covered by their
 * (now-scoped) parent. Uses the proven, string/comment-safe, brace-depth state
 * machine and refuses to write a file whose brace balance changed.
 *
 * Idempotent: a selector already starting with `.<scopeClass> ` is not double-
 * prefixed (re-running the script is safe).
 *
 * INPUTS (config keys + files):
 *   - process.argv[2] || ./run.config.json
 *   - cfg.scopeClass               — root class, e.g. "ds" → prefix ".ds " (req.
 *                                    unless empty/"none", in which case it's a no-op)
 *   - cfg.outDir                   — design-system output dir (req.)
 *   - <outDir>/components/*.css    — recipe files to scope (rewritten in place)
 *
 * OUTPUT: rewrites <outDir>/components/*.css in place; per-file report.
 * ========================================================================== */
"use strict";
const fs = require("fs");
const path = require("path");

const cfgPath = path.resolve(process.argv[2] || "run.config.json");
if (!fs.existsSync(cfgPath)) {
  console.error(`[scope-components] config not found: ${cfgPath}\n` +
    `Usage: node scope-components.js [path/to/run.config.json]`);
  process.exit(1);
}
const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
const cfgDir = path.dirname(cfgPath);
const rel = (p) => (p ? (path.isAbsolute(p) ? p : path.resolve(cfgDir, p)) : null);

const outDir = rel(cfg.outDir);
if (!outDir) { console.error("[scope-components] cfg.outDir is required"); process.exit(1); }

const rawScope = (cfg.scopeClass == null ? "" : String(cfg.scopeClass)).trim().replace(/^\./, "");
if (!rawScope || rawScope.toLowerCase() === "none") {
  console.log("[scope-components] cfg.scopeClass is empty/none — skipping (no scoping applied).");
  process.exit(0);
}
const PREFIX = `.${rawScope} `;

const DIR = path.join(outDir, "components");
if (!fs.existsSync(DIR)) {
  console.log(`[scope-components] no components dir at ${DIR} — nothing to scope.`);
  process.exit(0);
}

// ---------- proven helpers (unchanged logic, parameterized PREFIX) ----------
function splitTopCommas(s) {
  const parts = []; let depth = 0, cur = "";
  for (let k = 0; k < s.length; k++) {
    const ch = s[k];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (ch === "," && depth === 0) { parts.push(cur); cur = ""; }
    else cur += ch;
  }
  parts.push(cur);
  return parts;
}

function prefixSelectorList(prelude) {
  // peel leading trivia (whitespace + comments) so we don't split on commas
  // that live inside a leading /* comment */
  let k = 0;
  while (k < prelude.length) {
    if (/\s/.test(prelude[k])) { k++; continue; }
    if (prelude[k] === "/" && prelude[k + 1] === "*") {
      const e = prelude.indexOf("*/", k + 2); k = e < 0 ? prelude.length : e + 2; continue;
    }
    break;
  }
  const trivia = prelude.slice(0, k);
  const sels = prelude.slice(k);
  if (sels.trim() === "") return prelude;
  const transformed = splitTopCommas(sels).map((sel) => {
    const lead = sel.match(/^\s*/)[0];
    const trail = sel.match(/\s*$/)[0];
    const core = sel.slice(lead.length, sel.length - trail.length);
    if (core === "" || /^:root\b/.test(core) || core === "html" || core === "*") return sel;
    if (core === `.${rawScope}` || core.startsWith(PREFIX)) return sel; // already scoped — idempotent
    return lead + PREFIX + core + trail;
  }).join(",");
  return trivia + transformed;
}

function scopeCss(css) {
  let out = "", buf = "", i = 0; const n = css.length;
  const stack = [{ type: "root" }];
  const ctx = () => stack[stack.length - 1].type;
  while (i < n) {
    const c = css[i];
    if (c === "/" && css[i + 1] === "*") {              // comment — copy verbatim
      const end = css.indexOf("*/", i + 2);
      const seg = end < 0 ? css.slice(i) : css.slice(i, end + 2);
      buf += seg; i += seg.length; continue;
    }
    if (c === '"' || c === "'") {                        // string — copy verbatim
      let j = i + 1;
      while (j < n) { if (css[j] === "\\") { j += 2; continue; } if (css[j] === c) { j++; break; } j++; }
      buf += css.slice(i, j); i = j; continue;
    }
    if (c === "{") {
      const prelude = buf; buf = "";
      const trimmed = prelude.trim();
      if (trimmed.startsWith("@")) {
        const m = trimmed.match(/^@([a-z-]+)/i);
        const name = m ? m[1].toLowerCase() : "";
        if (name === "media" || name === "supports" || name === "container") stack.push({ type: "media" });
        else if (/keyframes$/.test(name)) stack.push({ type: "keyframes" });
        else stack.push({ type: "at" });
        out += prelude + "{";
      } else {
        const parent = ctx();
        out += (parent === "root" || parent === "media" ? prefixSelectorList(prelude) : prelude) + "{";
        stack.push({ type: "rule" });
      }
      i++; continue;
    }
    if (c === "}") { out += buf; buf = ""; if (stack.length > 1) stack.pop(); out += "}"; i++; continue; }
    if (c === ";") { out += buf + ";"; buf = ""; i++; continue; }
    buf += c; i++;
  }
  return out + buf;
}

// ---------- run ----------
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const prefixRe = new RegExp(escRe(PREFIX), "g");

// Count braces on a comment/string-masked copy so a `}` living inside a comment
// or string literal isn't miscounted. Scoping only inserts selector text (never
// braces), so the masked brace balance MUST be identical before vs after AND
// internally balanced; either condition failing means the transform broke.
function braceCount(css) {
  let depth = 0, max = 0, total = 0, i = 0; const n = css.length;
  while (i < n) {
    const c = css[i];
    if (c === "/" && css[i + 1] === "*") { const e = css.indexOf("*/", i + 2); i = e < 0 ? n : e + 2; continue; }
    if (c === '"' || c === "'") { let j = i + 1; while (j < n) { if (css[j] === "\\") { j += 2; continue; } if (css[j] === c) { j++; break; } j++; } i = j; continue; }
    if (c === "{") { depth++; total++; if (depth > max) max = depth; }
    else if (c === "}") { depth--; total++; }
    i++;
  }
  return { depth, total };
}

let changed = 0, skipped = 0;
const cssFiles = fs.readdirSync(DIR).filter((x) => x.endsWith(".css"));
if (!cssFiles.length) {
  console.log(`[scope-components] no .css files in ${DIR} — nothing to scope.`);
  process.exit(0);
}
for (const f of cssFiles) {
  const p = path.join(DIR, f);
  const src = fs.readFileSync(p, "utf8");
  const out = scopeCss(src);
  const before = braceCount(src), after = braceCount(out);
  if (after.depth !== 0 || after.total !== before.total) {
    console.error(`  !! BRACE IMBALANCE after transform: ${f} (depth ${after.depth}, ${before.total}→${after.total} braces) — NOT writing`);
    skipped++;
    continue;
  }
  if (out === src) { console.log(`  ${f}: already scoped / nothing to do`); continue; }
  fs.writeFileSync(p, out, "utf8");
  const added = (out.match(prefixRe) || []).length - (src.match(prefixRe) || []).length;
  console.log(`  ${f}: +${added} ${PREFIX.trim()}-scoped selectors`);
  changed++;
}
console.log(`[scope-components] Done. ${changed} file(s) scoped under "${PREFIX.trim()}"${skipped ? `, ${skipped} skipped (brace imbalance)` : ""}.`);
if (skipped) process.exit(1);
