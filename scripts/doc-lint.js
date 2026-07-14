#!/usr/bin/env node
/* =============================================================================
 * doc-lint.js — deterministic documentation linter (a BUILD/GUIDELINES gate).
 *
 * NEW for the skill. Enforces the determinism split on the authored docs: prose
 * is written by agents, but every *value* it cites must trace back to mined
 * ground truth. Catches the exact failure classes that bit the Render run — the
 * h-12 fabricated count, hand-typed hex (#0088e5/#af1d27), and 8 dead cross-links.
 *
 * CHECKS (each emits a punch-list item; any failure → non-zero exit):
 *   1. CITED TOKEN EXISTS — every `--token` referenced in a .md is a real token:
 *      defined in tokens.json (color/typography) OR in <outDir>/tokens/*.css
 *      (bridge/spacing/radius/z/motion) OR on the config allowlist.
 *   2. CITED COUNT MATCHES FACTS — every numeric count cited via a provenance tag
 *      `OBSERVED(n=N, …)` (and bare `(n=N)`) must appear as a value in facts.json.
 *   3. RELATIVE LINK RESOLVES — every `](relative/path)` (and []() image) target
 *      exists on disk (anchors/query stripped; http(s)/mailto/# skipped).
 *   4. NO STRAY RAW HEX — any #rgb/#rrggbb/#rrggbbaa in a .md must be a value
 *      present in tokens.json (otherwise an agent transcribed a color by hand).
 *   5. PROVENANCE TAG REQUIRED — in guideline docs, every normative rule line
 *      (must/should/never/always/use/avoid/prefer/reserve/don't…) must carry a
 *      provenance tag: OBSERVED(…) | DERIVED(…) | PRESCRIPTIVE(…).
 *
 * INPUTS (config keys + files):
 *   - process.argv[2] || ./run.config.json
 *   - cfg.outDir                  — design-system output dir (docs live here) (req.)
 *   - cfg.factsPath               — facts.json path (default: <outDir>/facts.json,
 *                                   then <captureDir>/facts.json, then ./facts.json)
 *   - cfg.captureDir              — fallback location for facts.json
 *   - cfg.docLintAllowVars        — extra --token names allowed in docs (e.g.
 *                                   placeholders "--token-name","--name", consumer
 *                                   bridge tokens not in this package). Array.
 *   - cfg.guidelineDocs           — array of relative globs/paths that MUST carry
 *                                   provenance tags (default: usage docs +
 *                                   usage-guidelines.md). Empty array = no prov check.
 *   - cfg.normativeKeywords       — words that mark a "rule" line (override default)
 *   - <outDir>/tokens.json        — token + hex vocabulary
 *   - <outDir>/tokens/*.css       — additional defined tokens
 *   - facts.json                  — numeric ground truth
 *
 * OUTPUT: a punch list to stderr; exit 0 only if clean.
 * ========================================================================== */
"use strict";
const fs = require("fs");
const path = require("path");

let cssParse = null;
try { cssParse = require("./lib/css-parse.js"); } catch { /* optional */ }

const cfgPath = path.resolve(process.argv[2] || "run.config.json");
if (!fs.existsSync(cfgPath)) {
  console.error(`[doc-lint] config not found: ${cfgPath}\n` +
    `Usage: node doc-lint.js [path/to/run.config.json]`);
  process.exit(1);
}
const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
const cfgDir = path.dirname(cfgPath);
const rel = (p) => (p ? (path.isAbsolute(p) ? p : path.resolve(cfgDir, p)) : null);

const DS = rel(cfg.outDir);
if (!DS || !fs.existsSync(DS)) {
  console.error(`[doc-lint] cfg.outDir missing or not found: ${DS}`);
  process.exit(1);
}

const problems = []; // { file, line, kind, msg }
const note = (file, line, kind, msg) =>
  problems.push({ file: path.relative(DS, file), line, kind, msg });

// ---------- collect markdown files ----------
function walk(dir, acc = [], filter) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "_build" || e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc, filter);
    else if (filter(e.name)) acc.push(p);
  }
  return acc;
}
const mdFiles = walk(DS, [], (n) => n.endsWith(".md"));
if (!mdFiles.length) {
  console.log(`[doc-lint] no .md files under ${DS} — nothing to lint.`);
  process.exit(0);
}

// ---------- token vocabulary ----------
const tokenVocab = new Set();
const hexVocab = new Set();   // every value in tokens.json that looks like a hex
const tjPath = path.join(DS, "tokens.json");
if (fs.existsSync(tjPath)) {
  try {
    const tj = JSON.parse(fs.readFileSync(tjPath, "utf8"));
    for (const name of Object.keys(tj.color || {})) {
      tokenVocab.add(name);
      const themed = tj.color[name];
      if (themed && typeof themed === "object") {
        for (const v of Object.values(themed)) collectHexes(String(v));
      } else if (typeof themed === "string") collectHexes(themed);
    }
    // typography classes are referenced as `.type-foo` — register both forms
    for (const cls of Object.keys(tj.typography || {})) {
      tokenVocab.add("." + cls);
      tokenVocab.add(cls);
    }
  } catch (e) { console.warn(`[doc-lint] could not parse tokens.json: ${e.message}`); }
} else {
  console.warn(`[doc-lint] no tokens.json at ${tjPath} — token/hex checks will be lenient.`);
}
function collectHexes(s) {
  for (const m of s.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) hexVocab.add(normHex(m[0]));
}
function normHex(h) { return h.toLowerCase(); }

// additional defined tokens from the emitted token CSS (bridge/spacing/radius/z/…)
const tokensDir = path.join(DS, "tokens");
if (fs.existsSync(tokensDir)) {
  for (const f of fs.readdirSync(tokensDir).filter((x) => x.endsWith(".css"))) {
    const css = fs.readFileSync(path.join(tokensDir, f), "utf8");
    if (cssParse) {
      // walk declarations and register every custom-property definition + hex value
      cssParse.walkRules(css, ({ decls }) => {
        for (const [k, v] of Object.entries(decls)) {
          if (k.startsWith("--")) tokenVocab.add(k);
          collectHexes(String(v));
        }
      });
    } else {
      for (const m of css.matchAll(/(?:^|[\s;{])(--[\w-]+)\s*:\s*([^;{}]+)/g)) {
        tokenVocab.add(m[1]); collectHexes(m[2]);
      }
    }
  }
}
// also scan component CSS for defined tokens (recipes may define local --vars)
const compDir = path.join(DS, "components");
if (fs.existsSync(compDir)) {
  for (const f of fs.readdirSync(compDir).filter((x) => x.endsWith(".css"))) {
    const css = fs.readFileSync(path.join(compDir, f), "utf8");
    for (const m of css.matchAll(/(?:^|[\s;{])(--[\w-]+)\s*:/g)) tokenVocab.add(m[1]);
  }
}
// config allowlist (placeholders, consumer bridge tokens, host-provided)
for (const v of (Array.isArray(cfg.docLintAllowVars) ? cfg.docLintAllowVars : [])) tokenVocab.add(v);

// cfg.docLintAllowHex — hexes the docs may quote as LITERALS.
//
// The hex check exists to stop agents hand-writing values. But a "source → token" mapping
// table legitimately quotes the TARGET's raw value ("the source skeleton fills with #f3f4f6;
// re-authored on --color-kumo-fill"), as does a deliberate don't-do-this example. Those are
// transcriptions, not fabrications — and there was no way to say so, because hexVocab is
// seeded from tokens.json alone. Allowlist them explicitly; verify each against the captured
// CSS first, or you are just muting the guard.
for (const h of (Array.isArray(cfg.docLintAllowHex) ? cfg.docLintAllowHex : [])) hexVocab.add(normHex(h));

// ---------- facts.json → numeric value set ----------
const factsCandidates = [
  rel(cfg.factsPath),
  path.join(DS, "facts.json"),
  cfg.captureDir ? path.join(rel(cfg.captureDir), "facts.json") : null,
  path.resolve(cfgDir, "facts.json"),
].filter(Boolean);
let factsPath = factsCandidates.find((p) => fs.existsSync(p));
const factNumbers = new Set();
let factsLoaded = false;
if (factsPath) {
  try {
    const facts = JSON.parse(fs.readFileSync(factsPath, "utf8"));
    flattenNumbers(facts, factNumbers);
    factsLoaded = true;
  } catch (e) { console.warn(`[doc-lint] could not parse facts.json (${factsPath}): ${e.message}`); }
} else {
  console.warn(`[doc-lint] facts.json not found (looked in: ${factsCandidates.map((p) => path.relative(cfgDir, p)).join(", ")}) — cited-count check disabled.`);
}
function flattenNumbers(v, set) {
  if (v == null) return;
  if (typeof v === "number") { set.add(v); return; }
  if (typeof v === "string") {
    // pull integers out of string values like "h-8 | type-interface-00" or "n=87"
    for (const m of v.matchAll(/\d+/g)) set.add(Number(m[0]));
    return;
  }
  if (Array.isArray(v)) { v.forEach((x) => flattenNumbers(x, set)); return; }
  if (typeof v === "object") {
    for (const [k, val] of Object.entries(v)) {
      // object KEYS frequently encode counts/dimensions ("h-8", "type-body-01")
      for (const m of String(k).matchAll(/\d+/g)) set.add(Number(m[0]));
      flattenNumbers(val, set);
    }
  }
}

// ---------- guideline-doc set (for the provenance requirement) ----------
const PROV_RE = /\b(OBSERVED|DERIVED|PRESCRIPTIVE)\s*\(/;
const defaultGuidelineMatchers = [
  /(^|\/)usage[-/]/i,           // foundations/usage/* and usage-* files
  /usage-guidelines\.md$/i,
  /-usage\.md$/i,
  /when-to-use\.md$/i,
  /interaction-states\.md$/i,
  /page-patterns\.md$/i,
];
const cfgGuideline = Array.isArray(cfg.guidelineDocs) ? cfg.guidelineDocs : null;
function isGuidelineDoc(absFile) {
  const r = path.relative(DS, absFile).replace(/\\/g, "/");
  if (cfgGuideline) {
    if (cfgGuideline.length === 0) return false; // explicit opt-out
    return cfgGuideline.some((g) => globish(g).test(r));
  }
  return defaultGuidelineMatchers.some((re) => re.test(r));
}
function globish(g) {
  // tiny glob → regex: ** → .* (any depth), * → [^/]* (one path segment).
  // Uses a visible string sentinel (no control bytes) and split/join so the
  // ** and * passes don't interfere.
  const SENT = "__GLOBSTAR__";
  const esc = g
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .split("**").join(SENT)
    .replace(/\*/g, "[^/]*")
    .split(SENT).join(".*");
  return new RegExp("^" + esc + "$", "i");
}
const normativeWords = Array.isArray(cfg.normativeKeywords) && cfg.normativeKeywords.length
  ? cfg.normativeKeywords
  : ["must", "should", "never", "always", "use ", "avoid", "prefer", "reserve", "don't", "do not", "only use", "default to"];
const normativeRe = new RegExp("\\b(" + normativeWords.map((w) => w.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")\\b", "i");

// State-suffix words that never START a real token family. When the first
// segment after `--` is one of these, the match is a state fragment shown in
// prose (e.g. "the `--hover` / `--active` / `--hover-active` states"), not a
// concrete token citation.
const STATE_FIRST = new Set([
  "hover", "active", "focus", "disabled", "invalid", "selected", "outlined",
  "inverted", "base", "on", "hoverable", "muted", "bare", "default", "pending",
  "completed", "checked", "open", "closed", "loading", "error", "valid",
]);

// ---------- lint each markdown file ----------
// Fenced code blocks (```/~~~) are skipped for the TOKEN and PROVENANCE checks:
// code samples legitimately show CONSUMER-side bridge tokens (`--color-*`),
// next/font configs (`--font-hanken`), and hypothetical examples that aren't
// this package's tokens. The HEX check runs EVERYWHERE — a hand-typed hex is an
// IP/determinism violation whether it's in prose or a code example (it must be a
// real tokens.json value either way).
for (const file of mdFiles) {
  const raw = fs.readFileSync(file, "utf8");
  const lines = raw.split(/\r?\n/);
  let inFence = false;
  const guideline = isGuidelineDoc(file);

  lines.forEach((line, idx) => {
    const ln = idx + 1;
    const fence = /^\s*(```|~~~)/.test(line);
    if (fence) { inFence = !inFence; return; }

    // ---- 1. cited tokens (PROSE only) ----
    // Only flag CONCRETE token citations that don't exist. Docs legitimately
    // write family globs (`--badge-*`), template placeholders (`--badge-{i}-text`),
    // family stubs (`--badge-`), and state-suffix fragments (`--hover`,
    // `--hover-active`) — none of those are concrete citations.
    if (!inFence) {
      for (const m of line.matchAll(/(?<![\w-])(--[a-z][\w-]*)([*{}-]?)/gi)) {
        const name = m[1];
        const trailer = m[2];
        if (tokenVocab.has(name)) continue;
        const isGlob = trailer === "*";                  // --badge-*
        const isTemplate = trailer === "{" || trailer === "}" || /[{}<]/.test(name) || trailer === "<"; // --badge-{i}- / --status-<intent>-
        const isStub = trailer === "-" || name.endsWith("-"); // --badge- / --status-
        // single-segment (`--hover`) OR a name whose first segment is a state
        // word (`--hover-active`, `--invalid--hover`) is a suffix fragment.
        const firstSeg = name.slice(2).split("-")[0];
        const isFragment = !name.slice(2).includes("-") || STATE_FIRST.has(firstSeg);
        if (isGlob || isTemplate || isStub || isFragment) continue;
        note(file, ln, "TOKEN", `cited token ${name} is not defined in tokens.json / tokens CSS / allowlist`);
      }
    }

    // ---- 4. raw hex (PROSE + CODE) ---- (ok only if it's a real token value)
    for (const m of line.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
      const hex = normHex(m[0]);
      // only 3/4/6/8-digit are colors; 5/7 are not valid hex colors → still flag as suspicious
      if (!hexVocab.has(hex)) {
        // tolerate hexes inside a markdown link/anchor (#section) — those aren't colors:
        // anchors look like (#some-heading) or [x](#y); a color hex is 3-8 hex digits only.
        note(file, ln, "HEX", `raw hex ${m[0]} not present in tokens.json (transcribe via token name, not a literal)`);
      }
    }

    // ---- 2. cited counts via provenance / (n=N) ----
    if (factsLoaded) {
      for (const m of line.matchAll(/\bn\s*=\s*(\d+)/gi)) {
        const num = Number(m[1]);
        if (!factNumbers.has(num)) {
          note(file, ln, "COUNT", `cited count n=${num} not found anywhere in facts.json`);
        }
      }
    }

    // ---- 3. relative links ----
    for (const m of line.matchAll(/\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g)) {
      let target = m[1];
      if (/^(https?:|mailto:|tel:|data:|#)/i.test(target)) continue;
      // strip anchor + query
      target = target.replace(/[#?].*$/, "");
      if (!target) continue;
      const resolved = path.resolve(path.dirname(file), target);
      if (!fs.existsSync(resolved)) {
        note(file, ln, "LINK", `relative link target does not exist: ${m[1]}`);
      }
    }

    // ---- 5. provenance tag on normative rules (guideline docs only) ----
    if (guideline && !inFence) {
      const isList = /^\s*([-*+]\s|\d+\.\s)/.test(line);
      const isTableRow = /^\s*\|/.test(line);
      // a table SEPARATOR row (|---|:--:|) carries no rule
      const isSeparator = /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/.test(line) && line.includes("-");
      // a table HEADER row is the line immediately followed by a separator row
      const next = lines[idx + 1] || "";
      const isHeaderRow = isTableRow &&
        /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/.test(next) && next.includes("-");
      // a pure cross-reference / see-also list item: the line's substance is a
      // link, with the normative word only in the link label or lead-in.
      const linkOnly = isList && /\]\([^)]+\)\s*\.?\s*$/.test(line) &&
        line.replace(/\[[^\]]*\]\([^)]+\)/g, "").replace(/^\s*[-*+]\s*/, "").replace(/[\s:.→/&,]/g, "").length < 12;

      const isRuleRow = (isList || isTableRow) && !isSeparator && !isHeaderRow && !linkOnly;
      const looksNormative = normativeRe.test(line);
      if (isRuleRow && looksNormative && !PROV_RE.test(line)) {
        note(file, ln, "PROVENANCE",
          `normative rule lacks a provenance tag (OBSERVED/DERIVED/PRESCRIPTIVE): "${line.trim().slice(0, 80)}"`);
      }
    }
  });
}

// ---------- report ----------
const byKind = {};
for (const p of problems) (byKind[p.kind] = byKind[p.kind] || []).push(p);
const order = ["TOKEN", "HEX", "COUNT", "LINK", "PROVENANCE"];
const kindLabel = {
  TOKEN: "Cited tokens not defined",
  HEX: "Raw hex not in tokens.json",
  COUNT: "Cited counts not in facts.json",
  LINK: "Broken relative links",
  PROVENANCE: "Rules missing a provenance tag",
};

console.log(`[doc-lint] outDir: ${DS}`);
console.log(`markdown files: ${mdFiles.length} | token vocab: ${tokenVocab.size} | hex vocab: ${hexVocab.size} | fact numbers: ${factNumbers.size}${factsLoaded ? "" : " (facts.json not loaded)"}`);

if (!problems.length) {
  console.log(`\n[doc-lint] PASS ✅ — all cited tokens/counts/hex/links/provenance check out.`);
  process.exit(0);
}

console.error(`\n=== doc-lint PUNCH LIST (${problems.length}) ===`);
for (const k of order) {
  const items = byKind[k];
  if (!items || !items.length) continue;
  console.error(`\n[${k}] ${kindLabel[k]} — ${items.length}`);
  for (const p of items.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)) {
    console.error(`  ${p.file}:${p.line}  ${p.msg}`);
  }
}
console.error(`\n[doc-lint] FAIL — ${problems.length} issue(s) across ${new Set(problems.map((p) => p.file)).size} file(s).`);
process.exit(1);
