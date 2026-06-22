// localize.js — build an OFFLINE static visual clone of the captured pages.
//
// Generalized, config-driven version of the proven Render localizer. Nothing is
// hardcoded to a target.
//
// What it does:
//   - Reads every *.html in <captureDir> (the post-render DOM captured in Phase 1).
//   - Downloads all FIRST-PARTY static assets (hosts from cfg.assetHosts; the targetUrl
//     host is always included) — js/css/img/font/etc. Skips dynamic/analytics path
//     prefixes (cfg.skipPaths).
//   - Recurses into downloaded CSS: follows url(...) and @import to fetch nested assets
//     (fonts/images), repeatedly until closure.
//   - Rewrites HTML + CSS references to local relative paths so the clone works offline.
//   - Neutralizes ALL external <script src> (incl. the SPA/React boot) so the captured
//     post-render DOM stays visible offline instead of being re-hydrated/blanked.
//
// INPUTS
//   config (argv[2] || ./run.config.json): captureDir, assetHosts, targetUrl, skipPaths
//   files: <captureDir>/*.html  (the captured pages)
//
// OUTPUTS (under <captureDir>)
//   <captureDir>/pages/*.html   — rewritten, script-neutralized clone pages
//   <captureDir>/static/...     — downloaded first-party assets (mirrors URL pathnames)
//   prints a download/rewrite summary + failures

const fs = require("fs");
const path = require("path");
const http = require("http");
const https = require("https");
const { loadConfig, require_, hostsOf } = require("./lib/config");

const { cfg, resolve } = loadConfig();
const CAP = resolve(require_(cfg, "captureDir", "Where the captured *.html live (Phase 1)."));
const PAGES = path.join(CAP, "pages");
const STATIC = path.join(CAP, "static");

if (!fs.existsSync(CAP)) {
  console.error(`\n[localize] captureDir does not exist: ${CAP}\n` +
    `Run Phase 1 (capture) first — there is nothing to localize yet.\n`);
  process.exit(1);
}

const HOSTS = new Set(hostsOf(cfg)); // first-party hosts to localize
if (!HOSTS.size) {
  console.error(`\n[localize] No assetHosts (and no parseable targetUrl host) in config.\n` +
    `Add cfg.assetHosts (e.g. ["app.example.com","assets.example.com"]).\n`);
  process.exit(1);
}
// Origin used to resolve root-relative HTML refs: prefer targetUrl, else first host.
let ORIGIN;
try { ORIGIN = new URL(cfg.targetUrl).origin; }
catch { ORIGIN = "https://" + [...HOSTS][0]; }

const SKIP = (Array.isArray(cfg.skipPaths) ? cfg.skipPaths : []).map(String);
const skipRe = SKIP.length
  ? new RegExp("^(?:" + SKIP.map(p => "/" + p.replace(/^\/+/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")\\b", "i")
  : null;

const STATIC_EXT = new Set([".js", ".mjs", ".cjs", ".css", ".png", ".jpg", ".jpeg", ".svg",
  ".gif", ".webp", ".avif", ".ico", ".woff", ".woff2", ".ttf", ".otf", ".eot", ".json", ".map"]);

// Decide if a URL is a first-party static asset we should localize.
function isLocalizable(u) {
  let p;
  try { p = new URL(u); } catch { return false; }
  if (!HOSTS.has(p.host.toLowerCase())) return false;
  if (skipRe && skipRe.test(p.pathname)) return false;
  const ext = path.extname(p.pathname).toLowerCase();
  if (STATIC_EXT.has(ext)) return true;
  if (/^\/(favicon|manifest)/i.test(p.pathname)) return true;
  if (p.pathname.startsWith("/assets/")) return true;
  return false;
}

// local filesystem path (under STATIC) for a first-party URL — namespaced by host so
// multiple assetHosts don't collide.
function localFsPath(u) {
  const p = new URL(u);
  let rel = decodeURIComponent(p.pathname).replace(/^\/+/, "");
  if (rel === "" || rel.endsWith("/")) rel += "index.html";
  return path.join(STATIC, p.host, rel);
}
// reference path relative to STATIC root (posix) — includes host segment.
function staticRel(u) {
  const p = new URL(u);
  return p.host + "/" + decodeURIComponent(p.pathname).replace(/^\/+/, "");
}

function download(u, depth = 0) {
  return new Promise((resolve_) => {
    if (depth > 6) return resolve_({ ok: false, err: "too many redirects", u });
    const mod = u.startsWith("http://") ? http : https;
    const req = mod.get(u, { headers: { "User-Agent": "Mozilla/5.0 (Reliquary clone)" } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        let next; try { next = new URL(res.headers.location, u).href; } catch { return resolve_({ ok: false, err: "bad redirect", u }); }
        return resolve_(download(next, depth + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return resolve_({ ok: false, status: res.statusCode, u }); }
      const chunks = [];
      res.on("data", (d) => chunks.push(d));
      res.on("end", () => resolve_({ ok: true, status: 200, u, buf: Buffer.concat(chunks),
        type: res.headers["content-type"] || "" }));
    });
    req.on("error", (e) => resolve_({ ok: false, err: e.message, u }));
    req.setTimeout(45000, () => { req.destroy(); resolve_({ ok: false, err: "timeout", u }); });
  });
}

async function pool(items, n, fn) {
  const out = []; let i = 0;
  const workers = Array.from({ length: n }, async () => {
    while (i < items.length) { const idx = i++; out[idx] = await fn(items[idx], idx); }
  });
  await Promise.all(workers);
  return out;
}

const isCss = (u) => u.toLowerCase().split(/[?#]/)[0].endsWith(".css");

// ---- collect first-party asset URLs from HTML ----
const htmlFiles = fs.readdirSync(CAP).filter(f => f.endsWith(".html") && fs.statSync(path.join(CAP, f)).isFile());
if (!htmlFiles.length) {
  console.error(`\n[localize] No *.html files found directly in ${CAP}.\n` +
    `Capture pages there first (Phase 1).\n`);
  process.exit(1);
}
const assetUrls = new Set();
function collectFromHtml(html) {
  let m;
  const re = /(?:src|href)=["']([^"']+)["']/gi;
  while ((m = re.exec(html))) {
    const raw = m[1];
    if (raw.startsWith("data:") || raw.startsWith("#") || raw.startsWith("blob:")) continue;
    let abs; try { abs = new URL(raw, ORIGIN).href; } catch { continue; }
    if (isLocalizable(abs)) assetUrls.add(abs.split("#")[0]);
  }
  // inline style url(...) too
  const ure = /url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi;
  while ((m = ure.exec(html))) {
    const raw = m[2];
    if (raw.startsWith("data:")) continue;
    let abs; try { abs = new URL(raw, ORIGIN).href; } catch { continue; }
    if (isLocalizable(abs)) assetUrls.add(abs.split("#")[0]);
  }
}
for (const f of htmlFiles) collectFromHtml(fs.readFileSync(path.join(CAP, f), "utf8"));

// ---- download HTML assets, then recurse into CSS url()/@import ----
const downloaded = new Map(); // url -> {ok, fsPath} | {ok:false,...}
async function fetchAll(urls) {
  const fresh = [...urls].filter(u => !downloaded.has(u));
  if (!fresh.length) return;
  const res = await pool(fresh, 8, download);
  const cssToScan = [];
  for (const r of res) {
    if (r.ok) {
      const fp = localFsPath(r.u);
      fs.mkdirSync(path.dirname(fp), { recursive: true });
      fs.writeFileSync(fp, r.buf);
      downloaded.set(r.u, { ok: true, fsPath: fp });
      if (isCss(r.u)) cssToScan.push(r.u);
    } else {
      downloaded.set(r.u, { ok: false, status: r.status, err: r.err });
    }
  }
  const newAssets = new Set();
  for (const cssUrl of cssToScan) {
    const css = fs.readFileSync(localFsPath(cssUrl), "utf8");
    const found = [];
    css.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, q, ref) => { found.push(ref); return full; });
    css.replace(/@import\s+(?:url\(\s*)?(['"])([^'"]+)\1/gi, (full, q, ref) => { found.push(ref); return full; });
    for (const ref of found) {
      if (ref.startsWith("data:")) continue;
      let abs; try { abs = new URL(ref, cssUrl).href; } catch { continue; }
      if (isLocalizable(abs)) newAssets.add(abs.split("#")[0]);
    }
  }
  if (newAssets.size) await fetchAll(newAssets);
}

// ---- rewrite a CSS file's url()/@import to local-relative ----
function rewriteCss(cssUrl) {
  const fp = localFsPath(cssUrl);
  if (!fs.existsSync(fp)) return;
  let css = fs.readFileSync(fp, "utf8");
  const rewriteRef = (ref) => {
    if (ref.startsWith("data:")) return null;
    let abs; try { abs = new URL(ref, cssUrl).href; } catch { return null; }
    const got = downloaded.get(abs.split("#")[0]);
    if (!got || !got.ok) return null;
    return path.posix.relative(path.posix.dirname(staticRel(cssUrl)), staticRel(abs.split("#")[0]));
  };
  css = css.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, q, ref) => {
    const rel = rewriteRef(ref); return rel ? `url(${q}${rel}${q})` : full;
  });
  css = css.replace(/@import\s+(['"])([^'"]+)\1/gi, (full, q, ref) => {
    const rel = rewriteRef(ref); return rel ? `@import ${q}${rel}${q}` : full;
  });
  fs.writeFileSync(fp, css, "utf8");
}

(async () => {
  fs.mkdirSync(PAGES, { recursive: true });
  fs.mkdirSync(STATIC, { recursive: true });

  console.log("[localize] first-party hosts:", [...HOSTS].join(", "));
  console.log("[localize] first-party static assets found in HTML:", assetUrls.size);
  await fetchAll(assetUrls);

  for (const u of downloaded.keys()) {
    if (downloaded.get(u).ok && isCss(u)) rewriteCss(u);
  }

  const okCount = [...downloaded.values()].filter(v => v.ok).length;
  const failed = [...downloaded.entries()].filter(([, v]) => !v.ok);

  // ---- rewrite each HTML page ----
  let totalRefRewrites = 0;
  for (const f of htmlFiles) {
    let html = fs.readFileSync(path.join(CAP, f), "utf8");
    for (const u of downloaded.keys()) {
      if (!downloaded.get(u).ok) continue;
      const relFromPage = "../static/" + staticRel(u);
      const url = new URL(u);
      const pathOnly = url.pathname; // root-relative form
      // absolute, origin+path (each host), and bare root-relative
      const variants = [u, url.origin + pathOnly, pathOnly];
      for (const variant of variants) {
        if (variant && html.includes(variant)) {
          html = html.split(variant).join(relFromPage);
          totalRefRewrites++;
        }
      }
    }
    // neutralize ALL <script ...src=...> (incl. SPA/React boot) so the snapshot stays put
    html = html.replace(/<script\b([^>]*?)\ssrc=/gi, '<script$1 data-clone-disabled type="text/plain" data-src=');
    fs.writeFileSync(path.join(PAGES, f), html, "utf8");
  }

  console.log("[localize] downloaded OK:", okCount, "| failed:", failed.length);
  if (failed.length) {
    console.log("[localize] failed assets (first 40):");
    failed.slice(0, 40).forEach(([u, v]) => console.log("   ", v.status || v.err, u));
  }
  console.log("[localize] HTML reference-rewrites applied:", totalRefRewrites);
  console.log("[localize] pages written to:", PAGES);
  console.log("[localize] assets written under:", STATIC);
})();
