// =============================================================================
// build-system.workflow.js — Phase 4 (BUILD) orchestration template
// Part of the reliquary skill. Runs under the Workflow tool's DSL
// (agent() / parallel() / phase() / log() ; top-level await). Launch with the
// Workflow runner, NOT plain node — `node --check` will flag the top-level await.
//
// PURPOSE: fan out agents to author the FOUNDATIONS docs + RE-AUTHORED component
// recipes + the framework bridge (per cfg.framework) + a preview gallery, then
// gate on an adversarial verify. Tokens are already generated deterministically
// (gen-tokens.js → tokens/colors.css, tokens/typography.css, tokens.json); this
// workflow authors PROSE + clean recipes that reference the token vars — it never
// hand-writes hex/values.
//
// INPUTS (args = the run config, see config/run.config.example.json):
//   cfg.label, cfg.targetUrl, cfg.outDir, cfg.captureDir, cfg.framework,
//   cfg.scopeClass, cfg.namingStrategy, cfg.tokenPrefix, cfg.themeOutputMap,
//   cfg.fontRoleMap, cfg.usageMode
//   Files (must already exist from EXTRACT/MINE): {outDir}/tokens/colors.css,
//   typography.css, spacing.css, elevation.css, motion.css; {outDir}/tokens.json;
//   {captureDir}/_classes.json, _fonts.json, facts.json, classification.json,
//   the captured *.html pages.
//
// OUTPUTS (written by sub-agents under cfg.outDir):
//   foundations/{colors,typography,spacing-layout,elevation-motion,fonts,
//   iconography}.md ; components/*.{md,css} ; tokens/index.css (framework bridge);
//   components.css ; index.css ; README.md ; preview/index.html
//   Plus the structured verify verdict (the BUILD gate) as the return value.
// =============================================================================

export const meta = {
  name: 'reliquary--build',
  description:
    'Author foundations docs + re-authored component recipes + framework bridge + preview gallery for the extracted design system, from deterministically-generated tokens, then gate on an adversarial verify. Config-driven (run.config.json); no target hardcoded.',
  phases: [
    { title: 'Foundations', detail: 'colors, typography, spacing/layout, elevation/motion, fonts, iconography docs (values come from tokens/*.css + facts.json)' },
    { title: 'Components', detail: 'buttons, forms, menus, tabs, navigation, badges/status, feedback/overlays, data-display — md + css recipes each, scoped to cfg.scopeClass' },
    { title: 'Assemble', detail: 'tokens/index.css framework bridge (per cfg.framework), components.css, index.css, README adoption guide' },
    { title: 'Preview', detail: 'self-contained gallery exercising every token + recipe in every theme from cfg.themeOutputMap' },
    { title: 'Verify', detail: 'adversarial completeness + broken-var-ref + theme-parity + framework-bridge check → BUILD gate' },
  ],
}

// --------------------------------------------------------------------------
// Config: args ARE the run config (threaded by the runner). Fall back to
// reading run.config.json from cwd so the template also runs standalone.
// --------------------------------------------------------------------------
function loadConfig() {
  // The runner may hand `args` through as a JSON *string* rather than an object.
  // Treating that as "no config" silently drops a perfectly good config and aborts
  // with a misleading "missing outDir/captureDir" — so parse it.
  let cfg = typeof args === 'string'
    ? (() => { try { return JSON.parse(args) } catch (_) { return {} } })()
    : ((typeof args === 'object' && args) || {})
  if (!cfg.outDir || !cfg.targetUrl) {
    try {
      const fs = require('fs')
      const p = (cfg && cfg.configPath) || process.env.RUN_CONFIG || 'run.config.json'
      cfg = { ...JSON.parse(fs.readFileSync(p, 'utf8')), ...cfg }
    } catch (_) { /* fall through to fallbacks/validation */ }
  }
  return cfg
}
const cfg = loadConfig()

const REQUIRED = ['outDir', 'captureDir']
const missing = REQUIRED.filter(k => !cfg[k])
if (missing.length) {
  log(`build-system: missing required config field(s): ${missing.join(', ')}. ` +
      `Pass the run config as args or place run.config.json in cwd. Aborting.`)
  return { aborted: true, missing }
}

// Normalize + defaults
const OUT = String(cfg.outDir).replace(/[\\/]+$/, '')
const CAP = String(cfg.captureDir).replace(/[\\/]+$/, '')
const LABEL = cfg.label || 'the target'
const TARGET = cfg.targetUrl || '(target url not set)'
const FRAMEWORK = cfg.framework || 'tokens-only'
const SCOPE = cfg.scopeClass || 'ds'
const NAMING = cfg.namingStrategy || 'preserve'
const PREFIX = cfg.tokenPrefix || ''
const USAGE_MODE = cfg.usageMode || 'internal'
const THEME_MAP = cfg.themeOutputMap || { light: ':root', dark: '.dark' }
const THEME_SELECTORS = Object.values(THEME_MAP)
const FONT_ROLES = cfg.fontRoleMap || {}

// --------------------------------------------------------------------------
// Framework adapter — selects the assemble/bridge strategy + the "Using this
// in <framework>" guidance. Generic across the four supported frameworks.
// --------------------------------------------------------------------------
const FRAMEWORK_ADAPTERS = {
  'tailwind-shadcn': {
    label: 'Tailwind CSS v4 + shadcn/ui',
    bridgeFile: `${OUT}/tokens/index.css`,
    bridge:
      `Add a Tailwind v4 bridge: \`@theme inline { ... }\` that maps the shadcn token names the ` +
      `consumer app already uses (--color-background/-foreground/-card/-popover/-primary/` +
      `-primary-foreground/-secondary/-muted/-muted-foreground/-border/-input/-ring/-destructive ` +
      `and the --color-sidebar* family) onto the CLOSEST extracted token vars (read tokens/colors.css ` +
      `to pick them; never invent values). Also set --font-sans/--font-mono/--font-heading from the role tokens.`,
    using: `map to shadcn/ui components + class-variance-authority variants; icons via lucide-react; dark mode via next-themes .dark class`,
  },
  'plain-css': {
    label: 'plain CSS',
    bridgeFile: `${OUT}/tokens/index.css`,
    bridge:
      `No utility-framework bridge. tokens/index.css simply \`@import\`s the token files in order ` +
      `(colors, typography, spacing, elevation, motion). Document that components are consumed via the ` +
      `re-authored .${SCOPE}-scoped classes directly.`,
    using: `apply the re-authored component classes (scoped under .${SCOPE}) directly in markup; theme by toggling the theme selector class on a root element`,
  },
  'css-modules': {
    label: 'CSS Modules',
    bridgeFile: `${OUT}/tokens/index.css`,
    bridge:
      `tokens/index.css \`@import\`s the token files (these are GLOBAL custom properties, imported once at ` +
      `the app root or via \`:global\`). Component recipes are exposed as composable classes that a ` +
      `*.module.css can \`composes:\` from, or that map to local class names.`,
    using: `import tokens once at the app root; in each *.module.css \`composes:\` the design-system class or reference the var() tokens; theme via a root class`,
  },
  'tokens-only': {
    label: 'tokens-only (no component layer shipped)',
    bridgeFile: `${OUT}/tokens/index.css`,
    bridge:
      `tokens/index.css \`@import\`s the token files only. The component recipes/docs are REFERENCE ` +
      `material; the shipped artifact is the token layer (CSS custom properties + tokens.json). State this clearly.`,
    using: `consume the CSS custom properties (or tokens.json) in whatever component layer the app uses; the recipes document intended usage but are not shipped as-is`,
  },
}
const ADAPTER = FRAMEWORK_ADAPTERS[FRAMEWORK] || FRAMEWORK_ADAPTERS['tokens-only']

// Naming + trade-dress guidance derived from config (shipping ⇒ remap + divergence).
const namingNote =
  NAMING === 'prefix'
    ? `Token names are PREFIXED with "${PREFIX}" — reference the prefixed var() names exactly as they appear in tokens/colors.css.`
    : NAMING === 'remap'
      ? `Token names were REMAPPED (namingStrategy=remap) — use ONLY the names present in tokens/colors.css / tokens.json; do not reintroduce the source's original names.`
      : `Token names are PRESERVED from the source as the token layer — reference them verbatim via var(--name) exactly as defined in tokens/colors.css.`
const shippingNote =
  USAGE_MODE === 'shipping'
    ? `\nTRADE-DRESS (usageMode=shipping): this will ship to end users. Keep names remapped and DO NOT reproduce the source's brand wordmark, logo, or exact accent hue verbatim in docs/preview — refer to the accent generically (e.g. "the brand accent token").`
    : ''

// --------------------------------------------------------------------------
// SHARED prompt — facts only come from the deterministic artifacts; agents
// re-author, never paste the source's compiled CSS, never hand-write values.
// --------------------------------------------------------------------------
const SHARED = `
You are authoring part of a reusable, thoroughly documented DESIGN SYSTEM extracted from ${LABEL} (${TARGET}).
The token VALUES were already mined deterministically — your job is clean docs + re-authored recipes that
REFERENCE those token vars. Never guess or hand-write hex/px/token names; never paste the source's
compiled/minified stylesheet verbatim.

OUTPUT ROOT: ${OUT}/  — write files with the Write tool to absolute paths under this root.

TARGET FRAMEWORK (your output must drop into this): ${ADAPTER.label}.

GROUND-TRUTH SOURCES (READ THESE — values are exact):
- ${OUT}/tokens/colors.css      — value-exact color tokens across themes (selectors: ${THEME_SELECTORS.join(', ')}).
- ${OUT}/tokens/typography.css  — type-scale classes; font-family resolves via the --font-* role tokens.
- ${OUT}/tokens/spacing.css, ${OUT}/tokens/elevation.css, ${OUT}/tokens/motion.css — spacing/radius, shadows/z, durations/easings (if present).
- ${OUT}/tokens.json            — machine map { color:{name:{<theme>:value}}, typography:{className:decls} }.
- ${CAP}/_classes.json          — AUTHORITATIVE class→declaration map (which token drives which property in which state).
- ${CAP}/_fonts.json            — @font-face faces (families + weights + src host) for the fonts doc.
- ${CAP}/facts.json             — the deterministic fact bundle (counts, observed components, motion/breakpoints/icons). Use it for any quantitative claim; do not invent counts.
- ${CAP}/classification.json    — how this target was classified (token-driven | utility-compiled | css-in-js | inline | shadow-dom | mixed). If NOT token-driven, prefer resolved values from computed-tokens.json over raw decls and SAY SO.
- Captured rendered markup for component anatomy: the *.html files in ${CAP} (post-render DOM).

CONVENTIONS:
- ${namingNote}${shippingNote}
- Light/dark/other themes switch automatically via the theme selectors (${THEME_SELECTORS.join(', ')}) — just use the vars; never hardcode a per-theme value.
- Component recipes are SCOPED under .${SCOPE} (a later deterministic step, scope-components.js, enforces this — author them under that root or note the intended scope).
- Preserve the target's real traits exactly as the data shows them (radius, accent, control sizing). Read facts.json / _classes.json for the truth; do not import assumptions from any other design system.

RULES:
- RE-AUTHOR clean, readable, well-commented CSS recipes that reference the token vars (var(--name)). _classes.json gives the exact token-per-property-per-state mapping — transcribe it faithfully into tidy CSS. Do NOT paste the source's compiled CSS.
- Docs (.md) must be practical and exhaustive: anatomy, every variant, sizes, all states, accessibility notes, do/don't, and a "Using this in ${ADAPTER.label}" section (${ADAPTER.using}).
- If a component/family is absent from facts.json's observed set, say it's PRESCRIPTIVE (not observed) rather than fabricating coverage.
- FINAL RETURN VALUE = { filesWritten:[paths], findings:[short], warnings:[short] } as a short summary string — NOT the file contents.
`

// --------------------------------------------------------------------------
// Foundations — generic doc set. Each derives values from tokens/*.css + facts.json.
// --------------------------------------------------------------------------
const foundations = [
  { label: 'colors', file: 'foundations/colors.md', brief:
    `Author the COLOR SYSTEM documentation. Read tokens/colors.css and tokens.json fully and group tokens by family by reading their name prefixes (surfaces/background, text, border/divider, interactive/action/focus, brand accent, and any status/intent families that EXIST in the data — do not invent families). Explain the theme model (selectors ${THEME_SELECTORS.join(', ')}) and any inverted/high-contrast concept the names reveal. Give a compact "core palette" table (token | per-theme values from tokens.json | role). Add usage rules (which token for background vs text vs border) and accessibility/contrast notes. Be exhaustive but organized; every value comes from tokens.json.` },

  { label: 'typography', file: 'foundations/typography.md', brief:
    `Author the TYPOGRAPHY documentation. Read tokens/typography.css fully. Document the full type scale grouped by role (headings, body, interface/label, mono, etc. — group by the actual class-name prefixes present). Include a table (class | font role | size | weight | line-height | letter-spacing | typical use, all from the decls). Explain the --font-heading/--font-sans/--font-mono role stacks and how to swap the active face. Infer typical usage from facts.json's typeByTag (which class sits on which element). Cross-link [fonts.md].` },

  { label: 'spacing-layout', file: 'foundations/spacing-layout.md', brief:
    `Author the SPACING / SIZING / LAYOUT documentation from tokens/spacing.css + facts.json (spacing/control-height/radius/breakpoint mines). Document the spacing scale, control heights (use the REAL control heights from facts.json — exclude square icon/avatar boxes), control padding, gaps, container/page widths, the radius scale (state the default radius the data shows), and the responsive breakpoints (min-width + range/@container as mined). Add a "Using this in ${ADAPTER.label}" note. Every number is from the data; flag DERIVED vs OBSERVED.` },

  { label: 'elevation-motion', file: 'foundations/elevation-motion.md', brief:
    `Author ELEVATION (shadows + z-index) and MOTION from tokens/elevation.css + tokens/motion.css + facts.json (motion mine). Document the shadow scale, the z-index ladder (what sits at each layer, by token name), and motion conventions (durations/easings; reduced-motion). Add a "Using this in ${ADAPTER.label}" note. If a dimension wasn't mined, mark it PRESCRIPTIVE.` },

  { label: 'fonts', file: 'foundations/fonts.md', brief:
    `Author the FONTS documentation with a PROMINENT licensing section. Read ${CAP}/_fonts.json and ${CAP}/classify-fonts output if present. Cover each typeface + its ROLE + weights used, and how the --font-heading/--font-sans/--font-mono role stacks let you swap the primary face. ` +
    `CRITICAL licensing: state which faces are flagged DO-NOT-BUNDLE (commercial/hosted/typekit) per the fonts classification — these were intentionally NOT bundled. Recommend the OPEN-SOURCE alternatives from the fontRoleMap (${JSON.stringify(FONT_ROLES)}) with a mapping table (role | source face | open alternative) and explain exactly how to switch (override the --font-* role tokens) + load via the framework's font mechanism. Do not include font binaries; make NO foundry/price claims beyond what the data + src host show.` },

  { label: 'iconography', file: 'foundations/iconography.md', brief:
    `Author ICONOGRAPHY guidance from facts.json (icon mine: deduped SVGs + sizes) and any *-icon color tokens in _classes.json/tokens. Document the standard icon sizes (from the mined size frequencies), the stroke/fill style observed, coloring via currentColor + the *-icon tokens, and a small mapping of common roles (nav/status/chevron/close/search) to an open icon set. Add a "Using this in ${ADAPTER.label}" sized-icon example. State sizes are OBSERVED from facts.json.` },
]

// --------------------------------------------------------------------------
// Components — generic, framework-agnostic family briefs. Each agent FILTERS
// the relevant token families out of _classes.json/tokens.json itself (it does
// not assume any specific token names), and only documents families that EXIST.
// --------------------------------------------------------------------------
const components = [
  { label: 'buttons', file: 'components/buttons', families: 'button', brief:
    `the BUTTON system. Filter _classes.json/tokens.json for the button token family and its variants (primary/secondary/ghost/compact/icon/etc. — whatever EXISTS). Use facts.json buttonClasses/buttonHeights/btnHeightType for variant frequency + REAL control-height↔type pairing (NOT square icon boxes).` },

  { label: 'forms', file: 'components/forms', families: 'input/textarea/select/checkbox/radio/switch', brief:
    `the FORM CONTROLS system (text input, textarea, select, checkbox, radio, switch). Filter for the input/checkbox/toggle/radio/select token families. Cover every state present (default/hover/focus/placeholder/disabled/readonly/invalid), label+helper+error patterns, sizing. If facts.json shows forms were sparsely observed, mark control coverage PRESCRIPTIVE.` },

  { label: 'menus-dropdowns', file: 'components/menus-dropdowns', families: 'menu/dropdown/popover-menu', brief:
    `MENUS & DROPDOWNS (popover menus, items, separators, switchers). Filter for the menu token family. Cover item states (hover/active/disabled/selected), sections/dividers, keyboard hints, elevation (shadow token) + z (z token).` },

  { label: 'tabs-segmented', file: 'components/tabs-segmented', families: 'tab/segmented', brief:
    `TABS & SEGMENTED CONTROLS. Filter for the tab/segmented token families. Cover the tab bar, active/hover/disabled, the active indicator, segmented control, and overflow behavior.` },

  { label: 'navigation', file: 'components/navigation', families: 'navigation/breadcrumbs/shell/sidebar/header', brief:
    `NAVIGATION: sidebar nav, top header/app shell, breadcrumbs. Filter for the navigation/breadcrumbs/shell token families. Cover sidebar anatomy + states (active/hover), collapsed mode, section grouping, the top header, breadcrumbs, and responsive behavior. Use facts.json page-pattern signals for the shell dimensions.` },

  { label: 'badges-status', file: 'components/badges-status', families: 'badge/status/tag/pill', brief:
    `BADGES & STATUS. Filter for the badge/status token families (these can be large — organize by intent: highlight/success/warning/error/info/neutral, solid vs subtle vs inverted, sizes, dot indicators). If facts.json shows status INTENTS were not exercised in captures, mark the intent guidance PRESCRIPTIVE (not observed) — do not over-claim.` },

  { label: 'feedback-overlays', file: 'components/feedback-overlays', families: 'tooltip/popover/toast/notification/banner/modal/dialog', brief:
    `FEEDBACK & OVERLAYS: tooltip, popover, toast/notification, banner, modal/dialog. Filter for those token families. Cover anatomy + variants + states for each; modal sizes/overlay/scrim; toast/banner intents; tooltip placement; z (z tokens) and subtle shadow.` },

  { label: 'data-display', file: 'components/data-display', families: 'table/card/surface/list/code/logs/ansi/stepper/avatar/progress/skeleton', brief:
    `DATA DISPLAY: tables, cards/panels/surfaces, lists, code & log blocks (incl. any logs/ansi terminal palette token family — if present, give the ANSI color mapping table), steppers, avatars, progress, skeletons. Filter the relevant families; cover table header/row/hover/selected/zebra; card/surface elevation; avatar sizes.` },
]

const componentTask = (c) =>
  `Author ${c.brief}\nInspect the captured *.html in ${CAP} for anatomy. Write TWO files:\n` +
  `1) ${OUT}/${c.file}.md — anatomy; every variant; sizes; ALL states; accessibility; do/don't; "Using this in ${ADAPTER.label}".\n` +
  `2) ${OUT}/${c.file}.css — clean re-authored recipes (base class + variant/size/state classes) scoped under .${SCOPE}, referencing var(--...) tokens only. Preserve the target's real radius/accent/focus-ring as the data shows. Do NOT paste compiled CSS.`

// =============================================================================
// PHASE: Foundations + Components (fan-out)
// =============================================================================
phase('Foundations')
const authoring = [
  ...foundations.map(f => () => agent(`${SHARED}\nTASK: ${f.brief}\nWrite: ${OUT}/${f.file}`, { label: f.label, phase: 'Foundations' })),
  ...components.map(c => () => agent(`${SHARED}\nTASK: ${componentTask(c)}`, { label: c.label, phase: 'Components' })),
]
const authored = await parallel(authoring)
const okAuthored = authored.filter(Boolean).length
log(`Authoring done: ${okAuthored}/${authoring.length} agents succeeded.`)

// =============================================================================
// PHASE: Assemble (framework bridge per cfg.framework)
// =============================================================================
phase('Assemble')
const assembleSummary = await agent(`${SHARED}
TASK: ASSEMBLE the design system into a coherent, importable package + write the README. The token files
(tokens/colors.css, tokens/typography.css, and tokens/spacing.css/elevation.css/motion.css if present) and
the component CSS (components/*.css) now exist — list ${OUT}/tokens and ${OUT}/components to see them.
Write these files:
1) ${ADAPTER.bridgeFile} — \`@import\` the token css files in order (colors, typography, then spacing/elevation/motion if present). FRAMEWORK BRIDGE (${ADAPTER.label}): ${ADAPTER.bridge}
2) ${OUT}/components.css — \`@import\` all components/*.css.
3) ${OUT}/index.css — top-level entry: \`@import "./tokens/index.css"; @import "./components.css";\` (the single file the app imports).
4) ${OUT}/README.md — overview & philosophy (a faithful, ${LABEL}-inspired system; NOT affiliated with ${LABEL}; for design reference/reuse), the folder structure, how to ADOPT in ${ADAPTER.label} (${ADAPTER.using}), theming via the theme selectors (${THEME_SELECTORS.join(', ')}), font swapping (link foundations/fonts.md), and a token-naming primer (namingStrategy=${NAMING}${PREFIX ? `, prefix="${PREFIX}"` : ''}). Be concrete with code snippets.
Return { filesWritten, findings, warnings }.`, { label: 'assemble', phase: 'Assemble' })
log('Assemble done.')

// =============================================================================
// PHASE: Preview (self-contained gallery in every theme)
// =============================================================================
phase('Preview')
const themeToggleNote = THEME_SELECTORS.length > 1
  ? `Include a working theme TOGGLE (small inline <script> only — allowed for a static preview) that switches between the theme selectors (${THEME_SELECTORS.join(', ')}) by toggling the relevant class/attribute on <html>. Default to the first theme (${THEME_SELECTORS[0]}).`
  : `Single theme (${THEME_SELECTORS[0] || ':root'}) — no toggle needed.`
const previewSummary = await agent(`${SHARED}
TASK: Build a SELF-CONTAINED visual PREVIEW GALLERY proving the system renders in every theme.
Write: ${OUT}/preview/index.html
Requirements:
- Link the design system ONCE: <link rel="stylesheet" href="../index.css"> (relative from preview/). Scope the gallery body under .${SCOPE}.
- Layout should resemble ${LABEL}'s real layout where facts.json/captured pages show one (e.g. a sidebar + top header + content area if that's the observed shell), built from the navigation recipe.
- Content = a component GALLERY using the design-system classes/tokens: the full type scale, every BUTTON variant/size/state, FORM controls (incl. invalid/disabled), BADGES + status, TABS, a CARD/panel, a TABLE, a TOOLTIP, an inline MODAL mockup, a TOAST, and a code/logs block (with ANSI colors if that family exists).
- ${themeToggleNote}
- Preserve the target's real traits (radius/accent/fonts via the --font-* stacks — fonts will fall back to system/open alternatives since commercial faces aren't bundled; that's expected).
- No external resources except ../index.css. Self-contained markup.
Return { filesWritten, findings, warnings }.`, { label: 'preview', phase: 'Preview' })
log('Preview done.')

// =============================================================================
// PHASE: Verify (the BUILD gate) — adversarial; references only the artifacts.
// =============================================================================
phase('Verify')
const VERDICT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['score', 'brokenTokenRefs', 'missingThemes', 'coverageGaps', 'bridgeOk', 'fixes', 'summary'],
  properties: {
    score: { type: 'number', description: '0-100 completeness/correctness score' },
    brokenTokenRefs: { type: 'array', items: { type: 'string' }, description: 'var(--x) used in components/preview but NOT defined in any tokens/*.css (would render as nothing)' },
    missingThemes: { type: 'array', items: { type: 'string' }, description: `theme selectors from cfg.themeOutputMap (${THEME_SELECTORS.join(', ')}) missing from colors.css` },
    coverageGaps: { type: 'array', items: { type: 'string' }, description: 'expected foundations docs / component recipes / states that are missing or thin' },
    bridgeOk: { type: 'boolean', description: `whether the ${ADAPTER.label} framework bridge in tokens/index.css is present and maps the expected consumer vars` },
    fixes: { type: 'array', items: { type: 'string' }, description: 'concrete, prioritized fixes to apply (feed these to verify-remediate.workflow.js)' },
    summary: { type: 'string' },
  },
}
const verdict = await agent(`${SHARED}
TASK: ADVERSARIAL completeness + correctness review of the whole ${OUT}/ package. Be skeptical and concrete.
Steps:
1) List the folder tree (tokens/, foundations/, components/, root files, preview/).
2) Collect every \`var(--...)\` referenced across components/*.css, tokens/{spacing,elevation,motion}.css (if present), and preview/index.html. Cross-check each against the var names DEFINED in tokens/colors.css + tokens/typography.css + tokens/spacing.css + tokens/elevation.css + tokens/motion.css. Report any reference with NO definition AND no fallback → brokenTokenRefs.
3) Confirm colors.css defines every theme selector in cfg.themeOutputMap (${THEME_SELECTORS.join(', ')}) → missingThemes.
4) Coverage: are buttons, forms, menus, tabs, navigation, badges+status, feedback, data-display present with docs+css? Are the six foundation docs present and substantive? → coverageGaps.
5) Confirm the ${ADAPTER.label} bridge in ${ADAPTER.bridgeFile} is present and maps the consumer vars → bridgeOk.
6) Return the structured verdict. Put the most impactful problems first in fixes[]. (Empty arrays + bridgeOk:true + high score = the BUILD gate passes.)`,
  { label: 'verify', phase: 'Verify', schema: VERDICT_SCHEMA })

return { okAuthored, totalAuthoring: authoring.length, framework: FRAMEWORK, verdict }
