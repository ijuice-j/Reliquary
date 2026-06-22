export const meta = {
  name: 'Reliquary-playbook-review',
  description: 'Independent panel reviews the Reliquary playbook + real artifacts and proposes ranked improvements/gaps for generalizing it into a reusable skill',
  phases: [
    { title: 'Critique', detail: '6 lenses review the draft + artifacts, return structured gaps/improvements' },
    { title: 'Synthesize', detail: 'dedupe + rank into a roadmap addendum + top must-adds' },
  ],
}

const PLAYBOOK = 'G:/Projects/Reliquary/PLAYBOOK.md'
const DS = 'G:/hesoyam/apps/vice/design-system'
const CAP = 'G:/hesoyam/web-scraps/Render/dashboard/_captures'

const SHARED = `
We built a process that extracts a complete design system + usage guidelines from a scraped website, and
ran it once (on Render's dashboard → ${DS}). We are now turning that process into a reusable Claude SKILL
that can be pointed at ANY target website tomorrow.

YOUR JOB: review for gaps and better ways — especially what's needed to GENERALIZE beyond this one run.
Be concrete and grounded in the real artifacts; propose improvements BEYOND what the draft already lists
(read its "What we learned" + "Enhancements we don't do yet" sections and do NOT just repeat them).

READ:
- The draft playbook: ${PLAYBOOK}
- The produced system: ${DS}/  (tokens/*.css, tokens.json, components/*.{css,md}, foundations/*.md,
  foundations/usage/*.md, foundations/usage-guidelines.md, preview/*.html, README.md)
- The build scripts: ${DS}/_build/*.js (localize is under ${CAP}/.. ; extract-tokens/extract-usage/
  gen-tokens/gen-explorer/verify-refs/scope-components/build-workflow/usage-workflow/usage-fix-workflow)
- Ground truth: ${CAP}/_tokens-merged.json, _classes.json, and ${DS}/_build/usage-data.json
- Captured DOM samples: ${CAP}/overview.html, settings.html, billing.html

CRITICAL GENERALIZATION QUESTION to keep in mind: Render's CSS was cleanly TOKEN-DRIVEN (777 CSS custom
properties across .theme.* roots) — a best case. Many sites are NOT: utility-only/Tailwind-compiled with
no semantic tokens, CSS-in-JS (styled-components/emotion with hashed classes), SCSS-compiled, inline
styles, oklch/hsl/color-mix, multiple stylesheets, no theme classes, shadow DOM / web components. The
skill must degrade gracefully on these. Call out where our current scripts/assumptions would BREAK.

Return ONLY structured output via the tool.
`

phase('Critique')
const LENS_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['lens', 'missing', 'improvements', 'breaksOn', 'skillNotes'],
  properties: {
    lens: { type: 'string' },
    missing: { type: 'array', items: { type: 'string' }, description: 'steps/outputs the playbook is missing' },
    improvements: { type: 'array', items: { type: 'string' }, description: 'concrete better-ways for existing steps' },
    breaksOn: { type: 'array', items: { type: 'string' }, description: 'target-site shapes where our current approach/scripts fail, + how to handle' },
    skillNotes: { type: 'array', items: { type: 'string' }, description: 'what this lens needs from the Step-2 Claude skill (inputs, params, structure)' },
  },
}
const lenses = [
  { key: 'capture-auth', focus: 'CAPTURE & AUTH robustness: Firecrawl map/scrape limits, JS-render waits, pagination/infinite-scroll, anti-bot/CAPTCHA/rate-limits/robots, SPA route discovery, session resilience, multi-viewport, capturing interaction states (hover/focus) via the live browser, screenshots.' },
  { key: 'extraction-fidelity', focus: 'EXTRACTION fidelity & determinism: CSS edge cases (nested CSS, @layer, @media/@supports, calc/var chains, color-mix/oklch/hsl, !important, shorthand), NON-token-driven sites (utility-only, CSS-in-JS hashed classes, SCSS, inline styles), multiple/external stylesheets, computing the RESOLVED value of a class (vs raw decl), deduping, and how to derive tokens when the site has none.' },
  { key: 'system-completeness', focus: 'DESIGN-SYSTEM completeness: motion/transitions/keyframes, icon-set extraction + lucide mapping, data-viz/chart tokens, elevation, density metrics, responsive/breakpoint behavior, multi-theme parity, a component-inventory checklist, content/voice/microcopy, image/illustration handling.' },
  { key: 'guidelines-verify', focus: 'USAGE-GUIDELINES + VERIFICATION rigor: mining pitfalls/disambiguation, adversarial coverage, prescriptive-vs-observed honesty, visual-fidelity QA (screenshot diff of rebuilt vs original), accessibility audit (contrast, focus, reduced-motion, ARIA), evidence/confidence scoring on each rule.' },
  { key: 'ip-ethics', focus: 'IP / LICENSING / ETHICS: font licensing detection, brand-asset (logo/illustration/photo) exclusion, ToS/robots/copyright stance, the inspiration-vs-verbatim-copy line, attribution/provenance, and guardrails the skill should enforce or warn about.' },
  { key: 'skill-automation', focus: 'SKILL DESIGN & automation: how to package as a Claude skill — SKILL.md structure & when-to-use triggers, parameterization (URL/auth/output/framework/naming), generalizing the hardcoded scripts, idempotency/resume, framework adapters (Tailwind v4/shadcn vs plain CSS vs CSS modules vs styled-components), output contract, and how the orchestration workflows should be invoked from the skill.' },
]
const critiques = await parallel(lenses.map(l => () =>
  agent(`${SHARED}\nLENS: ${l.focus}`, { label: l.key, phase: 'Critique', schema: LENS_SCHEMA })))
const valid = critiques.filter(Boolean)
log(`Critique: ${valid.length}/${lenses.length} lenses returned.`)

phase('Synthesize')
const SYNTH_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['topMustAdds', 'roadmapMarkdown', 'summary'],
  properties: {
    topMustAdds: { type: 'array', items: { type: 'string' }, description: 'the 6-10 highest-impact additions, ranked' },
    roadmapMarkdown: { type: 'string', description: 'a complete, well-organized markdown section (## Review-panel findings & roadmap) ready to append to PLAYBOOK.md: grouped by theme, each item concrete, with a note on generalization/skill impact. Use sub-headings + bullets + a "breaks-on" subsection.' },
    summary: { type: 'string' },
  },
}
const synth = await agent(`${SHARED}
You are given the six lens reviews as JSON below. Deduplicate, resolve overlaps, and RANK by impact on
making the skill robust and the extraction more complete/correct. Produce a single polished markdown
section to append to the playbook.

LENS REVIEWS:
${JSON.stringify(valid, null, 2)}

Return: topMustAdds (ranked), roadmapMarkdown (the appendable section), summary.`,
  { label: 'synthesize', phase: 'Synthesize', schema: SYNTH_SCHEMA })

return { lenses: valid.length, topMustAdds: synth?.topMustAdds, roadmapMarkdown: synth?.roadmapMarkdown, summary: synth?.summary }
