// =============================================================================
// usage-guidelines.workflow.js — Phase 5 (GUIDELINES) orchestration template
// Part of the reliquary skill. Runs under the Workflow tool's DSL
// (agent() / parallel() / phase() / log() ; top-level await). Launch with the
// Workflow runner, NOT plain node.
//
// PURPOSE: author the "when-to-use" DECISION layer (typography, color, spacing,
// component-selection, states, page-patterns) + a master cheat-sheet hub, with
// EVERY rule carrying a provenance tag, then gate on an adversarial verify.
//
// THE CRITICAL DESIGN POINT (why the h-12 lie passed last time):
//   The AUTHORING prompt and the VERIFY prompt are SEPARATE and do NOT share a
//   human-written gloss of the facts. Authors reason from facts.json. The verifier
//   gets a CLEAN prompt with ONLY facts.json + tokens.json + the authored docs and
//   must RE-DERIVE every claim from facts.json. No "key empirical facts" paragraph
//   is baked into a shared block — that baked gloss is exactly what let a wrong
//   claim sail through verification before.
//
// INPUTS (args = the run config):
//   cfg.label, cfg.targetUrl, cfg.outDir, cfg.captureDir
//   Files (must exist from MINE/BUILD): {captureDir}/facts.json, {captureDir}/_classes.json,
//   the captured *.html; {outDir}/tokens.json, {outDir}/tokens/*.css, {outDir}/components/*.md,
//   {outDir}/foundations/*.md.
//
// OUTPUTS (under cfg.outDir):
//   foundations/usage/{typography,color-semantics,spacing-layout,components-when-to-use,
//   interaction-states,page-patterns}-usage.md ; foundations/usage-guidelines.md (hub +
//   golden rules + situation→use cheat-sheet) ; a "Usage guidelines" section appended to README.md.
//   Plus the structured verify verdict (the GUIDELINES gate) as the return value.
//
// PROVENANCE TAGS (every rule must carry exactly one):
//   OBSERVED(n=,pages=[]) — backed by a count/element in facts.json
//   DERIVED(from=...)     — logically derived from tokens.json / _classes.json
//   PRESCRIPTIVE          — best-practice not evidenced by the captures (must be labeled)
// =============================================================================

export const meta = {
  name: 'reliquary--usage-guidelines',
  description:
    'Author when-to-use guidelines (typography, color, spacing, component-selection, states, page-patterns) from facts.json with per-rule provenance tags, synthesize a cheat-sheet hub, then gate on an adversarial verify that re-derives every claim from facts.json alone. Config-driven; SEPARATE authoring vs verify prompts.',
  phases: [
    { title: 'Analyze', detail: 'six when-to-use docs, each grounded in facts.json + the captured DOM, every rule provenance-tagged' },
    { title: 'Synthesize', detail: 'master usage-guidelines.md: golden rules + situation→use cheat-sheet; link from README' },
    { title: 'Verify', detail: 'CLEAN-room adversarial check: re-derive every claim from facts.json + tokens.json only → GUIDELINES gate' },
  ],
}

// --------------------------------------------------------------------------
// Config: args ARE the run config; fall back to run.config.json in cwd.
// --------------------------------------------------------------------------
function loadConfig() {
  // The runner may hand `args` through as a JSON string rather than an object; parsing it
  // here avoids a misleading "missing required config" abort on a config that was supplied.
  let cfg = typeof args === 'string'
    ? (() => { try { return JSON.parse(args) } catch (_) { return {} } })()
    : ((typeof args === 'object' && args) || {})
  if (!cfg.outDir || !cfg.captureDir) {
    try {
      const fs = require('fs')
      const p = (cfg && cfg.configPath) || process.env.RUN_CONFIG || 'run.config.json'
      cfg = { ...JSON.parse(fs.readFileSync(p, 'utf8')), ...cfg }
    } catch (_) { /* fall through to validation */ }
  }
  return cfg
}
const cfg = loadConfig()

const REQUIRED = ['outDir', 'captureDir']
const missing = REQUIRED.filter(k => !cfg[k])
if (missing.length) {
  log(`usage-guidelines: missing required config field(s): ${missing.join(', ')}. ` +
      `Pass the run config as args or place run.config.json in cwd. Aborting.`)
  return { aborted: true, missing }
}

const OUT = String(cfg.outDir).replace(/[\\/]+$/, '')
const CAP = String(cfg.captureDir).replace(/[\\/]+$/, '')
const LABEL = cfg.label || 'the target'
const TARGET = cfg.targetUrl || '(target url not set)'

const FACTS = `${CAP}/facts.json`
const TOKENS_JSON = `${OUT}/tokens.json`

// Provenance rule shared by BOTH authoring and verify (it's a FORMAT rule, not a
// gloss of the facts — so it's safe to share without re-introducing the leak).
const PROVENANCE_RULE = `
PROVENANCE — every rule you state MUST carry exactly one tag, derived from the data:
  OBSERVED(n=<count>, pages=[<page>...])  — directly backed by a count/element in facts.json
  DERIVED(from=<tokens.json|_classes.json|...>) — logically derived from the token/class data
  PRESCRIPTIVE — a best practice NOT evidenced by the captures (say so honestly; never dress it as observed)
If facts.json shows a component/intent was NOT exercised (n=0 / notObserved[]), you MUST tag related rules
PRESCRIPTIVE and explicitly note "not observed in the captures" — do not over-claim.`

// --------------------------------------------------------------------------
// AUTHORING shared block. Authors read facts.json THEMSELVES and reason from the
// real frequencies — there is deliberately NO pre-chewed "key facts" paragraph
// here (that gloss is what let a wrong claim pass verify last time).
// --------------------------------------------------------------------------
const AUTHOR_SHARED = `
You are authoring the USAGE GUIDELINES for a design system extracted from ${LABEL} (${TARGET}) — the
"when do I use what" DECISION layer. These COMPLEMENT (do not duplicate) the existing docs: tokens/* define
the values; components/* + foundations/* describe each piece; YOUR job is when to reach for which type
class / token / component / spacing.

OUTPUT ROOT: ${OUT}/  — write with the Write tool to absolute paths.

GROUND TRUTH — read these and reason from the REAL frequencies, not vibes (do NOT trust any number you
remember; only what's in these files):
- ${FACTS} — the deterministic fact bundle: typeByTag (class→element + counts), buttonClasses (variant
  frequency), control heights (REAL control heights, with square icon/avatar boxes already excluded),
  button-height↔type pairing, radius, icon sizes, spacing, per-page + de-duplicated counts, notObserved[]
  (n=0 components), and the motion/breakpoints/icons/charts mines. This is your ONLY source of counts.
- ${TOKENS_JSON} — the token/type-class names you must reference (never invent a token name).
- ${OUT}/tokens/*.css, ${OUT}/components/*.md, ${OUT}/foundations/*.md, ${CAP}/_classes.json (class→token map).
- The captured rendered DOM in ${CAP} (*.html) for structural context (do NOT paste large verbatim HTML or
  the source's text content — functional rules + class/tag patterns only).
${PROVENANCE_RULE}

RULES FOR YOUR OUTPUT:
- Be prescriptive and concrete: "Use X when Y; use Z instead when W." Include short DO / DON'T pairs.
- Cite the evidence inline (token/class names, element tags, counts FROM facts.json) for each rule, and the
  provenance tag. Every rule references real token / type-class / component names from the system.
- Disambiguation traps you MUST respect (general, not target-specific): a square (w-N h-N) control is an
  ICON button, not a text-control HEIGHT — read control heights from facts.json's REAL-control-height field,
  never from raw height frequencies. Don't claim a "hero/primary CTA" size that the data doesn't show.
- Keep each doc focused, skimmable (tables + bullets); cross-link sibling docs with CORRECT relative links
  (siblings live in foundations/usage/<name>-usage.md; the hub is ../usage-guidelines.md; foundation docs
  are ../<name>.md). Verify each link target will exist before writing it.
- FINAL RETURN VALUE = { filesWritten, findings, warnings } — a short summary, not the file contents.
`

// --------------------------------------------------------------------------
// Analyze — six generic when-to-use sections. Briefs say WHAT to decide and
// WHICH facts.json fields to ground in; they do NOT pre-state any answer.
// --------------------------------------------------------------------------
const analyze = [
  { label: 'typography-usage', file: 'foundations/usage/typography-usage.md', brief:
    `WHEN to use each type class. Build a "role → class" table from facts.json typeByTag (page title, section header, sub-header / field label, button label, nav/link, body, helper, mono/keys, avatar — assign each role from the ACTUAL class-on-element evidence; tag OBSERVED with the n). Give a decision list ("Need a page title? → .type-<the observed class>"). Cover weight variants and pair button text class ↔ REAL control height from facts.json's button-height↔type field (NOT raw height counts). Add a rule for numeric/metric/aligned text if the data shows tabular/lining nums. DO/DON'T.` },

  { label: 'color-semantics-usage', file: 'foundations/usage/color-semantics-usage.md', brief:
    `WHEN to use which color token. Rules for surfaces (which surface nests on which — read the token families in tokens.json), text (strong vs primary vs secondary vs faint vs disabled vs link), borders/dividers, the brand accent (reserve for emphasis/active/links, not large fills), and the status/intent families. IMPORTANT: if facts.json shows status INTENTS were not exercised (statusIntent empty / notObserved), tag that guidance PRESCRIPTIVE and say "not observed". Always use tokens, never hardcode. DO/DON'T.` },

  { label: 'spacing-layout-usage', file: 'foundations/usage/spacing-layout-usage.md', brief:
    `WHEN to use which spacing/size. CONTROL HEIGHTS rule — read the REAL control-height frequencies from facts.json (square icon/avatar boxes excluded) and state which is the DEFAULT vs the roomier rung; reconcile with tokens/spacing.css comments and FLAG any comment that mislabels the default. Padding pairs (compact vs default), gaps, the page layout (sidebar + header + content widths from facts.json page signals), and the radius rule (state the default the data shows; which uses are rounded). Tag each OBSERVED/DERIVED. DO/DON'T.` },

  { label: 'components-when-to-use', file: 'foundations/usage/components-when-to-use.md', brief:
    `The DECISION TREE for component selection. Buttons: order the variants by REAL frequency from facts.json buttonClasses and give a "how many primary per view" rule grounded in that frequency; the primary is a TEXT button at the real control heights (NOT a square icon box). Input vs Select vs Menu; Checkbox vs Radio vs Switch; Badge vs Status-pill vs Dot; Tooltip vs Popover vs Banner vs Toast vs Modal (transient vs persistent vs blocking); Tabs vs Sidebar-nav vs Segmented; Table vs Card vs List. Each: "use when… / avoid when…". For any family in facts.json notObserved[] or with n=0, tag PRESCRIPTIVE and say it wasn't observed.` },

  { label: 'interaction-states', file: 'foundations/usage/interaction-states.md', brief:
    `State & interaction conventions. The standard focus ring (from the focus token in tokens.json) on every interactive element; hover/active token suffixes; disabled; loading; readonly/invalid for inputs; empty states; motion (use the duration/easing tokens + reduced-motion). Ground the primary-action example in the REAL control heights from facts.json (never a square icon-box height). DO/DON'T (never remove the focus ring; never rely on color alone for status). Tag each rule.` },

  { label: 'page-patterns', file: 'foundations/usage/page-patterns.md', brief:
    `How a PAGE is composed, from facts.json page signals + the captured pages. The app shell (header + sidebar + content widths as observed), the page-header pattern, section/card grouping, and the page archetypes (list / detail / settings-form / empty-state) — cite which captured pages exemplify each (by page name from facts.json, not by pasting content). When to use each archetype. Tag OBSERVED with the pages.` },
]

// =============================================================================
// PHASE: Analyze (fan-out authoring)
// =============================================================================
phase('Analyze')
const written = await parallel(analyze.map(a => () =>
  agent(`${AUTHOR_SHARED}\nTASK: ${a.brief}\nWrite: ${OUT}/${a.file}`, { label: a.label, phase: 'Analyze' })))
log(`Analyze: ${written.filter(Boolean).length}/${analyze.length} sections authored.`)

// =============================================================================
// PHASE: Synthesize (hub + cheat-sheet)
// =============================================================================
phase('Synthesize')
const synth = await agent(`${AUTHOR_SHARED}
TASK: Write the MASTER guidelines hub that ties the six section docs together.
Write ${OUT}/foundations/usage-guidelines.md containing:
  1. A short intro (what these rules are; that they're derived from ${LABEL}'s observed usage).
  2. "Golden rules" — 8-12 punchy one-liners, each grounded in facts.json (e.g. the default control height,
     ≈ how many primary buttons per view, the default icon size, the radius rule, page-title type class,
     accent-for-emphasis-only, always keep the focus ring, never hardcode a hex). Each golden rule carries
     its provenance tag. Do NOT state a number you can't back from facts.json.
  3. A DECISION CHEAT-SHEET table: situation → what to use (component + token + type class), covering page
     title, section header, field label, primary action, secondary action, row action, status chip,
     transient message, blocking confirm, key/metric text, etc. Each row references real names.
  4. A links section to the six docs in foundations/usage/ (CORRECT relative links) with one-line summaries.
Then APPEND a "Usage guidelines" section to ${OUT}/README.md (a short paragraph + a relative link to
foundations/usage-guidelines.md), after the existing adoption content.
Return { filesWritten, findings, warnings } + the cheat-sheet row count.`, { label: 'synthesize', phase: 'Synthesize' })
log('Synthesize done.')

// =============================================================================
// PHASE: Verify — CLEAN ROOM. The verifier gets ONLY facts.json + tokens.json +
// the authored docs and a fresh prompt with NO authored gloss of the facts. It
// must re-derive every claim from facts.json. (Separate prompt = no shared leak.)
// =============================================================================
phase('Verify')
const VERDICT = {
  type: 'object', additionalProperties: false,
  required: ['score', 'unsupportedClaims', 'contradictions', 'provenanceErrors', 'brokenLinks', 'gaps', 'keyFindings', 'summary'],
  properties: {
    score: { type: 'number', description: '0-100 correctness/consistency score' },
    unsupportedClaims: { type: 'array', items: { type: 'string' }, description: 'a stated number/claim that you could NOT re-derive from facts.json (quote the doc location + the claim)' },
    contradictions: { type: 'array', items: { type: 'string' }, description: 'rules that conflict with facts.json or with each other' },
    provenanceErrors: { type: 'array', items: { type: 'string' }, description: 'rules missing a provenance tag, or tagged OBSERVED when facts.json shows n=0/notObserved (should be PRESCRIPTIVE)' },
    brokenLinks: { type: 'array', items: { type: 'string' }, description: 'relative cross-links in the usage docs that point to a file that does not exist' },
    gaps: { type: 'array', items: { type: 'string' }, description: 'missing/thin guidance' },
    keyFindings: { type: 'array', items: { type: 'string' }, description: 'the most important evidence-backed usage findings, for the human report' },
    summary: { type: 'string' },
  },
}
// NOTE: intentionally a STANDALONE prompt — it does NOT include AUTHOR_SHARED and
// carries NO human gloss of the facts. The verifier re-derives everything itself.
const verdict = await agent(`
You are an INDEPENDENT, skeptical verifier of the usage guidelines authored for a design system extracted
from ${LABEL}. You have NOT seen the authoring instructions and you trust NOTHING you remember — you trust
ONLY these three sources, which you will open and read yourself:
  1) ${FACTS}        — the ONLY source of empirical counts/frequencies/observed components.
  2) ${TOKENS_JSON}  — the ONLY source of valid token / type-class names.
  3) The authored docs: ${OUT}/foundations/usage-guidelines.md and ${OUT}/foundations/usage/*.md.

TASK: re-derive every quantitative or categorical claim in the authored docs from facts.json (and token
names from tokens.json) and flag anything you cannot reproduce. Specifically:
1) For each numeric/categorical claim (default control height, button-variant order/frequency, primary-per-view,
   icon size, radius rule, "page title = type class", status-intent usage, page counts, etc.): open facts.json
   and try to reproduce it. If you cannot → unsupportedClaims[]. Pay special attention to control HEIGHTS:
   confirm any claimed control height comes from the REAL-control-height field, NOT raw height counts that
   include square (w-N h-N) ICON/AVATAR boxes. A square icon-box size claimed as a text-button/primary/hero
   height is an unsupported claim.
2) Any rule contradicting facts.json or another rule → contradictions[].
3) Provenance: every rule must carry exactly one tag (OBSERVED/DERIVED/PRESCRIPTIVE). Anything tagged
   OBSERVED for a component facts.json lists as n=0 / notObserved must be PRESCRIPTIVE → provenanceErrors[].
4) Resolve EVERY relative cross-link in the docs; list any target that does not exist → brokenLinks[].
5) Reference a real token name? If a doc cites a token/type-class NOT present in tokens.json, that's a
   contradiction.
6) Distill the most important evidence-backed findings → keyFindings[] (for the human report).
Return the structured verdict. Empty arrays + high score = the GUIDELINES gate passes; otherwise feed the
findings to verify-remediate.workflow.js.`, { label: 'verify', phase: 'Verify', schema: VERDICT })

return { sections: written.filter(Boolean).length, verdict }
