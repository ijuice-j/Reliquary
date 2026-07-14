// facts.js — Merge all mined data into ONE deterministic facts.json.
//
// PURPOSE
//   facts.json is the SINGLE source of truth any authoring/verify prompt is
//   allowed to see. It deterministically merges:
//     - usage-data.json        (extract-usage.js)
//     - _tokens-merged.json    (extract-tokens.js)  + _token-groups.json, _fonts.json
//     - motion-data.json       (extract-motion.js)
//     - breakpoints-data.json  (extract-breakpoints.js)
//     - icons-data.json        (extract-icons.js)
//     - charts-data.json       (extract-charts.js)
//   into a compact, claim-checkable object. Every fact carries provenance
//   (which file it came from). Counts are NUMBERS, names are STRINGS — exactly
//   what doc-lint / the adversarial verifier re-derive every claim against.
//   This script COMPUTES nothing new from raw HTML/CSS; it only merges + shapes
//   already-mined data, so it stays deterministic and side-effect-free.
//
// INPUTS
//   config (argv[2] || ./run.config.json):
//     captureDir (required) — dir holding all the *-data.json + _tokens-*.json
//     label, targetUrl, framework, usageMode — copied into facts.meta
//   files (all OPTIONAL — missing inputs are recorded in meta.missingInputs):
//     <captureDir>/{usage-data,motion-data,breakpoints-data,icons-data,charts-data}.json
//     <captureDir>/{_tokens-merged,_token-groups,_fonts}.json
//
// OUTPUT
//   <captureDir>/facts.json
const fs = require("fs");
const path = require("path");
const { expect, done } = require("./lib/expect");

// ---------- config ----------
const cfgPath = path.resolve(process.argv[2] || "run.config.json");
if (!fs.existsSync(cfgPath)) { console.error(`[facts] config not found: ${cfgPath}`); process.exit(1); }
const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
const cfgDir = path.dirname(cfgPath);
const resolveRel = (p) => path.isAbsolute(p) ? p : path.resolve(cfgDir, p);
if (!cfg.captureDir) { console.error("[facts] cfg.captureDir is required."); process.exit(1); }
const CAP = resolveRel(cfg.captureDir);
if (!fs.existsSync(CAP)) { console.error(`[facts] captureDir missing: ${CAP}`); process.exit(1); }
const OUT = path.join(CAP, "facts.json");

// ---------- safe loaders ----------
const missingInputs = [];
function load(name) {
  const p = path.join(CAP, name);
  if (!fs.existsSync(p)) { missingInputs.push(name); return null; }
  try { return JSON.parse(fs.readFileSync(p, "utf8")); }
  catch (e) { missingInputs.push(`${name} (parse error: ${e.message})`); return null; }
}

const usage = load("usage-data.json");
const tokensMerged = load("_tokens-merged.json");
const tokenGroups = load("_token-groups.json");
const fonts = load("_fonts.json");
const motion = load("motion-data.json");
const breakpoints = load("breakpoints-data.json");
const icons = load("icons-data.json");
const charts = load("charts-data.json");

// ---------- helpers ----------
const topKeys = (o, n) => o ? Object.keys(o).slice(0, n) : [];
const numOr0 = (v) => (typeof v === "number" ? v : 0);

// ---------- TOKENS facts ----------
let tokenFacts = null;
if (tokensMerged) {
  const names = Object.keys(tokensMerged).sort();
  // which themes appear across the merged table
  const themeSet = new Set();
  for (const v of Object.values(tokensMerged)) if (v && typeof v === "object") Object.keys(v).forEach(t => themeSet.add(t));
  tokenFacts = {
    source: "_tokens-merged.json",
    count: names.length,
    themes: [...themeSet].sort(),
    groups: tokenGroups || {},          // { groupName: count }
    // a stable, bounded sample of token names per group so authors reference real names
    names,                              // FULL list — verifier checks cited names exist here
  };
}

// ---------- FONT facts ----------
let fontFacts = null;
if (fonts) {
  fontFacts = {
    source: "_fonts.json",
    faceCount: Array.isArray(fonts) ? fonts.length : 0,
    families: Array.isArray(fonts)
      ? [...new Set(fonts.map(f => (f["font-family"] || "").replace(/^['"]|['"]$/g, "")).filter(Boolean))]
      : [],
    faces: Array.isArray(fonts) ? fonts.map(f => ({
      family: (f["font-family"] || "").replace(/^['"]|['"]$/g, ""),
      weight: f["font-weight"] || null,
      style: f["font-style"] || null,
      srcHost: (() => { const m = (f.src || "").match(/url\(\s*['"]?([^'")]+)/i); if (!m) return null; try { return new URL(m[1], "https://x/").host || null; } catch { return null; } })(),
    })) : [],
  };
}

// ---------- USAGE facts ----------
let usageFacts = null;
if (usage) {
  usageFacts = {
    source: "usage-data.json",
    pages: usage.pages || [],
    pageCount: (usage.pages || []).length,
    // REAL control heights only (icon boxes excluded by extract-usage)
    controlHeights: (usage.controlHeights && (usage.controlHeights.all || usage.controlHeights.byTag)) || {},
    controlHeightsByTag: (usage.controlHeights && usage.controlHeights.byTag) || {},
    buttonHeightTypePairs: usage.btnHeightType || {},
    rawControlHeightClasses: usage.rawHeights || {},   // includes the icon-box trap (reference)
    squareBoxes: usage.squareBoxes || {},              // w-N h-N icon/avatar boxes
    typeClassTotals: usage.typeTotal || {},
    typeClassByTag: usage.typeByTag || {},
    variantClasses: usage.variantClasses || {},
    statusIntent: usage.statusIntent || {},
    radius: usage.radius || {},
    spacing: usage.spacingTop || {},
    iconWidths: usage.iconWidths || {},
    elementTotalsRaw: usage.elementTotals || {},
    elementTotalsDeduped: usage.dedupedTotals || {},   // SPA shell subtracted
    shell: usage.shell ? {
      thresholdPages: usage.shell.thresholdPages,
      elementCount: usage.shell.elementCount,
      rawOccurrences: usage.shell.rawOccurrences,
      dedupedOccurrences: usage.shell.dedupedOccurrences,
    } : null,
    notObserved: usage.notObserved || [],              // n=0 components — DO NOT fabricate recipes
    perPage: usage.perPage || {},
  };
}

// ---------- MOTION facts ----------
let motionFacts = null;
if (motion) {
  motionFacts = {
    source: "motion-data.json",
    durations: motion.durations || {},
    easings: motion.easings || {},
    transitionProps: motion.transitionProps || {},
    motionVars: motion.motionVars || {},
    keyframeNames: (motion.keyframes || []).map(k => k.name),
    keyframeCount: numOr0(motion.keyframeCount),
    prefersReducedMotionRules: numOr0(motion.prefersReducedMotionRules),
  };
}

// ---------- BREAKPOINT facts ----------
let breakpointFacts = null;
if (breakpoints) {
  breakpointFacts = {
    source: "breakpoints-data.json",
    minWidthScalePx: breakpoints.minWidthScalePx || [],
    breakpoints: breakpoints.breakpoints || [],
    containerBreakpoints: breakpoints.containerBreakpoints || [],
    containerNames: breakpoints.containerNames || [],
  };
}

// ---------- ICON facts ----------
let iconFacts = null;
if (icons) {
  iconFacts = {
    source: "icons-data.json",
    totalSvgUses: numOr0(icons.totalSvgUses),
    uniqueIcons: numOr0(icons.uniqueIcons),
    sizesByUse: icons.sizes || {},
    standardSizesPx: icons.standardSizesPx || [],
    dominantStyle: icons.dominantStyle || null,
    styleSplit: icons.styleSplit || {},
    likelyLogosOrIllustrations: numOr0((icons.likelyLogosOrIllustrations || []).length),
  };
}

// ---------- CHART facts ----------
let chartFacts = null;
if (charts) {
  chartFacts = {
    source: "charts-data.json",
    chartTokenCount: numOr0(charts.chartTokenCount),
    palette: charts.palette || [],
    byTheme: charts.byTheme || {},
    markupSignals: charts.markupSignals || {},
  };
}

// ---------- assemble ----------
const facts = {
  meta: {
    label: cfg.label || null,
    targetUrl: cfg.targetUrl || null,
    framework: cfg.framework || null,
    usageMode: cfg.usageMode || "internal",
    generatedAt: new Date().toISOString(),
    captureDir: CAP,
    missingInputs,
    contract: "facts.json is the ONLY facts source authoring/verify prompts may see. Counts are numbers; token names are strings. Re-derive every claim from here.",
  },
  tokens: tokenFacts,
  fonts: fontFacts,
  usage: usageFacts,
  motion: motionFacts,
  breakpoints: breakpointFacts,
  icons: iconFacts,
  charts: chartFacts,
};

fs.writeFileSync(OUT, JSON.stringify(facts, null, 2));

// ---------- report ----------
const present = Object.entries({ tokens: tokenFacts, fonts: fontFacts, usage: usageFacts, motion: motionFacts, breakpoints: breakpointFacts, icons: iconFacts, charts: chartFacts })
  .filter(([, v]) => v).map(([k]) => k);
console.log("[facts] merged sections present:", present.join(", ") || "(none)");
if (missingInputs.length) console.warn("[facts] missing/empty inputs:", missingInputs.join(", "));
if (tokenFacts) console.log("  tokens:", tokenFacts.count, "across themes", JSON.stringify(tokenFacts.themes));
if (usageFacts) console.log("  usage: pages", usageFacts.pageCount, "| control heights", JSON.stringify(usageFacts.controlHeights), "| notObserved", JSON.stringify(usageFacts.notObserved));
if (motionFacts) console.log("  motion: durations", topKeys(motionFacts.durations, 6), "| keyframes", motionFacts.keyframeCount);
if (breakpointFacts) console.log("  breakpoints (px):", JSON.stringify(breakpointFacts.minWidthScalePx));
if (iconFacts) console.log("  icons: unique", iconFacts.uniqueIcons, "of", iconFacts.totalSvgUses, "uses | sizes", JSON.stringify(iconFacts.standardSizesPx));
if (chartFacts) console.log("  charts: tokens", chartFacts.chartTokenCount, "| palette", chartFacts.palette.length);
console.log("  wrote", OUT);

// ---- facts.json is the ONLY ground truth any agent is allowed to see ---------------------
// Authoring agents write prose from it; the verifier re-derives every claim against it, with no
// sight of the author's notes. That entire design rests on the bundle actually containing
// something. An EMPTY facts.json does not stop the pipeline — it DISARMS it: no claim can be
// contradicted, so the verifier catches nobody, and OBSERVED becomes decoration.
//
// Individual sections may legitimately be empty (charts, on a target with no charts — waive
// that one). The bundle as a whole may not be.
console.log("\n[facts] expectations:");
expect(cfg, "facts.sections", present.length,
  "facts.json has NO sections. It is the sole ground truth for every authoring and verify " +
  "agent. Empty, it does not halt the run — it silently removes the pipeline's ability to catch " +
  "a fabrication, because there is nothing left to contradict it with.");
expect(cfg, "facts.tokenCount", (tokenFacts && tokenFacts.count) || 0,
  "Zero tokens in the fact bundle — every colour and type claim in the docs becomes unverifiable.");
expect(cfg, "facts.usagePages", (usageFacts && usageFacts.pageCount) || 0,
  "Zero pages of usage evidence. Every OBSERVED(n=...) tag would be vacuous, and the verifier " +
  "would have nothing to check them against.");
done(cfg, "facts");
