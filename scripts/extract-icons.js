// extract-icons.js — Mine the ICON system from captured HTML (inline SVG).
//
// PURPOSE
//   Deterministically inventory inline <svg> icons across captured pages:
//   - dedupe identical icons by a hash of their normalized path/shape geometry
//     (so the same icon reused N times counts as ONE unique icon, N uses)
//   - count rendered SIZES (from width/height attrs, viewBox, and size utility
//     classes), ranked — the standard icon sizes (16/20/24…) fall out of this
//   - distinguish stroke-based vs fill-based icon style
//   - flag big/complex multi-path SVGs (likely logos/illustrations, NOT icons)
//   All counts/sizes are facts mined from the DOM; nothing is authored.
//
// INPUTS
//   config (argv[2] || ./run.config.json):
//     captureDir (required) — dir of captured *.html
//     icons.iconSizeClassRe — OPTIONAL regex (string) for size utility classes
//        (default Tailwind size-N / h-N w-N where N maps to px via the scale)
//   files: <captureDir>/*.html
//
// OUTPUT
//   <captureDir>/icons-data.json
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// ---------- config ----------
const cfgPath = path.resolve(process.argv[2] || "run.config.json");
if (!fs.existsSync(cfgPath)) { console.error(`[extract-icons] config not found: ${cfgPath}`); process.exit(1); }
const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
const cfgDir = path.dirname(cfgPath);
const resolveRel = (p) => path.isAbsolute(p) ? p : path.resolve(cfgDir, p);
if (!cfg.captureDir) { console.error("[extract-icons] cfg.captureDir is required."); process.exit(1); }
const CAP = resolveRel(cfg.captureDir);
if (!fs.existsSync(CAP)) { console.error(`[extract-icons] captureDir missing: ${CAP}`); process.exit(1); }
const OUT = path.join(CAP, "icons-data.json");

const ic = cfg.icons || {};
// Tailwind-ish size utility -> px (4px per unit). size-4 => 16, h-5 => 20, etc.
const SIZE_CLASS_RE = new RegExp(ic.iconSizeClassRe || "^(?:size|w|h)-(\\d+(?:\\.\\d+)?)$");
const UNIT_PX = typeof ic.unitPx === "number" ? ic.unitPx : 4;

const pageFiles = fs.readdirSync(CAP).filter(f => /\.html$/i.test(f));
if (!pageFiles.length) {
  const empty = {
    generatedAt: new Date().toISOString(), captureDir: CAP,
    warning: "No captured *.html found in captureDir — run capture first.",
    totalSvgUses: 0, uniqueIcons: 0, icons: [], sizes: {}, styleSplit: { stroke: 0, fill: 0, unknown: 0 },
    likelyLogosOrIllustrations: [],
  };
  fs.writeFileSync(OUT, JSON.stringify(empty, null, 2));
  console.warn("[extract-icons] no HTML; wrote empty icons-data.json"); process.exit(0);
}

// ---------- helpers ----------
const inc = (o, k, n = 1) => { if (k != null) o[k] = (o[k] || 0) + n; };
const hash = (s) => crypto.createHash("sha1").update(s).digest("hex").slice(0, 12);

// extract an attribute value from a tag's attribute string
function attr(tagOpen, name) {
  const m = tagOpen.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i"));
  return m ? (m[2] ?? m[3] ?? "") : null;
}

// Build a geometry signature for an SVG body: concatenate the `d=` of every
// <path>, plus the primitive shapes (rect/circle/line/polygon/polyline/ellipse)
// with their defining attrs. Whitespace-normalized so formatting differences
// don't create false uniques.
function geometrySignature(body) {
  const parts = [];
  for (const m of body.matchAll(/<path\b[^>]*\bd\s*=\s*("([^"]*)"|'([^']*)')/gi)) parts.push("P:" + (m[2] ?? m[3] ?? ""));
  for (const m of body.matchAll(/<(rect|circle|ellipse|line|polyline|polygon)\b([^>]*)>/gi)) {
    const tag = m[1].toLowerCase();
    const geomAttrs = (m[2].match(/\b(x|y|cx|cy|r|rx|ry|x1|y1|x2|y2|width|height|points)\s*=\s*("[^"]*"|'[^']*')/gi) || []).join(" ");
    parts.push(`${tag[0].toUpperCase()}:${geomAttrs}`);
  }
  const sig = parts.join("|").replace(/\s+/g, " ").trim();
  return sig;
}

function countPaths(body) {
  return (body.match(/<path\b/gi) || []).length +
    (body.match(/<(rect|circle|ellipse|line|polyline|polygon)\b/gi) || []).length;
}

// ---------- scan ----------
const icons = {};        // geomHash -> { sig, uses, pages:Set, sizes:{}, viewBoxes:Set, style, paths, sampleAttrs }
const sizes = {};        // "16" / "20" etc (px) -> count of uses
const styleSplit = { stroke: 0, fill: 0, unknown: 0 };
let totalSvgUses = 0;
const logos = [];        // candidate logos/illustrations (many paths or big viewbox)

// match <svg ...> ... </svg> (non-greedy; nested svgs are rare in icon sets)
const SVG_RE = /<svg\b([^>]*)>([\s\S]*?)<\/svg>/gi;

for (const f of pageFiles) {
  const html = fs.readFileSync(path.join(CAP, f), "utf8");
  const page = f.replace(/\.html$/i, "");
  let m;
  SVG_RE.lastIndex = 0;
  while ((m = SVG_RE.exec(html))) {
    totalSvgUses++;
    const open = "<svg " + m[1];
    const body = m[2];

    // ---- size resolution: prefer width/height attr, then viewBox, then size class ----
    let px = null;
    const wAttr = attr(open, "width"), hAttr = attr(open, "height");
    const wn = wAttr && /^\d+(\.\d+)?(px)?$/.test(wAttr) ? Math.round(parseFloat(wAttr)) : null;
    const hn = hAttr && /^\d+(\.\d+)?(px)?$/.test(hAttr) ? Math.round(parseFloat(hAttr)) : null;
    if (wn != null && hn != null) px = Math.max(wn, hn);
    else if (wn != null) px = wn;
    else if (hn != null) px = hn;
    if (px == null) {
      // size utility class
      const cls = attr(open, "class") || "";
      for (const t of cls.split(/\s+/)) {
        const sm = t.match(SIZE_CLASS_RE);
        if (sm) { px = Math.round(parseFloat(sm[1]) * UNIT_PX); break; }
      }
    }
    const viewBox = attr(open, "viewBox");
    if (px != null) inc(sizes, String(px));

    // ---- style: stroke vs fill ----
    const hasStroke = /\bstroke\s*=\s*("|')(?!none)/i.test(open) || /stroke-width/i.test(open + body) || /\bstroke\s*=\s*("|')(?!none)/i.test(body);
    const fillNone = /\bfill\s*=\s*("|')none\1/i.test(open);
    let style = "unknown";
    if (hasStroke && (fillNone || !/\bfill\s*=\s*("|')(?!none)/i.test(body))) style = "stroke";
    else if (/\bfill\s*=/i.test(body) || /\bfill\s*=/i.test(open)) style = "fill";

    const paths = countPaths(body);
    const sig = geometrySignature(body);
    if (!sig) continue; // empty / use-based svg (e.g. <use href>), skip from unique inventory
    const gh = hash(sig);

    const e = icons[gh] || (icons[gh] = {
      hash: gh, uses: 0, pages: new Set(), sizes: {}, viewBoxes: new Set(),
      style, paths, sigLen: sig.length,
    });
    e.uses++;
    e.pages.add(page);
    if (px != null) inc(e.sizes, String(px));
    if (viewBox) e.viewBoxes.add(viewBox.replace(/\s+/g, " ").trim());
    if (style !== "unknown") e.style = style;

    // style tally per use
    if (style === "stroke") styleSplit.stroke++;
    else if (style === "fill") styleSplit.fill++;
    else styleSplit.unknown++;

    // logo/illustration heuristic: many shapes OR a large square-ish viewBox
    const vbNums = viewBox ? viewBox.trim().split(/[\s,]+/).map(Number) : null;
    const big = vbNums && vbNums.length === 4 && (vbNums[2] > 64 || vbNums[3] > 64);
    if (paths >= 6 || big) {
      logos.push({ hash: gh, page, paths, viewBox: viewBox || null });
    }
  }
}

// ---------- finalize ----------
const iconList = Object.values(icons)
  .map(e => ({
    hash: e.hash,
    uses: e.uses,
    pages: e.pages.size,
    style: e.style,
    shapeCount: e.paths,
    sizes: e.sizes,
    viewBoxes: [...e.viewBoxes],
  }))
  .sort((a, b) => b.uses - a.uses);

// dedupe the logo candidates by hash
const logoByHash = {};
for (const l of logos) { (logoByHash[l.hash] = logoByHash[l.hash] || { hash: l.hash, paths: l.paths, viewBox: l.viewBox, pages: new Set() }).pages.add(l.page); }
const likelyLogos = Object.values(logoByHash).map(l => ({ hash: l.hash, shapeCount: l.paths, viewBox: l.viewBox, pages: l.pages.size }));

const sortedSizes = Object.fromEntries(Object.entries(sizes).sort((a, b) => b[1] - a[1]));

const out = {
  generatedAt: new Date().toISOString(),
  captureDir: CAP,
  note: "Inline <svg> deduped by a hash of normalized geometry (path d= + primitive shapes). uniqueIcons = distinct shapes; totalSvgUses = every occurrence. sizes are px (from width/height attr, else size utility class × unitPx). likelyLogosOrIllustrations are multi-shape/large-viewBox SVGs to NOT bundle as icons (IP-audit input).",
  unitPx: UNIT_PX,
  totalSvgUses,
  uniqueIcons: iconList.length,
  sizes: sortedSizes,
  standardSizesPx: Object.keys(sortedSizes).map(Number).sort((a, b) => a - b),
  styleSplit,
  dominantStyle: styleSplit.stroke >= styleSplit.fill ? "stroke" : "fill",
  icons: iconList,
  likelyLogosOrIllustrations: likelyLogos,
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 2));

console.log("[extract-icons] pages:", pageFiles.length);
console.log("  total svg uses:", totalSvgUses, "| unique icons:", iconList.length);
console.log("  sizes (px, by use):", JSON.stringify(sortedSizes));
console.log("  style split:", JSON.stringify(styleSplit), "-> dominant:", out.dominantStyle);
console.log("  likely logos/illustrations:", likelyLogos.length);
console.log("  wrote", OUT);
