# Reliquary — Project Rules for Claude

Reliquary is a **standalone, reusable capability** (and a **Claude skill**, name `reliquary`)
that extracts a complete, reapplyable **design system** from any target website by scraping
it: a static clone, a value-exact token layer, re-authored components, foundations docs,
**when-to-use guidelines**, a preview gallery, and provenance.

It is **not** an app — it's tooling Claude drives. It was first proven by extracting Render's
dashboard into a design system for another project (`vice`); this repo generalizes that
process so it can be pointed at any site.

## Start here
- **`SKILL.md`** — the actionable orchestration: the phase DAG, the gates, and which script to
  run when. When asked to extract/clone/understand a site's design, follow this top-to-bottom.
- **`PLAYBOOK.md`** — the full methodology narrative + the review-panel roadmap of planned
  hardening (read the roadmap before deep changes; it lists what's intentionally not built yet).
- **`config/run.config.example.json`** — the parameterization contract. Copy to
  `run.config.json` and fill it in; **every script reads it — nothing is hardcoded**.

## Layout
- `scripts/` — deterministic, config-driven Node tooling (`scripts/<name>.js run.config.json`).
  `scripts/lib/css-parse.js` is the shared, at-rule-aware CSS walker (use it; never a flat
  `/([^{}]+){([^{}]*)}/` regex). `scripts/lib/config.js` loads the run config.
- `workflows/` — multi-agent orchestration templates run via the **Workflow** tool's
  `agent()/parallel()/phase()` DSL (NOT plain `node`): `build-system`, `usage-guidelines`,
  `verify-remediate` (a generic verify → punch-list → fix → re-verify loop).
- `_build-skill.workflow.js`, `_review-workflow.js` — build-time provenance (how the skill was
  authored/audited). They reference the original `hesoyam` paths and are historical, not runnable here.

## Non-negotiable principles (the lessons that are baked in)
1. **Determinism split.** Values are mined by scripts; prose is authored by agents; **every
   claim is cross-checked by an independent skeptic against `facts.json`.** Never let an agent
   hand-write hex values, counts, or token names.
2. **Gates between phases.** `verify-refs.js` + `doc-lint.js` + an adversarial verify agent must
   pass before advancing. If a gate fails, run `workflows/verify-remediate.workflow.js`.
3. **Verifier isolation.** The verify prompt must see ONLY `facts.json` + `tokens.json` + the
   authored docs — never the authoring prompt's "facts" gloss. (A shared facts block is what let
   a fabricated `h-12` rule pass on the first run.)
4. **Mining disambiguation.** A square `w-N h-N` `<button>` is an icon button, not a text-control
   height. Match CSS **definitions** (`--x:`) not **usages** (`var(--x)`). Subtract the repeated
   SPA shell before counting; emit `notObserved[]` so unexercised components don't get invented.
5. **Capture resilience.** Map first; one page per call through the live session (a marathon loop
   crashes it); never take credentials — the human logs in via the live browser; stream big
   outputs to files.
6. **IP guardrails.** This is for design inspiration / internal reuse — patterns and tokens,
   re-authored cleanly, **never verbatim copies**. Do not bundle commercial/hosted fonts, logos,
   brand marks, illustrations, or photography. `usageMode: shipping` forces token renaming +
   accent-hue divergence for trade-dress safety. Check robots/ToS before capturing.

## When extending Reliquary
- Keep scripts dependency-free Node + the bundled lib (no required npm installs); `postcss` is
  optional, the walker is the fallback. Every script: read `run.config.json` (argv[2] || cwd),
  fail with a clear message on missing required fields, be robust when inputs are absent.
- Generalize, don't hardcode a target. No site-specific literals, no absolute machine paths.
- Update `SKILL.md` (the DAG/gates) and `PLAYBOOK.md` (the narrative/roadmap) together when the
  process changes.

## Git
- Standalone repo. Don't commit `run.config.json`, `capture/`, generated `design-system` output
  dirs, or `node_modules/`. Ask before committing.
