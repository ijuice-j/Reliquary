---
name: reliquary
description: >-
  Extract a complete, reusable design system from any target website by scraping it —
  tokens (colors/themes), typography, spacing, components, and the when-to-use guidelines —
  packaged to reapply the look & feel in your own app. Use when the user wants to clone,
  understand, replicate, or take inspiration from the design system / design language /
  visual style / components / spacing / typography of an existing website. Triggers:
  "extract the design system of <site>", "understand <site>'s UI and reuse it", "clone the
  design of <site>", "build my app to look like <site>".
---

# Reliquary — extract a design system from any website

Point this skill at a target website and produce a complete design-system package:
a static clone, a **value-exact** token layer, re-authored components, foundations docs,
**usage/decision guidelines**, a preview gallery, and provenance — ready to reapply.

Read **`PLAYBOOK.md`** (same folder) for the full narrative + the review-panel roadmap.
This file is the **actionable orchestration**: the phase DAG, the gates, and which script
to run when. Follow it top-to-bottom; do not skip the gates.

## Prerequisites & setup

- **Tools:** Firecrawl MCP (`firecrawl_map`, `firecrawl_scrape`, `firecrawl_interact`),
  Node.js, a git scratch dir. Optional: `postcss`/`csstree` (the parser falls back to the
  bundled `scripts/lib/css-parse.js` if not installed).
- **Create `run.config.json`** from `config/run.config.example.json` and fill it in. EVERY
  script reads it — nothing is hardcoded. Key fields: `targetUrl`, `assetHosts`, `outDir`,
  `captureDir`, `framework` (`tailwind-shadcn|plain-css|css-modules|tokens-only`),
  `scopeClass`, `namingStrategy` (`preserve|prefix|remap`), `usageMode`
  (`internal|shipping`), `themeSelectors` (`auto` or explicit), `fontRoleMap`.
- **Confirm authorization** (Phase 0 gate): you may only capture sites the user is
  authorized to (their own, public marketing, or with permission). Authenticated capture
  requires the user to log in themselves via the live browser — never take credentials.

## The determinism split (the core principle)

**Values are mined by scripts; prose is authored by agents; everything is cross-checked by
an independent skeptic against the raw data.** LLMs synthesize well and transcribe values
terribly. Never let an agent hand-write hex values, counts, or token names — generate
`facts.json` deterministically and make the verifier re-derive every claim from it.

## A zero result is a HARD FAILURE (the other half of the split)

The determinism split catches **agents** who fabricate. It was blind to **scripts** that come
up empty — and that blind spot is more dangerous, because an empty result doesn't crash. It
sails through every gate.

The first real end-to-end run made this concrete. An escape-handling bug in the CSS walker made
`@font-face` come back as **0**. Phase 6's licensing gate dutifully inspected that empty list,
found no commercial fonts in it, and reported **PASS** — on a target shipping a proprietary
typeface. The gate wasn't wrong. It had nothing to be wrong *about*. **A guardrail that
silently inspects nothing is worse than no guardrail, because it manufactures confidence.**

So the extractors now **abort** when a load-bearing quantity is zero (`scripts/lib/expect.js`):

| script | must be non-zero |
|:--|:--|
| `extract-tokens` | `css.bytesParsed`, `classes.ruleCount`, `fonts.faceCount` |
| `extract-usage` | `usage.pages`, `usage.elementsSeen`, `usage.typeClasses` |
| `facts` | `facts.sections`, `facts.tokenCount`, `facts.usagePages` |
| `gen-tokens` | `tokens.count`, `tokens.themes`, `tokens.computedMerged`¹ |
| `classify-fonts` | `fonts.evidenceCount` (`@font-face` **plus** `--font-*` tokens) |

¹ only when `classification.computedStyleMandatory` — i.e. when the computed pass is the
*primary* source, contributing zero means the token layer got built on the weaker one.

**Some zeros are legitimate** — a target on the system font stack really has no `@font-face`;
`notObserved[]` being non-empty is a *feature*, not a failure. Waive those explicitly, and the
waiver requires a **written reason**, not a boolean, so it stays reviewable:

```json
"allowZero": {
  "fonts.faceCount": "system stack only — grepped capture/static/*.css by hand on 2026-07-14"
}
```

Every waiver is echoed on each run, so it can't rot quietly. **Do not waive a check to make a
run go green.** Confirm the zero is real first — the whole point is that a `PASS` from a gate
that inspected nothing is the most dangerous output this pipeline can produce.

Regression tests: `node test/run-tests.js`.

## Phase DAG (each gate must pass before the next phase)

```
0 SETUP/AUTH ─▶ 1 CAPTURE ─▶ 1b CLASSIFY ─▶ 2 EXTRACT ─┐
                                                        ├▶ [GATE: tokens non-empty] ─▶ 4 BUILD ─▶ [GATE: verify-refs+doc-lint]
                                3 MINE ──────────────────┘                                         │
                                                                                                   ▼
                                                                              5 GUIDELINES ─▶ [GATE: verify vs facts.json] ─▶ 6 IP AUDIT ─▶ 7 PACKAGE
```
If a gate fails, run the **remediation loop** (`workflows/verify-remediate.workflow.js`):
verify → punch-list → fix (disjoint file sets) → re-verify, until clean. Refuse a
downstream phase whose inputs are missing.

## Phase 0 — Setup & authorization
1. Git-ignore the `captureDir` scratch folder. Record provenance (URL, date, pages, tools).
2. **Authorization gate:** confirm the user may capture this target; for gated areas, plan
   interactive login. Check robots/ToS; if it disallows, stop and tell the user.

## Phase 1 — Capture
1. `firecrawl_map` (`sitemap:include`) → discover URLs; bucket by path; pick pages.
2. `firecrawl_scrape` (`formats:["rawHtml","links","screenshot"]`, `waitFor` for SPAs) per
   page → post-render DOM **+ screenshots** (visual ground truth). Multi-viewport if asked.
3. **Auth:** `firecrawl_scrape` login URL with a named `profile` → `scrapeId`;
   `firecrawl_interact` → `interactiveLiveViewUrl` → human logs in. Then capture each page
   **through the live session** (`agent-browser open → wait → eval outerHTML`),
   **one page per call** (a marathon loop crashes the session). PII-scrub authenticated HTML
   before any agent reads it.
4. **Scripted interaction states:** click triggers (`[aria-haspopup]`, `role=tab`,
   `role=combobox`, dialog openers) and re-capture expanded DOM — `select/checkbox/radio`
   and menus hide behind clicks and otherwise read as `n=0`.
5. `node scripts/localize.js` → offline static clone (assets downloaded + rewritten; app JS
   boot neutralized for a visual snapshot).

## Phase 1b — Classify the target (route the pipeline)
`node scripts/classify-target.js` → reads representative captured pages and classifies:
`token-driven | utility-compiled | css-in-js | inline/atomic | shadow-dom | mixed`
(signals: semantic-vs-hashed class ratio, custom-property count, runtime-injected `<style>`,
theme/prefers-color-scheme blocks). **Route:**
- token-driven → Phase 2 CSS extraction works directly.
- anything else → you **must** rely on the **computed-style pass** (Phase 2b) as the
  primary source; raw-CSS token extraction will be sparse/empty.

## Phase 2 — Extract tokens (deterministic)
`node scripts/extract-tokens.js` (uses `scripts/lib/css-parse.js`, an AST-ish, comment/
string-safe, at-rule-aware walker — promote to `postcss` if installed):
- Auto-detect theme roots (`themeSelectors:auto` finds `.theme.*`, `[data-theme]`,
  `prefers-color-scheme`, `.dark`, etc.) → `_tokens-merged.json` `{token:{theme:value}}`.
- `@font-face` → `_fonts.json`; type-scale classes; semantic class→declaration map
  (`_classes.json`); token groups.

### Phase 2b — Computed-style pass (UNIVERSAL ground truth)
`node scripts/capture-computed.js` is the agent-browser recipe: for representative elements
per **role × state × theme** (buttons/inputs/links/headings/surfaces, default/hover/focus/
disabled, light/dark), read `getComputedStyle` → `computed-tokens.json` with **resolved**
values (fixes `oklch`/`color-mix`/`var()` chains and works on non-token-driven sites). On
utility/CSS-in-JS targets this is the PRIMARY token source.

## Phase 3 — Mine usage (deterministic)
`node scripts/extract-usage.js` → `usage-data.json`:
- type-class → element tag (+counts); **control heights ON real controls only** (exclude
  square `w-N h-N` icon/avatar boxes — this is the `h-12` artifact trap); pair button
  height ↔ type class; variant frequency; icon sizes; radius; spacing; per-page counts.
- **Subtract the SPA shell:** compute the cross-page intersection (repeated nav/header/
  dialog chrome) and report de-duplicated counts; emit `notObserved[]` (e.g. `n=0`
  components) so authors can't fabricate recipes for unexercised parts.
- Mine the dimensions we used to fabricate: `extract-motion.js`, `extract-breakpoints.js`
  (min-width AND `width>=` range + `@container`), `extract-icons.js` (dedupe SVG by path
  hash), `extract-charts.js`. Stamp every dimension mined-vs-authored.
- Emit a deterministic **`facts.json`** (the only "facts" any authoring/verify prompt sees).

## Phase 4 — Build the system (multi-agent)
1. `node scripts/gen-tokens.js` → value-exact `tokens/colors.css`, `tokens/typography.css`,
   `tokens.json` (from the JSON — never authored). `gen-explorer.js` → token explorer.
2. `workflows/build-system.workflow.js`: fan-out agents author foundations docs + **re-
   authored** component recipes (reference token vars; never paste the target's minified
   CSS) + the framework bridge (per `framework`) + preview gallery.
3. `node scripts/scope-components.js` → scope recipes under `scopeClass`.
4. **GATE:** `node scripts/verify-refs.js` (every `var()` defined; braces; imports) +
   `node scripts/doc-lint.js` (every cited token exists in `tokens.json`; every count
   matches `facts.json`; every link resolves; no stray raw hex in `.md`). Must be clean.

## Phase 5 — Usage guidelines (first-class, not an afterthought)
`workflows/usage-guidelines.workflow.js`: author when-to-use rules (typography, color,
spacing, component-selection, states, page-patterns) + master `usage-guidelines.md`
(golden rules + situation→use cheat-sheet). **Every rule carries a provenance tag:**
`OBSERVED(n=,pages=[]) | DERIVED(from tokens/_classes) | PRESCRIPTIVE(unverified)`.
- **Authoring and verify prompts are SEPARATE.** The verifier gets ONLY `facts.json` +
  `tokens.json` + the authored docs with a clean prompt, and re-derives every claim. Do not
  bake a human gloss of the facts into a shared block (that's what let the `h-12` lie pass).
- **GATE:** `doc-lint.js` + an adversarial verify agent vs `facts.json`. Remediate until clean.

## Phase 6 — IP / licensing audit (enforced gates)
- `node scripts/classify-fonts.js` → identify faces; **do not bundle** commercial/`typekit`/
  hosted fonts; emit open-alternative role map; token-driven swap.
- Output audit: no non-allowlisted font binaries; no brand/logo/illustration SVGs or raster;
  `NOTICES`/`PROVENANCE` present; n-gram check vs source CSS to catch verbatim paste;
  brand-name genericization scan.
- If `usageMode:shipping` (user-facing, not internal): force `namingStrategy:remap` and an
  accent-hue divergence for trade-dress safety. Warn the user.

## Phase 7 — Package
`index.css` (single import), `tokens.json`, `preview/`, `README.md` (adoption guide),
`PROVENANCE.md`. Emit a final **output manifest** of everything produced and each rule's
provenance/coverage.

## Hard-won gotchas (don't relearn these)
- One page per call when capturing through the live session; expect session death; keep a
  resumable capture manifest.
- Big tool outputs are saved to files — process with Node, don't dump into context.
- The flat-regex parser shatters on nested `@media`/`@container`/`@layer` — use the bundled
  walker or `postcss`.
- A square `w-N h-N` `<button>` is an icon button, NOT an `h-N` text-control height.
- "Saved profile" auth doesn't reliably restore on a cold scrape — use the live session.
- Verifier MUST NOT share the authoring prompt's facts block.
