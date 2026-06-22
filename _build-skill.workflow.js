export const meta = {
  name: 'build-reliquary-skill',
  description: 'Generalize the proven extractor scripts into config-driven, target-agnostic tooling for the reliquary skill, and author the new keystone helpers + workflow templates',
  phases: [
    { title: 'Author', detail: '5 agents author config-driven scripts + workflow templates (disjoint file sets)' },
    { title: 'Verify', detail: 'node --check each, no hardcoded target, config-driven' },
  ],
}

const ROOT = 'G:/Projects/Reliquary'
const ORIG_CAP = 'G:/hesoyam/web-scraps/Render/dashboard/_captures'   // localize.js, extract-tokens.js, analyze-*, probe-css originals
const ORIG_BUILD = 'G:/hesoyam/apps/vice/design-system/_build'        // extract-usage, gen-tokens, gen-explorer, verify-refs, scope-components, *-workflow originals

const SHARED = `
We are building a reusable Claude skill, "reliquary", that extracts a complete design system
from ANY target website. It was proven once on Render's dashboard with HARDCODED scripts; your job is to
produce GENERALIZED, CONFIG-DRIVEN versions in ${ROOT}/scripts (and ${ROOT}/workflows).

READ FIRST (your contracts):
- ${ROOT}/SKILL.md            — the phase DAG, gates, and what each script must do
- ${ROOT}/config/run.config.example.json — THE config contract (every field). Scripts read config from
  process.argv[2] || './run.config.json'. NOTHING may be hardcoded to the Render target.
- ${ROOT}/scripts/lib/css-parse.js — the shared, at-rule-aware CSS walker. USE IT for any CSS parsing
  (walkRules / parseDeclarations / collectVarSelectors / fontFaces / classDeclMap). Do NOT write a flat
  /([^{}]+){([^{}]*)}/ regex parser — it shatters on nested @media/@container/@layer.

ORIGINAL (hardcoded, WORKING) scripts to generalize — read them, keep the proven logic, parameterize:
- ${ORIG_CAP}/localize.js, ${ORIG_CAP}/extract-tokens.js, ${ORIG_CAP}/analyze-assets.js, ${ORIG_CAP}/probe-css.js
- ${ORIG_BUILD}/extract-usage.js, gen-tokens.js, gen-explorer.js, verify-refs.js, scope-components.js
- ${ORIG_BUILD}/build-workflow.js, usage-workflow.js, usage-fix-workflow.js (workflow templates)

RULES:
- Read config via: const cfg = JSON.parse(fs.readFileSync(process.argv[2] || 'run.config.json','utf8'))
  Use cfg.targetUrl/label/captureDir/outDir/assetHosts/skipPaths/themeSelectors/framework/scopeClass/
  namingStrategy/fontRoleMap/usageMode etc. Provide sane fallbacks; fail with a clear message if a
  required field is missing. Resolve paths relative to the config file's dir or cwd.
- Dependency-free Node (built-ins only) + the css-parse lib. No npm installs.
- Be robust when inputs are absent (e.g. no captures yet) — exit with a helpful message, don't crash.
- Each script must pass \`node --check\`. Add a top comment: purpose, inputs (config keys + files),
  outputs. Keep the determinism principle: emit DATA (json/css); never hand-write values.
- Your FINAL RETURN = the list of files you wrote + one line each on what it does.
`

phase('Author')
const jobs = [
  { label: 'capture-ip', brief: `Author these in ${ROOT}/scripts/:
  - localize.js — generalize ${ORIG_CAP}/localize.js: download+rewrite first-party assets (assetHosts/skipPaths from cfg) → offline clone in cfg.captureDir; recurse CSS url()/@import; neutralize app JS boot.
  - classify-target.js — NEW: read representative captured HTML in cfg.captureDir; score target as token-driven | utility-compiled | css-in-js | inline | shadow-dom | mixed from signals (custom-property count, semantic-vs-hashed class ratio, runtime <style>, theme/prefers-color-scheme blocks); write cfg.captureDir/classification.json and print the recommended route + whether the computed-style pass is mandatory.
  - capture-computed.js — NEW: emit (to stdout / a .md) the agent-browser recipe + a self-contained eval snippet that runs getComputedStyle over representative selectors per role×state×theme and returns resolved values → computed-tokens.json. (This is a helper the operator runs inside the live session; it does not itself drive the browser.)
  - classify-fonts.js — NEW: read _fonts.json; list families+src; flag likely-commercial / hosted (typekit/fontawesome/use.*) as DO-NOT-BUNDLE; emit an open-alternative role map seeded from cfg.fontRoleMap. No latent foundry/price claims — only what's in the data + the host of the src URL.` },

  { label: 'extract', brief: `Author in ${ROOT}/scripts/:
  - extract-tokens.js — generalize ${ORIG_CAP}/extract-tokens.js using lib/css-parse: read the captured/localized CSS (from cfg.captureDir); AUTO-DETECT theme roots when cfg.themeSelectors==='auto' (use collectVarSelectors + recognize .theme.*, [data-theme], .dark, prefers-color-scheme @media blocks via walkRules atChain) else use the explicit list; emit _tokens-merged.json {token:{theme:value}}, _fonts.json, _classes.json, _token-groups.json into cfg.captureDir. Handle the case of FEW/zero custom props (non-token-driven) by writing an empty-but-valid file + a clear warning to lean on computed-tokens.json.
  - gen-tokens.js — generalize ${ORIG_BUILD}/gen-tokens.js: read _tokens-merged.json (+ computed-tokens.json if present) and _classes.json; emit cfg.outDir/tokens/colors.css (themes mapped via cfg.themeOutputMap), tokens/typography.css (type classes; font-family → role tokens via cfg.fontRoleMap), tokens.json. Respect cfg.namingStrategy (preserve|prefix|remap) and cfg.tokenPrefix.` },

  { label: 'mine', brief: `Author in ${ROOT}/scripts/:
  - extract-usage.js — generalize ${ORIG_BUILD}/extract-usage.js: scan captured HTML (cfg.captureDir) for type-class→tag, REAL control heights (exclude square w-N h-N icon/avatar boxes even on <button>), button height↔type pair, variant frequency, icon sizes, radius, spacing, per-page counts. SUBTRACT the SPA shell: compute cross-page intersection of repeated elements and report de-duplicated counts. Emit notObserved[] for n=0 components. Output usage-data.json in cfg.captureDir. Make the utility allowlists configurable / framework-aware (don't hardcode Tailwind h-(8|10|12)).
  - extract-motion.js, extract-breakpoints.js, extract-icons.js, extract-charts.js — NEW, using lib/css-parse: motion (transitions/@keyframes/durations/easings), breakpoints (min-width AND width>= range + @container), icons (dedupe inline SVG by path hash; count sizes), charts (chart-* token family). Each emits a JSON into cfg.captureDir.
  - facts.js — NEW: merge usage-data.json + _tokens-merged.json (+ motion/breakpoints/icons/charts) into a single deterministic facts.json — the ONLY facts any authoring/verify prompt is allowed to see.` },

  { label: 'gen-verify', brief: `Author in ${ROOT}/scripts/:
  - gen-explorer.js — generalize ${ORIG_BUILD}/gen-explorer.js: tokens.json → self-contained explorer.html (all swatches by family + light/dark/HC toggle, type scale, spacing/radius/shadow/z) into cfg.outDir/preview.
  - verify-refs.js — generalize ${ORIG_BUILD}/verify-refs.js: scan all var() refs vs defined names across cfg.outDir; report hard-broken (no def, no fallback); confirm all themes present; report z-token definition sources. Config-driven allowlist for host-provided vars.
  - scope-components.js — generalize ${ORIG_BUILD}/scope-components.js: prefix component recipe selectors under cfg.scopeClass (the proven brace-state-machine), leaving :root/@keyframes/nested rules alone.
  - doc-lint.js — NEW: lint cfg.outDir docs: every cited token exists in tokens.json; every numeric count cited matches facts.json; every relative link resolves; any raw hex in a .md not present in tokens.json fails; every guideline rule must carry a provenance tag (OBSERVED/DERIVED/PRESCRIPTIVE). Exit non-zero on failure with a punch list.` },

  { label: 'workflows', brief: `Author in ${ROOT}/workflows/ — generalize the three orchestration templates (they run under the Workflow tool's agent()/parallel()/phase() runtime; keep that DSL; read args = the run config). Base them on ${ORIG_BUILD}/build-workflow.js, usage-workflow.js, usage-fix-workflow.js but parameterized (no Render facts; read paths from the passed config/args; framework adapter via cfg.framework):
  - build-system.workflow.js — foundations docs + re-authored component recipes + framework bridge + preview (fan-out → assemble → preview → verify gate).
  - usage-guidelines.workflow.js — when-to-use rules from facts.json; SEPARATE authoring vs verify prompts (verify sees ONLY facts.json + tokens.json + docs); per-rule provenance tags; cheat-sheet hub.
  - verify-remediate.workflow.js — GENERIC verify → punch-list → fix (disjoint file sets) → re-verify loop (replaces the one-off usage-fix-workflow); takes the verify focus + target docs from args.
  Use a literal meta = {...} block in each. These are TEMPLATES — they may reference cfg fields and the scripts above.` },
]
const authored = await parallel(jobs.map(j => () => agent(`${SHARED}\nTASK:\n${j.brief}`, { label: j.label, phase: 'Author' })))
log(`Author: ${authored.filter(Boolean).length}/${jobs.length} agents done.`)

phase('Verify')
const V = {
  type: 'object', additionalProperties: false,
  required: ['filesFound', 'syntaxFailures', 'hardcodes', 'notConfigDriven', 'summary'],
  properties: {
    filesFound: { type: 'array', items: { type: 'string' } },
    syntaxFailures: { type: 'array', items: { type: 'string' }, description: 'scripts that fail `node --check`, with the error' },
    hardcodes: { type: 'array', items: { type: 'string' }, description: 'files containing Render-specific literals (render.com, dashboard.render, tea-d8mnrh, Roobert, .vds literal, the 1U5eVeL3 hash, etc.)' },
    notConfigDriven: { type: 'array', items: { type: 'string' }, description: 'scripts that do NOT read run.config (argv[2]||run.config.json)' },
    summary: { type: 'string' },
  },
}
const verdict = await agent(`${SHARED}
TASK: VERIFY the generated tooling. Use Bash + Read.
1) List ${ROOT}/scripts/*.js and ${ROOT}/workflows/*.js (filesFound).
2) Run \`node --check\` on each script (the .workflow.js use the Workflow DSL so a plain node --check may
   error on top-level await — for those, only syntax-sanity-check structurally, don't fail them for await).
   Report real syntax errors (syntaxFailures).
3) Grep each for Render-specific hardcodes (render.com, dashboard.render, tea-d8mnrh67r5hc73a179ug, Roobert,
   "Neue Montreal", a literal ".vds", index-1U5eVeL3) → hardcodes[].
4) Confirm each non-workflow script reads run.config (process.argv[2] || run.config.json) → notConfigDriven[].
Return the structured verdict (empty arrays = clean).`, { label: 'verify-skill', phase: 'Verify', schema: V })

return { authored: authored.filter(Boolean).length, verdict }
