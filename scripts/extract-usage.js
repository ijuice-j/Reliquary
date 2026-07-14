// extract-usage.js — Mine captured (post-render) HTML for USAGE signals.
//
// PURPOSE
//   Deterministically read every *.html in the capture dir and emit ground-truth
//   usage data the guidelines/authoring workflow reasons from (never vibes):
//     - type-class -> element tag (+counts) and per-class totals
//     - REAL control heights on actual controls only — square `w-N h-N` icon /
//       avatar boxes are EXCLUDED even when they sit on a <button> (the h-12 trap)
//     - button height <-> type-class pairing on the same control
//     - variant frequency (button/status/intent classes)
//     - icon sizes, radius, spacing utilities
//     - per-page element counts + de-duplicated totals
//   SUBTRACTS THE SPA SHELL: elements that repeat identically across (nearly) all
//   pages are chrome (nav/header/dialog). Their counts are reported separately and
//   subtracted so a 7-page SPA doesn't inflate the nav-link count 7x.
//   Emits notObserved[] (n=0 components) so authors can't fabricate recipes.
//
// INPUTS
//   config (argv[2] || ./run.config.json):
//     captureDir   (required) — dir of captured *.html
//     framework    — tailwind-shadcn | plain-css | css-modules | tokens-only (default tailwind-shadcn)
//     usage        — OPTIONAL overrides for the framework-aware allowlists:
//       { typeClassRe, controlHeightRe, widthRe, heightRe, radiusRe, spacingRe,
//         iconWidthRe, variantClassRe[], statusClassRe, shellRepeatRatio,
//         components[{name, re}] }   (all regexes given as strings)
//   files: <captureDir>/*.html
//
// OUTPUT
//   <captureDir>/usage-data.json
const fs = require("fs");
const path = require("path");
const { expect, done } = require("./lib/expect");

// ---------- config ----------
const cfgPath = path.resolve(process.argv[2] || "run.config.json");
if (!fs.existsSync(cfgPath)) {
  console.error(`[extract-usage] config not found: ${cfgPath}\n` +
    `Pass a config path: node extract-usage.js path/to/run.config.json`);
  process.exit(1);
}
const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
const cfgDir = path.dirname(cfgPath);
const resolveRel = (p) => path.isAbsolute(p) ? p : path.resolve(cfgDir, p);

if (!cfg.captureDir) {
  console.error("[extract-usage] cfg.captureDir is required."); process.exit(1);
}
const CAP = resolveRel(cfg.captureDir);
if (!fs.existsSync(CAP)) {
  console.error(`[extract-usage] captureDir does not exist: ${CAP}`); process.exit(1);
}
const OUT = path.join(CAP, "usage-data.json");
const framework = cfg.framework || "tailwind-shadcn";

// ---------- framework-aware allowlists (configurable) ----------
// Tailwind/atomic defaults; for plain-css/css-modules the height/width/spacing
// utility patterns won't match much — that's fine, the counts simply read 0 and
// the *type-class* + *component* scans (semantic) still carry the signal.
const reOf = (s, def) => new RegExp(s != null ? s : def);
const u = cfg.usage || {};
const PAT = {
  // a "type scale" / typographic class (Render: type-*, shadcn often text-*)
  typeClass: reOf(u.typeClassRe, "^(type-|text-(xs|sm|base|lg|xl|[0-9]))"),
  // utility control HEIGHT classes we treat as real control heights (e.g. h-8..h-14)
  controlHeight: reOf(u.controlHeightRe, "^h-(7|8|9|10|11|12|14|16)$"),
  // generic w-N / h-N for square-box detection
  width: reOf(u.widthRe, "^w-(\\d+(?:\\.\\d+)?)$"),
  height: reOf(u.heightRe, "^h-(\\d+(?:\\.\\d+)?)$"),
  radius: reOf(u.radiusRe, "^rounded(-[a-z0-9]+)?$"),
  spacing: reOf(u.spacingRe, "^(px|py|pt|pb|pl|pr|p|mx|my|mt|mb|ml|mr|m|gap|gap-x|gap-y|space-x|space-y)-(\\[[^\\]]+\\]|[\\d.]+)$"),
  iconWidth: reOf(u.iconWidthRe, "^w-(3|3\\.5|4|5|6|7|8|10|12)$"),
};
// variant class families (button-*, btn-*, variant flags). string[] of regex.
const variantRes = (u.variantClassRe && u.variantClassRe.length
  ? u.variantClassRe
  : ["^(button|btn)-", "^badge-", "^(chip|pill|tag)-"]).map(s => new RegExp(s));
const statusRe = reOf(u.statusClassRe,
  "^(status|intent)-(highlight|success|warning|critical|error|info|caution|paywall|neutral|danger|primary|secondary)");

// fraction of pages an identical element-class signature must appear on to be
// classified as SPA shell/chrome (default 0.8 = "on >=80% of pages").
const SHELL_RATIO = typeof u.shellRepeatRatio === "number" ? u.shellRepeatRatio : 0.8;

// components to count by raw markup signal. Each {name, re}. Default set is
// tag/attribute based (framework-agnostic). Override/extend via cfg.usage.components.
const COMPONENTS = (u.components && u.components.length ? u.components : [
  { name: "button", re: "<button\\b" },
  { name: "input", re: "<input\\b" },
  { name: "textarea", re: "<textarea\\b" },
  { name: "select", re: "<select\\b" },
  { name: "table", re: "<table\\b" },
  { name: "svg", re: "<svg\\b" },
  { name: "dialog", re: "role=\"dialog\"|\\bmodal\\b|<dialog\\b" },
  { name: "tooltip", re: "role=\"tooltip\"|data-[a-z-]*tooltip" },
  { name: "tab", re: "role=\"tab\"" },
  { name: "menu", re: "role=\"menu\"|role=\"menuitem\"|aria-haspopup" },
  { name: "checkbox", re: "type=\"checkbox\"|role=\"checkbox\"" },
  { name: "radio", re: "type=\"radio\"|role=\"radio\"" },
  { name: "switch", re: "role=\"switch\"" },
  { name: "badge", re: "\\bbadge\\b" },
  { name: "link", re: "<a\\b" },
  { name: "img", re: "<img\\b" },
]).map(c => ({ name: c.name, re: new RegExp(c.re, "gi") }));

// ---------- helpers ----------
const inc = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
const topN = (o, n = 40) => Object.fromEntries(
  Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n));
const toksOf = (a) => a.split(/\s+/).filter(Boolean);

// ---------- load pages ----------
const pageFiles = fs.readdirSync(CAP).filter(f => /\.html$/i.test(f));
if (!pageFiles.length) {
  // Do NOT write an empty usage-data.json and exit 0. That bundle becomes facts.json — the
  // ONLY ground truth the authoring and verifying agents are allowed to see. An empty one does
  // not stop the pipeline; it makes every downstream claim vacuously unfalsifiable, and the
  // verifier (which re-derives claims FROM facts.json) has nothing to catch anyone with. Fail.
  console.error(
    `\n[extract-usage] FAILED — no captured *.html in ${CAP}.\n\n` +
    `Refusing to write an empty usage-data.json. It would flow into facts.json, which is the\n` +
    `sole ground truth for every authoring and verify agent — and an empty fact bundle does not\n` +
    `halt the pipeline, it silently disarms it: nothing can be contradicted, so nothing is\n` +
    `caught. Run Phase 1 (capture) first.\n`
  );
  process.exit(1);
}

// ---------- accumulators ----------
const typeByTag = {}, typeTotal = {}, variantClasses = {}, statusIntent = {};
const rawHeights = {};              // every control-height class (incl. icon boxes; reference)
const heightsByTag = {};           // tag -> { h-N: count } for real controls
const btnHeightType = {};          // "h-8 | type-interface-00" on the same button
const squareBoxes = {};            // elements with w-K AND h-K (icon/avatar boxes)
const radius = {}, spacing = {}, iconW = {};
const perPage = {};                // page -> { component: count }
const elementTotals = {};          // raw cross-page sum
// SPA-shell detection: signature = `tag.classlist` per element occurrence.
// We track, for each signature, the SET of pages it appears on and its max
// per-page occurrence count, so identical chrome can be subtracted.
const sigPages = {};               // sig -> Set(pages)
const sigMaxPerPage = {};          // sig -> max count on any single page
const sigSamplePage = {};          // sig -> one page it came from (for reporting)
// component -> set of pages it appears on (for shell-aware de-dup of component counts)
const compPagePresence = {};

// control tags we trust to carry a *real* control height
const CONTROL_TAGS = new Set(["button", "input", "select", "textarea", "a"]);

for (const f of pageFiles) {
  const html = fs.readFileSync(path.join(CAP, f), "utf8");
  const page = f.replace(/\.html$/i, "");
  const pc = (perPage[page] = {});
  const sigCountThisPage = {};

  // walk every element that has a class attribute
  for (const m of html.matchAll(/<([a-z][a-z0-9]*)\b[^>]*?\sclass="([^"]*)"/gi)) {
    const tag = m[1].toLowerCase();
    const toks = toksOf(m[2]);
    if (!toks.length) continue;
    const set = new Set(toks);

    // element signature for shell detection (tag + sorted class list)
    const sig = tag + "|" + [...toks].sort().join(" ");
    inc(sigCountThisPage, sig);

    const heights = toks.filter(c => PAT.controlHeight.test(c));
    const typeTokens = toks.filter(c => PAT.typeClass.test(c));

    for (const c of toks) {
      if (PAT.typeClass.test(c)) { inc(typeByTag, `${tag} > ${c}`); inc(typeTotal, c); }
      if (variantRes.some(r => r.test(c))) inc(variantClasses, c);
      if (statusRe.test(c)) {
        const norm = c.split("-").slice(0, 2).join("-");
        inc(statusIntent, norm);
      }
      if (PAT.controlHeight.test(c)) inc(rawHeights, c);
      if (PAT.radius.test(c)) inc(radius, c);
      if (PAT.spacing.test(c)) inc(spacing, c);
      if (PAT.iconWidth.test(c)) inc(iconW, c);
    }

    // square-box detection: same N for w-N and h-N => icon/avatar box, NOT a control height
    let isSquareBox = false;
    for (const c of toks) {
      const wm = c.match(PAT.width);
      if (wm && set.has(`h-${wm[1]}`)) { inc(squareBoxes, `w-${wm[1]} h-${wm[1]}`); isSquareBox = true; }
    }

    // REAL control heights: only on control tags, and NOT square icon boxes
    if (CONTROL_TAGS.has(tag) && heights.length && !isSquareBox) {
      const ht = (heightsByTag[tag] = heightsByTag[tag] || {});
      heights.forEach(h => inc(ht, h));
      // pair button height <-> type class on the same element
      if (tag === "button" && typeTokens.length) {
        heights.forEach(h => typeTokens.forEach(t => inc(btnHeightType, `${h} | ${t}`)));
      }
    }
  }

  // component counts on this page
  for (const c of COMPONENTS) {
    c.re.lastIndex = 0;
    const n = (html.match(c.re) || []).length;
    pc[c.name] = n;
    inc(elementTotals, c.name, n);
    if (n > 0) (compPagePresence[c.name] = compPagePresence[c.name] || new Set()).add(page);
  }

  // fold this page's signatures into the global shell tracker
  for (const [sig, n] of Object.entries(sigCountThisPage)) {
    (sigPages[sig] = sigPages[sig] || new Set()).add(page);
    sigMaxPerPage[sig] = Math.max(sigMaxPerPage[sig] || 0, n);
    if (!sigSamplePage[sig]) sigSamplePage[sig] = page;
  }
}

const pages = pageFiles.map(p => p.replace(/\.html$/i, ""));
const nPages = pages.length;
const shellThreshold = Math.max(2, Math.ceil(nPages * SHELL_RATIO));

// ---------- SPA shell subtraction ----------
// A signature seen on >= shellThreshold pages is chrome. Report it and estimate
// how many raw element occurrences it accounts for (max-per-page * pageCount)
// vs the de-duplicated count (one instance of the shell across the app).
const shellElements = {};
let shellRawOccurrences = 0, shellDedupOccurrences = 0;
for (const [sig, pageSet] of Object.entries(sigPages)) {
  if (pageSet.size >= shellThreshold) {
    const per = sigMaxPerPage[sig] || 1;
    const rawAcross = per * pageSet.size;
    shellRawOccurrences += rawAcross;
    shellDedupOccurrences += per; // count the shell once
    // sig is "tag|class class class" — keep it compact in the report
    const [tag, classes] = sig.split("|");
    shellElements[sig] = {
      tag, pages: pageSet.size, perPage: per,
      classes: classes.length > 160 ? classes.slice(0, 160) + "…" : classes,
      rawAcrossPages: rawAcross, dedupedTo: per,
    };
  }
}

// De-duplicated component totals: for components that appear on >= shellThreshold
// pages, treat the per-page count as shell and collapse to a single app-shell
// instance plus the per-page surplus is ambiguous — so we report BOTH the raw
// total and a conservative "deduped" total = sum over pages of (count - shellFloor)
// where shellFloor is the minimum per-page count across pages it appears on.
const dedupedTotals = {};
const compMinPerPage = {};
for (const c of COMPONENTS) {
  const counts = pages.map(p => (perPage[p] && perPage[p][c.name]) || 0);
  const present = counts.filter(n => n > 0);
  const minPresent = present.length ? Math.min(...present) : 0;
  compMinPerPage[c.name] = minPresent;
  const onPages = (compPagePresence[c.name] || new Set()).size;
  if (onPages >= shellThreshold && minPresent > 0) {
    // subtract the shell floor (chrome that recurs on every page) once
    const raw = elementTotals[c.name] || 0;
    const deduped = raw - minPresent * (onPages - 1);
    dedupedTotals[c.name] = Math.max(minPresent, deduped);
  } else {
    dedupedTotals[c.name] = elementTotals[c.name] || 0;
  }
}

// ---------- notObserved: components with zero occurrences anywhere ----------
const notObserved = COMPONENTS
  .filter(c => (elementTotals[c.name] || 0) === 0)
  .map(c => c.name);

// merge real control heights across tags for a flat view
const allControlHeights = {};
for (const ht of Object.values(heightsByTag)) {
  for (const [h, n] of Object.entries(ht)) inc(allControlHeights, h, n);
}

const out = {
  generatedAt: new Date().toISOString(),
  captureDir: CAP,
  framework,
  pages,
  note: "controlHeights.* are REAL control heights (control tags, square w-N h-N icon/avatar boxes EXCLUDED). rawHeights + squareBoxes expose the icon-box trap (e.g. h-12 is usually a w-12 h-12 box, not a control height). elementTotals is the raw cross-page sum; dedupedTotals subtracts the SPA shell floor. notObserved lists components with n=0.",
  config: {
    shellRepeatRatio: SHELL_RATIO,
    shellThresholdPages: shellThreshold,
    patterns: Object.fromEntries(Object.entries(PAT).map(([k, v]) => [k, v.source])),
    variantClassRe: variantRes.map(r => r.source),
    statusClassRe: statusRe.source,
  },
  typeTotal: topN(typeTotal, 60),
  typeByTag: topN(typeByTag, 80),
  variantClasses: topN(variantClasses, 60),
  statusIntent,
  controlHeights: { byTag: heightsByTag, all: allControlHeights },
  btnHeightType,
  rawHeights,
  squareBoxes,
  radius,
  spacingTop: topN(spacing, 40),
  iconWidths: iconW,
  elementTotals,
  dedupedTotals,
  componentMinPerPage: compMinPerPage,
  shell: {
    thresholdPages: shellThreshold,
    elementCount: Object.keys(shellElements).length,
    rawOccurrences: shellRawOccurrences,
    dedupedOccurrences: shellDedupOccurrences,
    elements: shellElements,
  },
  notObserved,
  perPage,
};

fs.writeFileSync(OUT, JSON.stringify(out, null, 2));

console.log("[extract-usage] pages:", nPages, "| framework:", framework);
console.log("  REAL control heights (deduped of icon boxes):", JSON.stringify(allControlHeights));
console.log("  button height <-> type pair:", JSON.stringify(btnHeightType));
console.log("  raw control-height classes (incl. icon boxes):", JSON.stringify(rawHeights));
console.log("  square boxes (w-N h-N):", JSON.stringify(topN(squareBoxes, 8)));
console.log("  status/intent:", JSON.stringify(statusIntent));
console.log("  shell elements (>= " + shellThreshold + " pages):", Object.keys(shellElements).length);
console.log("  notObserved (n=0):", JSON.stringify(notObserved));
console.log("  wrote", OUT);

// ---- pages loaded, but nothing mined out of them = broken scan ---------------------------
// notObserved[] is a legitimate and valuable output: a component the target genuinely never
// exercises SHOULD be n=0 — that is precisely how authors are stopped from inventing recipes
// for it. But an ENTIRELY empty mine, from HTML that definitely exists, is not "a plain
// target". It is a broken DOM scan, and it hands the verifier a fact bundle with nothing to
// check anyone against.
console.log("\n[extract-usage] expectations:");
expect(cfg, "usage.pages", nPages,
  "No pages loaded despite *.html existing in captureDir — the page reader is broken.");
expect(cfg, "usage.elementsSeen",
  Object.values(elementTotals || {}).reduce((a, b) => a + (Number(b) || 0), 0),
  "Zero elements of ANY kind (button/input/table/svg/...) across every captured page. Real " +
  "app pages are never this empty. Either capture stored a login/error page instead of the " +
  "app, or the DOM scan is broken. Every downstream count would be 0, every claim vacuously " +
  "unfalsifiable, and the verifier would have nothing to contradict.");
expect(cfg, "usage.typeClasses", Object.keys(typeTotal || {}).length,
  "Zero type classes mined. The type scale underpins every typography claim; a zero here means " +
  "the class scan found nothing and those docs would be authored from thin air.");
done(cfg, "extract-usage");
