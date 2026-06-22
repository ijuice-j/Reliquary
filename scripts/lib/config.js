// Shared config loader for the reliquary scripts.
//
// EVERY script reads run.config.json (see config/run.config.example.json) — nothing is
// hardcoded to a single target. Scripts call:
//   const { cfg, cfgDir, resolve } = loadConfig();
// where the config path comes from process.argv[2] || './run.config.json'.
//
// API:
//   loadConfig(argv?)         -> { cfg, cfgPath, cfgDir, resolve }
//   resolve(p)                -> path resolved relative to the config file's dir (or cwd
//                                if the config lives in cwd / no dir). Absolute paths pass
//                                through untouched.
//   require_(cfg, key, hint)  -> value or throws a clear "missing field" error
//   hostsOf(cfg)              -> normalized assetHosts array (host-only, lowercased)
//
// All helpers are dependency-free (Node built-ins only).

const fs = require("fs");
const path = require("path");

function loadConfig(argv) {
  const arg = (argv || process.argv)[2] || "./run.config.json";
  const cfgPath = path.resolve(process.cwd(), arg);
  if (!fs.existsSync(cfgPath)) {
    fail(
      `Config file not found: ${cfgPath}\n` +
      `Pass the path as the first arg, or create ./run.config.json from ` +
      `config/run.config.example.json.`
    );
  }
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  } catch (e) {
    fail(`Could not parse config JSON at ${cfgPath}: ${e.message}`);
  }
  const cfgDir = path.dirname(cfgPath);
  const resolve = (p) => {
    if (!p) return p;
    if (path.isAbsolute(p)) return p;
    return path.resolve(cfgDir, p);
  };
  return { cfg, cfgPath, cfgDir, resolve };
}

function require_(cfg, key, hint) {
  const v = key.split(".").reduce((o, k) => (o == null ? o : o[k]), cfg);
  if (v == null || (typeof v === "string" && v.trim() === "")) {
    fail(`Missing required config field "${key}".` + (hint ? ` ${hint}` : ""));
  }
  return v;
}

// Normalize assetHosts to bare hosts (strip scheme/path), lowercase, de-duplicated.
function hostsOf(cfg) {
  const raw = Array.isArray(cfg.assetHosts) ? cfg.assetHosts : [];
  const out = new Set();
  for (const h of raw) {
    if (!h) continue;
    let host = String(h).trim().toLowerCase();
    host = host.replace(/^[a-z]+:\/\//, "").replace(/\/.*$/, "").replace(/:\d+$/, "");
    if (host) out.add(host);
  }
  // Always include the targetUrl host if present.
  if (cfg.targetUrl) {
    try { out.add(new URL(cfg.targetUrl).host.toLowerCase()); } catch { /* ignore */ }
  }
  return [...out];
}

function fail(msg) {
  console.error("\n[config] " + msg + "\n");
  process.exit(1);
}

module.exports = { loadConfig, require_, hostsOf, fail };
