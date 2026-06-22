// extract-motion.js — Mine MOTION facts from captured/localized CSS.
//
// PURPOSE
//   Deterministically extract the target's motion language using the shared
//   at-rule-aware walker (lib/css-parse): transition declarations, animation
//   declarations, the set of durations (ms/s) and timing functions (easings)
//   actually used, motion-related custom properties (--duration-*, --ease-*,
//   --transition-*), and every @keyframes block (name + the props it animates).
//   Also notes prefers-reduced-motion handling. Values are facts — never authored.
//
// INPUTS
//   config (argv[2] || ./run.config.json):
//     captureDir (required) — dir containing localized CSS (and/or *.html)
//   files: <captureDir>/**/*.css  (recursively; falls back to inline <style> in *.html)
//
// OUTPUT
//   <captureDir>/motion-data.json
const fs = require("fs");
const path = require("path");
const { walkRules, splitTopCommas } = require("./lib/css-parse");

// ---------- config ----------
const cfgPath = path.resolve(process.argv[2] || "run.config.json");
if (!fs.existsSync(cfgPath)) {
  console.error(`[extract-motion] config not found: ${cfgPath}`); process.exit(1);
}
const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
const cfgDir = path.dirname(cfgPath);
const resolveRel = (p) => path.isAbsolute(p) ? p : path.resolve(cfgDir, p);
if (!cfg.captureDir) { console.error("[extract-motion] cfg.captureDir is required."); process.exit(1); }
const CAP = resolveRel(cfg.captureDir);
if (!fs.existsSync(CAP)) { console.error(`[extract-motion] captureDir missing: ${CAP}`); process.exit(1); }
const OUT = path.join(CAP, "motion-data.json");

// ---------- collect CSS (recursive *.css + inline <style> from *.html) ----------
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
  // fall back to inline <style> blocks in captured HTML
  for (const f of walkFiles(CAP, (n) => /\.html$/i.test(n))) {
    const html = fs.readFileSync(f, "utf8");
    for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) css += "\n" + m[1];
  }
}

if (!css.trim()) {
  const empty = {
    generatedAt: new Date().toISOString(), captureDir: CAP,
    warning: "No CSS found in captureDir — run localize/extract first. Motion may need the computed-style pass.",
    durations: {}, easings: {}, transitionProps: {}, motionVars: {}, keyframes: [],
    prefersReducedMotion: 0,
  };
  fs.writeFileSync(OUT, JSON.stringify(empty, null, 2));
  console.warn("[extract-motion] no CSS; wrote empty motion-data.json"); process.exit(0);
}

// ---------- accumulators ----------
const inc = (o, k, n = 1) => { if (k) o[k] = (o[k] || 0) + n; };
const durations = {};       // "150ms" -> count
const easings = {};         // "ease-in-out" / "cubic-bezier(...)" -> count
const transitionProps = {}; // "background-color" -> count
const motionVars = {};      // "--duration-fast" -> { value, count }
const keyframesMap = {};    // name -> Set(animated props)
let prefersReducedMotion = 0;

const DUR_RE = /(?:^|[\s,(])(\d*\.?\d+m?s)\b/gi;          // 150ms, .15s, 0.2s
const EASE_KW = /\b(linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end)\b/gi;
const EASE_FN = /\b(cubic-bezier\([^)]*\)|steps\([^)]*\))/gi;

function harvestDurations(v) { let m; DUR_RE.lastIndex = 0; while ((m = DUR_RE.exec(v))) inc(durations, m[1].toLowerCase()); }
function harvestEasings(v) {
  let m;
  EASE_FN.lastIndex = 0; while ((m = EASE_FN.exec(v))) inc(easings, m[1].replace(/\s+/g, ""));
  EASE_KW.lastIndex = 0; while ((m = EASE_KW.exec(v))) inc(easings, m[1].toLowerCase());
}
// transition shorthand: "color .15s ease, transform 200ms" -> harvest the leading prop of each segment
function harvestTransitionShorthand(v) {
  for (const seg of splitTopCommas(v)) {
    const first = seg.trim().split(/\s+/)[0];
    if (first && /^[a-z-]+$/i.test(first) && first !== "all" && first !== "none") inc(transitionProps, first.toLowerCase());
    else if (first === "all" || first === "none") inc(transitionProps, first.toLowerCase());
    harvestDurations(seg); harvestEasings(seg);
  }
}

// ---------- walk ----------
walkRules(css, ({ selectors, decls, atChain }) => {
  // prefers-reduced-motion handling
  if (atChain.some(a => a.name === "media" && /prefers-reduced-motion/i.test(a.params))) prefersReducedMotion++;

  // @keyframes: the walker exposes keyframe stops as rules nested under an
  // atrule whose name is "keyframes". parentSelectors won't carry the name, so
  // we read it from atChain.params.
  const kf = atChain.find(a => a.name === "keyframes");
  if (kf) {
    const name = (kf.params || "").trim().split(/\s+/)[0] || "(anonymous)";
    const set = (keyframesMap[name] = keyframesMap[name] || new Set());
    for (const prop of Object.keys(decls)) set.add(prop);
    return; // keyframe-stop decls aren't transitions to harvest as usage
  }

  for (const [prop, value] of Object.entries(decls)) {
    if (prop.startsWith("--")) {
      if (/duration|ease|transition|animation|timing/i.test(prop)) {
        motionVars[prop] = motionVars[prop] || { value, count: 0 };
        motionVars[prop].count++;
        harvestDurations(value); harvestEasings(value);
      }
      continue;
    }
    const p = prop.toLowerCase();
    if (p === "transition" || p === "animation") { harvestTransitionShorthand(value); }
    else if (p === "transition-duration" || p === "animation-duration") harvestDurations(value);
    else if (p === "transition-timing-function" || p === "animation-timing-function") harvestEasings(value);
    else if (p === "transition-property") {
      for (const seg of splitTopCommas(value)) inc(transitionProps, seg.trim().toLowerCase());
    }
  }
});

const sortCount = (o) => Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]));
const keyframes = Object.entries(keyframesMap)
  .map(([name, set]) => ({ name, props: [...set].sort() }))
  .sort((a, b) => a.name.localeCompare(b.name));

const out = {
  generatedAt: new Date().toISOString(),
  captureDir: CAP,
  cssFilesScanned: cssFiles.length,
  note: "All values are mined from raw CSS. Durations/easings ranked by frequency of use. keyframes lists each @keyframes name + the properties it animates. motionVars are duration/easing/transition custom properties.",
  durations: sortCount(durations),
  easings: sortCount(easings),
  transitionProps: sortCount(transitionProps),
  motionVars,
  keyframes,
  keyframeCount: keyframes.length,
  prefersReducedMotionRules: prefersReducedMotion,
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 2));

console.log("[extract-motion] css files:", cssFiles.length);
console.log("  durations:", JSON.stringify(out.durations));
console.log("  easings:", JSON.stringify(out.easings));
console.log("  @keyframes:", keyframes.length, keyframes.map(k => k.name).slice(0, 12).join(", "));
console.log("  motion vars:", Object.keys(motionVars).length, "| prefers-reduced-motion rules:", prefersReducedMotion);
console.log("  wrote", OUT);
