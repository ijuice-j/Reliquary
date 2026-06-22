// capture-computed.js — emit the Phase 2b computed-style recipe.
//
// This script DOES NOT drive a browser. It prints (to stdout AND a .md file) the
// agent-browser recipe plus a SELF-CONTAINED `eval` snippet the operator pastes into the
// LIVE captured session. That snippet runs getComputedStyle over representative selectors
// per role × state × theme and returns RESOLVED values (real rgb()/px — fixes oklch /
// color-mix / var() chains, and is the only token source on utility / css-in-js / inline /
// shadow-dom targets). The operator saves the snippet's JSON output to:
//   <captureDir>/computed-tokens.json
//
// INPUTS
//   config (argv[2] || ./run.config.json): captureDir, themeSelectors, themeOutputMap,
//     captureMode (informational)
//   files (optional): <captureDir>/classification.json (from classify-target.js) — drives
//     the "is this mandatory?" note and theme list.
//
// OUTPUTS
//   <captureDir>/capture-computed.recipe.md   — the recipe + the eval snippet
//   prints the same recipe to stdout

const fs = require("fs");
const path = require("path");
const { loadConfig, require_ } = require("./lib/config");

const { cfg, resolve } = loadConfig();
const CAP = resolve(require_(cfg, "captureDir", "Where captures + computed-tokens.json live."));
fs.mkdirSync(CAP, { recursive: true });

// classification (optional) — informs mandatory-ness + theme list
let classification = null;
const clsPath = path.join(CAP, "classification.json");
if (fs.existsSync(clsPath)) {
  try { classification = JSON.parse(fs.readFileSync(clsPath, "utf8")); } catch { /* tolerate */ }
}

// themes to sweep: derive from themeOutputMap keys, else themeSelectors, else light/dark
let themes;
if (cfg.themeOutputMap && typeof cfg.themeOutputMap === "object") {
  themes = Object.entries(cfg.themeOutputMap).map(([name, selector]) => ({ name, selector }));
} else if (Array.isArray(cfg.themeSelectors)) {
  themes = cfg.themeSelectors.map((selector, i) => ({ name: selector === ":root" ? "light" : `theme${i}`, selector }));
} else {
  themes = [{ name: "light", selector: ":root" }, { name: "dark", selector: ".dark" }];
}

const mandatory = classification ? classification.computedStyleMandatory : true;
const route = classification ? classification.route : (cfg.captureMode && cfg.captureMode !== "auto" ? cfg.captureMode : "unknown");

// The eval snippet is emitted as a STRING (never executed here). It is self-contained:
// no imports, pure DOM, returns a JSON-serializable object. The operator runs it inside
// agent-browser `eval` per theme (after applying that theme), or once with auto-theme
// switching if the app exposes a toggle. ROLE×STATE selectors are intentionally generic
// and overridable — edit the ROLES map for the target before running.
const EVAL_SNIPPET = String.raw`(() => {
  // ---- Phase 2b computed-style probe (paste into agent-browser eval on the LIVE page) ----
  // Representative role -> candidate selectors (first match per page wins). EDIT for the
  // target if its controls live behind different selectors / are shadow-encapsulated.
  const ROLES = {
    button:        ['button:not([disabled])', '[role="button"]', '.btn', 'a.button'],
    buttonPrimary: ['button.primary', '[data-variant="primary"]', '.btn-primary', 'button[type="submit"]'],
    input:         ['input:not([type=checkbox]):not([type=radio]):not([type=hidden])', 'textarea', '[role="textbox"]'],
    select:        ['select', '[role="combobox"]'],
    link:          ['a[href]'],
    heading1:      ['h1'],
    heading2:      ['h2'],
    heading3:      ['h3'],
    body:          ['p', 'main', 'article', 'body'],
    label:         ['label'],
    card:          ['[class*="card"]', 'article', 'section'],
    surface:       ['main', '[role="main"]', 'body'],
    badge:         ['[class*="badge"]', '[class*="tag"]', '[class*="pill"]'],
    navItem:       ['nav a', '[role="navigation"] a', 'aside a'],
    code:          ['code', 'pre'],
  };
  // Properties to resolve (computed -> resolved rgb()/px). Extend as needed.
  const PROPS = [
    'color','background-color','background-image','border-color','border-top-color',
    'border-width','border-top-width','border-radius','border-top-left-radius',
    'box-shadow','outline-color','outline-width','outline-offset',
    'font-family','font-size','font-weight','line-height','letter-spacing','text-transform',
    'padding-top','padding-right','padding-bottom','padding-left',
    'height','min-height','width','min-width','gap','column-gap','row-gap',
    'opacity','fill','stroke','transition-duration','transition-timing-function','transition-property',
    'accent-color','text-decoration-color'
  ];
  // States to synthesize by forcing pseudo-classes is not possible via getComputedStyle;
  // instead we read :hover/:focus by toggling where the app allows, and ALWAYS capture the
  // resting state. For hover/focus/active/disabled, capture by interacting then re-running
  // with the desired STATE label (see recipe). 'default' is the resting state.
  const STATE = (typeof window !== 'undefined' && window.__DS_STATE__) || 'default';
  const THEME = (typeof window !== 'undefined' && window.__DS_THEME__) || 'unknown';

  const read = (el) => {
    const cs = getComputedStyle(el);
    const o = {};
    for (const p of PROPS) { const v = cs.getPropertyValue(p); if (v && v.trim()) o[p] = v.trim(); }
    return o;
  };
  // Pierce open shadow roots when looking for a role's element.
  const queryDeep = (sel, root = document) => {
    const direct = root.querySelector(sel);
    if (direct) return direct;
    const hosts = root.querySelectorAll('*');
    for (const h of hosts) { if (h.shadowRoot) { const f = queryDeep(sel, h.shadowRoot); if (f) return f; } }
    return null;
  };

  const out = { theme: THEME, state: STATE, url: location.href, capturedAt: new Date().toISOString(), roles: {} };
  for (const [role, sels] of Object.entries(ROLES)) {
    let el = null, used = null;
    for (const s of sels) { el = queryDeep(s); if (el) { used = s; break; } }
    out.roles[role] = el ? { selector: used, computed: read(el) } : { selector: null, computed: null, note: 'no element matched on this page' };
  }
  // resolved CSS custom properties on :root (token layer, post-resolution)
  try {
    const rootCS = getComputedStyle(document.documentElement);
    const vars = {};
    for (let i = 0; i < rootCS.length; i++) { const p = rootCS[i]; if (p.startsWith('--')) vars[p] = rootCS.getPropertyValue(p).trim(); }
    out.rootVars = vars;
  } catch (e) { out.rootVars = {}; }
  return JSON.stringify(out);
})()`;

const themeList = themes.map(t => `  - ${t.name} → apply via \`${t.selector}\``).join("\n");

const recipe = `# Phase 2b — Computed-style pass (agent-browser recipe)

> Route for this target: **${route}**${classification ? "" : " (no classification.json found — run classify-target.js first)"}
> Computed-style pass is **${mandatory ? "MANDATORY (primary token source)" : "RECOMMENDED (raw CSS is primary; this resolves oklch/color-mix/var() chains)"}**.

This pass reads \`getComputedStyle\` on real, rendered elements per **role × state × theme** and
returns **resolved** values (real \`rgb()\`/\`px\`). It is the universal ground truth — it works
even when there are no named tokens (utility / css-in-js / inline / shadow-dom targets).

## You run this — the script does not drive the browser

1. Open the LIVE captured session (the same one used in Phase 1):
   \`agent-browser open <targetUrl>\` → wait for the app to settle (\`waitFor\` the main content).
2. For EACH theme below, switch the app into that theme, then for EACH state, run the eval
   snippet and append its JSON to an array. Save the final array to
   **\`${path.join(CAP, "computed-tokens.json")}\`**.

### Themes to sweep
${themeList}

To switch theme, prefer the app's own toggle. If none, set it directly before the eval, e.g.:
\`\`\`js
// light:  document.documentElement.classList.remove('dark'); document.documentElement.setAttribute('data-theme','light');
// dark:   document.documentElement.classList.add('dark');    document.documentElement.setAttribute('data-theme','dark');
window.__DS_THEME__ = 'dark';   // label that ends up in the JSON
\`\`\`

### States to sweep (per theme)
- \`default\` — resting state (run the snippet as-is).
- \`hover\` / \`focus\` / \`active\` — interact first (move pointer / focus / press via
  \`firecrawl_interact\` or agent-browser), set \`window.__DS_STATE__='hover'\`, then eval.
- \`disabled\` — point ROLES at a disabled instance if the page has one.

> getComputedStyle cannot synthesize \`:hover\`/\`:focus\` — you must put the element INTO the
> state (real interaction), label it via \`window.__DS_STATE__\`, then read. The snippet always
> captures the resting computed values; the label records which state you forced.

### The eval snippet (self-contained — paste verbatim)

Edit the \`ROLES\` map first if the target's controls use different selectors or live in
shadow roots (the snippet already pierces OPEN shadow roots via \`queryDeep\`).

\`\`\`js
${EVAL_SNIPPET}
\`\`\`

## Expected output shape (\`computed-tokens.json\`)

An array of probe results — one per (theme × state) eval:

\`\`\`json
[
  {
    "theme": "light",
    "state": "default",
    "url": "...",
    "capturedAt": "...",
    "roles": {
      "button":        { "selector": "button:not([disabled])", "computed": { "color": "rgb(...)", "background-color": "rgb(...)", "...": "..." } },
      "buttonPrimary": { "selector": "...", "computed": { "...": "..." } },
      "input":         { "selector": "...", "computed": { "...": "..." } }
    },
    "rootVars": { "--color-x": "rgb(...)" }
  }
]
\`\`\`

Downstream (\`gen-tokens.js\` / \`facts.json\`) reads these RESOLVED values as the primary
token source when the route is not \`token-driven\`. Stamp each value provenance =
\`OBSERVED(computed)\`.
`;

const outPath = path.join(CAP, "capture-computed.recipe.md");
fs.writeFileSync(outPath, recipe, "utf8");

console.log(recipe);
console.error("\n[capture-computed] recipe written to: " + outPath);
console.error("[capture-computed] route=" + route + " | computed-style pass " + (mandatory ? "MANDATORY" : "recommended") +
  " | themes: " + themes.map(t => t.name).join(", "));
console.error("[capture-computed] operator: run the eval per theme×state in the live session, save results to " + path.join(CAP, "computed-tokens.json"));
