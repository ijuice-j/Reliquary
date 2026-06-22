// classify-fonts.js — IP/licensing triage of the target's fonts (Phase 6).
//
// Reads the extracted @font-face data (_fonts.json from extract-tokens.js) and:
//   - Lists each family with its weights/styles and src URL(s).
//   - Flags faces as DO-NOT-BUNDLE when the EVIDENCE says so — i.e. the src is served from
//     a known hosted/commercial delivery host (typekit/use.typekit, fonts hosted via
//     fontawesome, use.* CDNs, MyFonts/Fonts.com/monotype, Hoefler cloud.typography, etc.),
//     OR there is NO local/self-hosted src to bundle at all.
//   - Emits an open-alternative ROLE MAP seeded from cfg.fontRoleMap so the build can do a
//     token-driven swap (never bundling the original face).
//
// IMPORTANT — no latent claims: this script makes NO foundry, price, or license-terms
// assertions from memory. Every flag is justified ONLY by (a) what's in _fonts.json and
// (b) the HOST of the src URL. If a face is self-hosted on a first-party asset host, it is
// reported as "self-hosted (verify license before bundling)" — NOT auto-cleared.
//
// INPUTS
//   config (argv[2] || ./run.config.json): captureDir, fontsFile (optional), assetHosts,
//     fontRoleMap
//   files: <captureDir>/_fonts.json (array of @font-face decl objects) — or cfg.fontsFile
//
// OUTPUTS
//   <captureDir>/font-license.json  — per-face evidence + flag + the open-alt role map
//   prints the triage table + the DO-NOT-BUNDLE list

const fs = require("fs");
const path = require("path");
const { loadConfig, require_, hostsOf } = require("./lib/config");

const { cfg, resolve } = loadConfig();
const CAP = resolve(require_(cfg, "captureDir", "Where _fonts.json lives (from extract-tokens.js)."));
const fontsFile = cfg.fontsFile ? resolve(cfg.fontsFile) : path.join(CAP, "_fonts.json");

if (!fs.existsSync(fontsFile)) {
  console.error(`\n[classify-fonts] _fonts.json not found: ${fontsFile}\n` +
    `Run extract-tokens.js first (it emits @font-face data), or set cfg.fontsFile.\n`);
  process.exit(1);
}

let faces;
try {
  faces = JSON.parse(fs.readFileSync(fontsFile, "utf8"));
} catch (e) {
  console.error(`\n[classify-fonts] Could not parse ${fontsFile}: ${e.message}\n`);
  process.exit(1);
}
if (!Array.isArray(faces)) {
  console.error(`\n[classify-fonts] Expected an array of @font-face objects in ${fontsFile}.\n`);
  process.exit(1);
}

const FIRST_PARTY = new Set(hostsOf(cfg)); // self-hosted on these = "self-hosted (verify)"

// Known HOSTED/COMMERCIAL delivery hosts — pattern -> short evidence label. These are
// matched against the src URL host ONLY; they describe the DELIVERY CHANNEL, not the
// foundry or price. Hosting on these channels is the (verifiable) signal to not bundle.
const HOSTED_PATTERNS = [
  [/(^|\.)use\.typekit\.net$/i, "Adobe Fonts / Typekit delivery host"],
  [/(^|\.)typekit\.com$/i, "Typekit delivery host"],
  [/(^|\.)p\.typekit\.net$/i, "Typekit delivery host"],
  [/(^|\.)use\.fontawesome\.com$/i, "Font Awesome hosted delivery"],
  [/(^|\.)kit\.fontawesome\.com$/i, "Font Awesome kit delivery"],
  [/(^|\.)fast\.fonts\.net$/i, "Monotype Fonts.com hosted delivery"],
  [/(^|\.)fonts\.net$/i, "Fonts.com hosted delivery"],
  [/(^|\.)hello\.myfonts\.net$/i, "MyFonts hosted delivery"],
  [/(^|\.)cloud\.typography\.com$/i, "Hoefler&Co cloud.typography delivery"],
  [/(^|\.)cloud\.typenetwork\.com$/i, "Type Network cloud delivery"],
  [/(^|\.)use\.fontdeck\.com$/i, "Fontdeck delivery host"],
  [/(^|\.)webfonts\.fontstand\.com$/i, "Fontstand delivery host"],
  [/(^|\.)f\.fontdeck\.com$/i, "Fontdeck delivery host"],
  [/(^|\.)use\.[a-z0-9-]+\.(?:com|net)$/i, "vendor 'use.*' hosted delivery"],
];
// Google Fonts: hosted but open-licensed (OFL/Apache). Reported separately — safe to use
// via the open channel, but we still don't self-host the binary blindly.
const GOOGLE_PATTERNS = [
  [/(^|\.)fonts\.gstatic\.com$/i, "Google Fonts (open-licensed) delivery"],
  [/(^|\.)fonts\.googleapis\.com$/i, "Google Fonts (open-licensed) delivery"],
];

function srcUrls(decls) {
  const src = decls && (decls.src || decls.SRC);
  if (!src) return [];
  const out = [];
  for (const m of String(src).matchAll(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi)) out.push(m[2]);
  // also bare local() — record as a local() reference (system-installed, not a URL)
  for (const m of String(src).matchAll(/local\(\s*(['"]?)([^)'"]+)\1\s*\)/gi)) out.push("local:" + m[2]);
  return out;
}

// Returns the absolute host the src points at, or null if the src has NO host of its own
// (a relative or root-relative path — i.e. self-hosted on the page's own origin).
function hostOf(u) {
  if (u.startsWith("local:") || u.startsWith("data:")) return null;
  if (!/^(?:[a-z]+:)?\/\//i.test(u)) return null; // relative / root-relative -> no own host
  try { return new URL(u).host.toLowerCase() || null; }
  catch { return null; }
}

function classifyUrl(u) {
  if (u.startsWith("data:")) return { kind: "embedded", evidence: "data: URI embedded in CSS" };
  if (u.startsWith("local:")) return { kind: "local", evidence: "local() — references a system-installed face: " + u.slice(6) };
  const host = hostOf(u);
  if (!host) return { kind: "relative", evidence: "relative/root-relative src (self-hosted on the page origin)" };
  for (const [re, label] of GOOGLE_PATTERNS) if (re.test(host)) return { kind: "google", evidence: label + " (" + host + ")" };
  for (const [re, label] of HOSTED_PATTERNS) if (re.test(host)) return { kind: "hosted-commercial", evidence: label + " (" + host + ")" };
  if (FIRST_PARTY.has(host)) return { kind: "self-hosted", evidence: "self-hosted on first-party host (" + host + ")" };
  return { kind: "third-party", evidence: "third-party host (" + host + ")" };
}

// ---- per-face triage ----
const triaged = [];
for (const decls of faces) {
  const family = (decls["font-family"] || decls["FONT-FAMILY"] || "").replace(/^['"]|['"]$/g, "").trim() || "(unnamed)";
  const weight = decls["font-weight"] || "";
  const style = decls["font-style"] || "";
  const urls = srcUrls(decls);
  const srcEvidence = urls.map(u => ({ src: u.startsWith("local:") || u.startsWith("data:") ? u.slice(0, 60) : u, ...classifyUrl(u) }));

  // Decide the flag from EVIDENCE only:
  const kinds = new Set(srcEvidence.map(s => s.kind));
  let flag, reason;
  if (urls.length === 0) {
    flag = "DO-NOT-BUNDLE";
    reason = "no bundleable src in @font-face (nothing local to ship)";
  } else if (kinds.has("hosted-commercial")) {
    flag = "DO-NOT-BUNDLE";
    reason = "served from a hosted/commercial delivery channel: " +
      srcEvidence.filter(s => s.kind === "hosted-commercial").map(s => s.evidence).join("; ");
  } else if (kinds.size === 1 && kinds.has("local")) {
    flag = "DO-NOT-BUNDLE";
    reason = "only local() references — relies on a system-installed face, nothing to (re)distribute";
  } else if (kinds.size === 1 && kinds.has("google")) {
    flag = "OPEN-CHANNEL";
    reason = "delivered via Google Fonts (open-licensed channel) — prefer loading from the open channel over self-hosting the original";
  } else if (kinds.has("self-hosted") || kinds.has("relative")) {
    flag = "SELF-HOSTED-VERIFY";
    reason = "self-hosted binary present — VERIFY the license before bundling; do not assume it is redistributable";
  } else if (kinds.has("third-party")) {
    flag = "THIRD-PARTY-VERIFY";
    reason = "served from a third-party host not on assetHosts — verify channel/license before bundling";
  } else if (kinds.has("embedded")) {
    flag = "EMBEDDED-VERIFY";
    reason = "embedded as data: URI — verify license before re-embedding";
  } else {
    flag = "VERIFY";
    reason = "unclassified src — verify before bundling";
  }

  triaged.push({ family, weight: String(weight), style: String(style), src: srcEvidence, flag, reason });
}

// ---- open-alternative role map (seeded from cfg.fontRoleMap) ----
// fontRoleMap shape: { role: { source, alt } }. We attach the matched source faces (by
// family-name substring) so the build can swap source -> alt deterministically.
const roleMap = {};
const cfgRoles = (cfg.fontRoleMap && typeof cfg.fontRoleMap === "object") ? cfg.fontRoleMap : {};
const familyNames = [...new Set(triaged.map(t => t.family).filter(f => f !== "(unnamed)"))];
for (const [role, def] of Object.entries(cfgRoles)) {
  const source = (def && def.source) ? String(def.source) : "";
  const alt = (def && def.alt) ? String(def.alt) : "";
  // which detected faces does this role's `source` refer to?
  const matched = source
    ? familyNames.filter(fam => fam.toLowerCase().includes(source.toLowerCase()) || source.toLowerCase().includes(fam.toLowerCase()))
    : [];
  roleMap[role] = {
    source: source || null,
    matchedDetectedFamilies: matched,
    openAlternative: alt || null,
    swap: source && alt ? `${source} → ${alt}` : null,
    note: alt
      ? "Ship the open alternative; reference via the --font-* role token (never bundle the source face)."
      : "No open alternative set in cfg.fontRoleMap for this role — set one before shipping.",
  };
}
// surface detected families that no role claimed, so they aren't silently dropped
const claimed = new Set(Object.values(roleMap).flatMap(r => r.matchedDetectedFamilies.map(f => f.toLowerCase())));
const unmappedFamilies = familyNames.filter(f => !claimed.has(f.toLowerCase()));

const doNotBundle = triaged.filter(t => t.flag === "DO-NOT-BUNDLE").map(t => t.family);
const verify = triaged.filter(t => /VERIFY/.test(t.flag)).map(t => `${t.family} [${t.flag}]`);

const out = {
  meta: {
    fontsFile,
    faceCount: triaged.length,
    distinctFamilies: familyNames,
    firstPartyHosts: [...FIRST_PARTY],
    generatedAt: new Date().toISOString(),
    disclaimer: "Flags are derived ONLY from _fonts.json + the src URL host. No foundry/price/license-terms claims are made from memory. VERIFY flags require a human license check.",
  },
  faces: triaged,
  doNotBundle: [...new Set(doNotBundle)],
  needsLicenseVerification: [...new Set(verify)],
  unmappedDetectedFamilies: unmappedFamilies,
  openAlternativeRoleMap: roleMap,
};

const outPath = path.join(CAP, "font-license.json");
fs.writeFileSync(outPath, JSON.stringify(out, null, 2), "utf8");

// ---- report ----
console.log("[classify-fonts] @font-face entries:", triaged.length, "| distinct families:", familyNames.length);
console.log("[classify-fonts] families:", familyNames.join(", ") || "(none)");
console.log("\n[classify-fonts] triage:");
for (const t of triaged) {
  const srcs = t.src.map(s => s.kind).join("+") || "no-src";
  console.log(`  [${t.flag}] ${t.family} ${t.weight} ${t.style}  (${srcs}) — ${t.reason}`);
}
console.log("\n[classify-fonts] DO-NOT-BUNDLE families:", out.doNotBundle.join(", ") || "(none)");
if (out.needsLicenseVerification.length) console.log("[classify-fonts] VERIFY before bundling:", out.needsLicenseVerification.join(", "));
console.log("\n[classify-fonts] open-alternative role map (source → alt):");
for (const [role, r] of Object.entries(roleMap)) console.log(`  ${role}: ${r.swap || "(set cfg.fontRoleMap." + role + ".alt)"}`);
if (unmappedFamilies.length) console.log("[classify-fonts] detected families with NO role mapping:", unmappedFamilies.join(", "));
console.log("\n[classify-fonts] wrote", outPath);
