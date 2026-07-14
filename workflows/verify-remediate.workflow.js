// =============================================================================
// verify-remediate.workflow.js — the GENERIC remediation loop
// Part of the reliquary skill. Runs under the Workflow tool's DSL
// (agent() / parallel() / phase() / log() ; top-level await). Launch with the
// Workflow runner, NOT plain node.
//
// PURPOSE: a target-agnostic VERIFY → PUNCH-LIST → FIX (on DISJOINT file sets) →
// RE-VERIFY loop that any failed gate (BUILD or GUIDELINES) feeds into. This
// REPLACES the one-off usage-fix-workflow.js, which hand-transcribed a single
// run's mistakes (the "h-12" corrections). Here the punch-list is DISCOVERED by
// a verify agent, partitioned into disjoint file sets so concurrent fixers never
// touch the same file, applied, then re-verified — looping until clean or maxRounds.
//
// INPUTS (args = the run config + a `remediate` block describing the focus):
//   cfg.label, cfg.outDir, cfg.captureDir
//   cfg.remediate = {
//     focus:       'build' | 'usage' | 'free-text describing what to verify',
//     targetGlobs: ['foundations/usage/*.md', ...]  // docs/files in scope (relative to outDir)
//     factsFiles:  ['facts.json','tokens.json', ...] // the ONLY ground truth the verifier may cite
//                  // (paths relative to captureDir for facts/_classes, or outDir for tokens.json — give either)
//     checks:      ['no broken var() refs', 'every cited count matches facts.json', ...] // what "clean" means
//     maxRounds:   3
//   }
//
// OUTPUTS: edits the in-scope docs/files in place; returns the final verdict +
// per-round history. The loop exits when the verdict is clean (no issues) or
// after maxRounds.
// =============================================================================

export const meta = {
  name: 'reliquary--verify-remediate',
  description:
    'Generic verify → punch-list → fix (disjoint file sets) → re-verify loop. Any failed gate feeds its focus + target docs + ground-truth files in; fixers edit disjoint file sets in place; re-verifies until clean or maxRounds. Config-driven; replaces the one-off usage-fix workflow.',
  phases: [
    { title: 'Verify', detail: 'discover the punch-list adversarially against the ground-truth files' },
    { title: 'Remediate', detail: 'partition the punch-list into DISJOINT file sets; fan out fixers (no two touch the same file)' },
    { title: 'Re-verify', detail: 'loop until clean or maxRounds; return the final verdict + history' },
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
  if (!cfg.outDir) {
    try {
      const fs = require('fs')
      const p = (cfg && cfg.configPath) || process.env.RUN_CONFIG || 'run.config.json'
      cfg = { ...JSON.parse(fs.readFileSync(p, 'utf8')), ...cfg }
    } catch (_) { /* fall through to validation */ }
  }
  return cfg
}
const cfg = loadConfig()

if (!cfg.outDir) {
  log(`verify-remediate: missing required config field: outDir. Aborting.`)
  return { aborted: true, missing: ['outDir'] }
}

const OUT = String(cfg.outDir).replace(/[\\/]+$/, '')
const CAP = String(cfg.captureDir || '').replace(/[\\/]+$/, '')
const LABEL = cfg.label || 'the target'

// Remediation focus comes from args.remediate (a failed gate fills this in).
const R = cfg.remediate || {}
const FOCUS = R.focus || 'build'
const TARGET_GLOBS = (R.targetGlobs && R.targetGlobs.length ? R.targetGlobs : defaultGlobs(FOCUS))
const FACT_FILES = (R.factsFiles && R.factsFiles.length ? R.factsFiles : defaultFactsFiles(FOCUS))
const CHECKS = (R.checks && R.checks.length ? R.checks : defaultChecks(FOCUS))
const MAX_ROUNDS = Number.isInteger(R.maxRounds) && R.maxRounds > 0 ? R.maxRounds : 3

function defaultGlobs(focus) {
  if (focus === 'usage') return ['foundations/usage-guidelines.md', 'foundations/usage/*.md']
  if (focus === 'build') return ['components/*.css', 'components/*.md', 'tokens/*.css', 'foundations/*.md', 'preview/index.html', 'index.css', 'components.css', 'README.md']
  return ['**/*.md', '**/*.css'] // free-text focus: widest sensible net
}
function defaultFactsFiles(focus) {
  // facts.json/_classes.json live under captureDir; tokens.json under outDir.
  const facts = []
  if (CAP) facts.push(`${CAP}/facts.json`)
  facts.push(`${OUT}/tokens.json`)
  if (focus === 'build') { for (const f of ['colors', 'typography', 'spacing', 'elevation', 'motion']) facts.push(`${OUT}/tokens/${f}.css`) }
  return facts
}
function defaultChecks(focus) {
  if (focus === 'usage') return [
    'every numeric/categorical claim is re-derivable from facts.json (no guessed numbers)',
    'control-height claims come from REAL control heights, not square (w-N h-N) icon-box sizes',
    'every rule carries exactly one provenance tag; n=0/notObserved families are tagged PRESCRIPTIVE',
    'every relative cross-link resolves to a file that exists',
    'every cited token / type-class name exists in tokens.json',
  ]
  if (focus === 'build') return [
    'every var(--x) referenced in css/preview is defined in some tokens/*.css (or has a fallback)',
    'colors.css defines every theme selector in cfg.themeOutputMap',
    'every expected foundation doc + component recipe is present and substantive',
    'no raw hex/values hand-written in docs that should reference a token',
    'the framework bridge is present and maps the consumer vars',
  ]
  return ['the focus described below is satisfied; no internal contradictions; all links resolve']
}

const FACT_LIST = FACT_FILES.map(f => `  - ${f}`).join('\n')
const GLOB_LIST = TARGET_GLOBS.map(g => `  - ${OUT}/${g}`).join('\n')
const CHECK_LIST = CHECKS.map(c => `  - ${c}`).join('\n')

// --------------------------------------------------------------------------
// Verify schema — the punch-list is structured so we can partition by file.
// Each issue is bound to ONE file (its `file`) so fixers get disjoint sets.
// --------------------------------------------------------------------------
const VERIFY_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['clean', 'score', 'issues', 'summary'],
  properties: {
    clean: { type: 'boolean', description: 'true iff NO issues remain (the gate passes)' },
    score: { type: 'number', description: '0-100' },
    issues: {
      type: 'array',
      description: 'the punch-list; one entry per concrete problem, each bound to the single file that owns the fix',
      items: {
        type: 'object', additionalProperties: false,
        required: ['file', 'problem', 'fix', 'severity'],
        properties: {
          file: { type: 'string', description: 'ABSOLUTE path of the ONE file to edit for this issue' },
          problem: { type: 'string', description: 'what is wrong, with the doc location + the offending claim/ref' },
          fix: { type: 'string', description: 'the concrete correction to apply, grounded in the ground-truth files' },
          severity: { type: 'string', enum: ['blocker', 'major', 'minor'] },
        },
      },
    },
    summary: { type: 'string' },
  },
}

const VERIFY_PROMPT = (round) => `
You are an INDEPENDENT, skeptical verifier for a design system extracted from ${LABEL}. Trust ONLY the
GROUND-TRUTH files below — never your memory. (Re-verify pass #${round}.)

GROUND TRUTH (the ONLY sources you may cite — open and read them yourself):
${FACT_LIST}

IN-SCOPE FILES to review (review ONLY these; each issue must be bound to ONE of these files):
${GLOB_LIST}

WHAT "CLEAN" MEANS (verify each):
${CHECK_LIST}

FOCUS: ${FOCUS}

TASK: list the in-scope files (resolve the globs), read them and the ground-truth files, then produce a
PUNCH-LIST: one issue per concrete problem, each bound to the SINGLE file whose edit fixes it (absolute
path), with the offending location, the data-grounded correction, and a severity. Re-derive every numeric
claim from the ground-truth files; flag any you cannot reproduce. Set clean=true ONLY if there are zero
issues. Return the structured verdict.`

// --------------------------------------------------------------------------
// Partition issues into DISJOINT file sets, then spawn one fixer per file so no
// two concurrent fixers ever touch the same file (the disjoint-set guarantee).
// --------------------------------------------------------------------------
function partitionByFile(issues) {
  const byFile = new Map()
  for (const it of issues) {
    if (!it || !it.file) continue
    if (!byFile.has(it.file)) byFile.set(it.file, [])
    byFile.get(it.file).push(it)
  }
  return byFile
}

const FIX_PROMPT = (file, issues) => `
You are FIXING a single file in a design system extracted from ${LABEL}. Edit ONLY this file:
  ${file}
Do not touch any other file (a sibling agent owns each other file — overlapping edits corrupt the run).

GROUND TRUTH (the ONLY source for any value/number/name — open and read; trust nothing you remember):
${FACT_LIST}

PUNCH-LIST for this file (apply EVERY item; each fix must be grounded in the ground-truth files):
${issues.map((it, i) => `  ${i + 1}. [${it.severity}] ${it.problem}\n     FIX: ${it.fix}`).join('\n')}

RULES: read the file first, edit in place with Edit, keep the doc's structure/voice, be precise, do NOT
paste the source's content or large HTML, and fix EVERY relative cross-link this file makes to point at a
real file. Return { filesWritten:["${file}"], changes:[short list of what you changed], warnings:[] }.`

// =============================================================================
// THE LOOP: verify → (if dirty) fix disjoint sets → re-verify, up to MAX_ROUNDS.
// =============================================================================
const history = []
let verdict

for (let round = 1; round <= MAX_ROUNDS; round++) {
  phase(round === 1 ? 'Verify' : `Re-verify (round ${round})`)
  verdict = await agent(VERIFY_PROMPT(round), { label: `verify-r${round}`, phase: 'Verify', schema: VERIFY_SCHEMA })
  const issues = (verdict && verdict.issues) || []
  history.push({ round, clean: !!(verdict && verdict.clean), score: verdict && verdict.score, issueCount: issues.length })

  if (!verdict || verdict.clean || issues.length === 0) {
    log(`Round ${round}: clean (${issues.length} issues). Gate passes.`)
    break
  }
  if (round === MAX_ROUNDS) {
    log(`Round ${round}: ${issues.length} issue(s) remain after maxRounds=${MAX_ROUNDS}. Stopping; manual review needed.`)
    break
  }

  // Partition into disjoint file sets and fan out one fixer per file.
  const byFile = partitionByFile(issues)
  log(`Round ${round}: ${issues.length} issue(s) across ${byFile.size} file(s) → fanning out disjoint fixers.`)
  phase(`Remediate (round ${round})`)
  const fixers = Array.from(byFile.entries()).map(([file, fileIssues]) => () =>
    agent(FIX_PROMPT(file, fileIssues), { label: `fix:${shortName(file)}`, phase: 'Remediate' }))
  const fixed = await parallel(fixers)
  log(`Round ${round}: ${fixed.filter(Boolean).length}/${fixers.length} fixers completed.`)
}

function shortName(p) {
  const parts = String(p).split(/[\\/]/)
  return parts.slice(-2).join('/')
}

return {
  focus: FOCUS,
  rounds: history.length,
  maxRounds: MAX_ROUNDS,
  clean: !!(verdict && verdict.clean),
  history,
  finalVerdict: verdict,
}
