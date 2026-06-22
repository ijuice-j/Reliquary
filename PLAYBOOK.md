# Design-System Extraction Playbook

**Goal:** point this process at any target website and walk away with a complete,
reusable design system — a static clone, a value-exact token layer, re-authored
components, foundations docs, *and* the when-to-use guidelines — packaged so you
can reapply the look & feel in your own app.

This is the battle-tested version of the process we ran to extract Render's
dashboard design system into `apps/vice/design-system/`. It folds in the lessons
we learned mid-flight (we added usage-guidelines late; an `h-12` mining artifact
survived until an adversarial check caught it).

> **Scope & ethics.** This is for **design inspiration / internal reuse** — token
> values, scales, and component *patterns*, re-authored cleanly. Do **not** ship
> a target's proprietary assets verbatim: licensed fonts, logos/brand marks,
> illustrations, photography, or their compiled stylesheet. See Phase 6.

---

## Pipeline at a glance

```
0. SETUP        gitignore a scraps dir; pick output dir; record provenance
1. CAPTURE      map URLs → scrape rendered HTML (+ auth for gated areas) → localize assets
2. EXTRACT      deterministically parse CSS → tokens (colors/themes), @font-face,
                type scale, semantic class→declaration map   [VALUES = exact]
3. MINE         deterministically scan the rendered DOM → usage signals
                (which class on which element, control heights, variant freq, counts)
4. BUILD        generate exact token CSS; multi-agent author components + foundations
                docs + framework bridge + preview gallery
5. GUIDELINES   author when-to-use rules from the MINE data (typography, color,
                spacing, component selection, states, page patterns) + cheat-sheet
6. FONTS/IP     licensing check; don't bundle commercial faces; open alternatives
7. VERIFY       adversarial checks at EVERY synthesis step, against deterministic
                ground truth (tokens, usage-data). Re-verify after fixes.
8. PACKAGE      tokens.json, importable index.css, preview/explorer, README, provenance
```

**Core principle — the determinism split:** *values are mined deterministically
(scripts), prose is authored by agents, and everything is cross-checked by an
independent skeptic against the raw data.* LLMs are great at synthesis and terrible
at transcribing 777 hex values — don't let them guess values.

---

## Phase 0 — Setup & provenance

- `git`-ignore a scratch dir (e.g. `web-scraps/`) for the raw clone — it's large and
  contains the target's assets; never commit it.
- Choose an output dir for the design system (e.g. `apps/<app>/design-system/`).
- Record **provenance** up front: source URL(s), capture date, page list, tool
  versions. Future-you needs to know what was captured and when to refresh it.

## Phase 1 — Capture the site

**Tools:** Firecrawl MCP (`firecrawl_map`, `firecrawl_scrape`, `firecrawl_interact`),
a headless browser (`agent-browser` exposed inside the Firecrawl live session), Node.

1. **Map** the site (`firecrawl_map`, `sitemap: include`) to discover URLs; bucket
   by path segment to gauge scale and pick the pages that matter.
2. **Scrape rendered HTML** (`firecrawl_scrape`, `formats: ["rawHtml","links"]`,
   `waitFor` for SPAs). Capture the **post-render DOM** (it contains the hydrated UI).
3. **Authenticated areas** (dashboards): the reliable path is an **interactive live
   login**:
   - `firecrawl_scrape` the login URL with a named `profile` → get a `scrapeId`.
   - `firecrawl_interact` → returns an `interactiveLiveViewUrl`. Hand it to the human;
     they log in themselves (SSO/2FA fine). **Never** take credentials in chat/args.
   - Capture pages **through that live session** with `agent-browser open <url> →
     wait → eval "document.documentElement.outerHTML"`.
4. **Localize assets** for an offline static clone: collect `<script>/<link>/<img>`
   + CSS `url()`/`@import` (recursively for fonts/images), download first-party
   assets, rewrite refs to local relative paths. For a *visual* snapshot, neutralize
   the app's JS boot so the captured DOM renders instead of re-hydrating and bouncing.

**Gotchas / lessons:**
- **Don't run a marathon capture in one call** — a big multi-page loop crashed the
  live browser session and lost the login. **One page per call**, short timeouts.
- Large tool outputs (a 150 KB page) get saved to a file by the harness — process
  with Node; don't dump them into context.
- A "saved profile" did **not** reliably restore auth on a cold scrape (it bounced to
  `/login`); the dependable authenticated context was the **live session** itself.
- The clone is a **dead snapshot** of a live SPA: data is baked in, API/socket calls
  fail offline. That's fine for design reference — set the expectation.

## Phase 2 — Extract the token system (deterministic)

Parse the target's CSS with Node (regex/flat-rule walker — it's compiled CSS):

- **Themes → tokens:** find theme-root selectors (e.g. `.theme.light` / `.theme.dark`
  / high-contrast) and extract every `--custom-property: value`. Emit a **merged map**
  `{ token: { light, dark, … } }`. (Render: 777 tokens × 4 themes, all hex.)
- **`@font-face`** blocks → families, weights, styles, `src`.
- **Type scale:** the `.type-*` (or equivalent) class rules → font-size/weight/
  line-height/letter-spacing.
- **Semantic class → declaration map:** rules like `.button-primary-background
  { background: var(--button-primary-background) }` — the authoritative "which token
  drives which property/state" map.

Output ground-truth JSON: `_tokens-merged.json`, `_fonts.json`, `_classes.json`,
`_token-groups.json`. **These values are exact and must be generated, not authored.**

## Phase 3 — Mine usage from the rendered DOM (deterministic)

Scan the captured HTML to learn **how** the system is used, not just what exists:

- **type-class → element tag** (e.g. `<h1> → type-heading-05`) with counts → reveals
  the role of each type class.
- **Control heights on real controls** — count `h-*` **on `<button>`/`<input>`**, and
  **pair** button height with its type class. (See the artifact warning below.)
- **Variant frequency** (e.g. button: ghost › secondary › primary) → reveals
  emphasis economy (how rare "primary" is).
- **Icon sizes**, **radius usage**, **spacing utilities**, **component counts per
  page**, **status-intent usage**.

Output `usage-data.json`.

**Gotcha (the big one): disambiguate, or you'll invent rules.** Our first mine counted
`w-12 h-12` square **icon/avatar boxes** as an `h-12` *button height*, producing a
phantom "48px primary CTA" rule that propagated into multiple docs. Fixes:
- Attribute control heights only to actual control elements; treat `w-N h-N` (same N)
  as square icon/avatar boxes, separately.
- When parsing CSS, match **definitions** (`--x:`) not **usages** (`var(--x)`), and be
  comment/string-safe (comments contain `{`, `}`, `,`).
- **Always** re-verify mined claims against the raw data with an independent agent.

## Phase 4 — Build the design system (multi-agent)

1. **Generate value-exact token CSS deterministically** from the JSON: `colors.css`
   (all tokens × all themes, as `:root` + `.dark` + variants), `typography.css`
   (the type classes, font-family mapped to role tokens), `tokens.json` (machine map).
2. **Workflow (fan-out):**
   - Foundations docs: colors, typography, spacing-layout, elevation-motion, fonts,
     iconography.
   - Component recipes (**re-authored**, referencing token vars — never the target's
     minified CSS pasted): buttons, forms, menus, tabs, navigation, badges/status,
     feedback/overlays, data-display. Each as `.md` (anatomy) + `.css` (recipe).
   - **Framework bridge:** map the consumer's token names (e.g. shadcn/Tailwind v4
     `@theme`) onto the extracted tokens so existing components reskin for free.
   - **Preview gallery** + a **token explorer** (all swatches, type scale, scales) —
     visual proof in light/dark.
3. **Scope component classes** under a root (e.g. `.vds`) so bare names (`.btn`,
   `.table`) don't collide with the consumer's utilities. Keep token layers global.

## Phase 5 — Usage guidelines (DO THIS — don't bolt it on later)

Turn the Phase-3 mine into prescriptive **when-to-use** rules. This was the piece we
added late; it belongs in the pipeline from the start. Author (multi-agent, grounded
in `usage-data.json`):

- **Typography usage** — role → class table ("page title → heading-05").
- **Color/semantics** — when to use which surface/text/border/status token; reserve
  the brand accent for emphasis.
- **Spacing/layout** — the real control-height ladder, padding pairs, page layout.
- **Component selection** — decision tree (which button variant when; modal vs banner
  vs toast vs tooltip; table vs card vs list), grounded in observed frequency.
- **Interaction & states** — focus ring, hover/active/disabled, loading, empty states.
- **Page patterns** — how pages are composed; the recurring archetypes.
- A master **`usage-guidelines.md`**: ~10 golden rules + a **situation → use**
  cheat-sheet, linking the section docs.

Be honest about **prescriptive-vs-observed**: if a pattern wasn't exercised in the
captured pages (e.g. status-intent colors), say so rather than over-claiming.

## Phase 6 — Fonts & IP guardrails

- **Identify the typefaces** and their licenses. Commercial faces (Roobert, PP Neue
  Montreal, …) require a license for *any* org use, public or internal — and the
  target's `.woff2` files are *their* licensed copies. **Do not bundle them.**
- Make the system **token-driven** (`--font-heading/--font-sans/--font-mono` role
  stacks) so the face is a one-file swap.
- Ship **open look-alikes** by default (Space Grotesk / Geist / Geist Mono etc.),
  loaded via a `fonts.css` loader (or `next/font`); document the swap to licensed
  originals.
- Flag other non-reusable assets: **logos, brand marks, illustrations, icon art,
  photography, copy**. Patterns/tokens = reusable; brand identity = not.

## Phase 7 — Verify (adversarially, against ground truth)

After **every** synthesis step, run an independent skeptic agent that checks the
output against the deterministic data and itself:
- Every `var(--x)` referenced is defined; all 4 themes present; no broken cross-links.
- Every mined claim matches `usage-data.json` (this is what caught `h-12`).
- Component/state coverage; doc consistency; no contradictions between docs.
- Return a structured punch list; **fix and re-verify** until clean.

Use deterministic checkers too (`verify-refs.js`: scan all `var()` refs vs defs;
brace-balance; import resolution). Trust scripts over vibes.

## Phase 8 — Package & adopt

- `index.css` (single import) → tokens + bridge + components.
- `tokens.json` (machine-readable; consider the W3C Design Tokens format).
- `preview/` gallery + explorer; `README.md` with an adoption guide.
- Provenance file (source, date, pages, tool versions).
- Adoption: import into the app's global stylesheet after the CSS framework; wrap the
  app subtree in the scope class; set up fonts via `next/font`.

---

## What we learned / would do better next time

1. **Usage guidelines are a first-class phase, not an afterthought.** Built in here as
   Phase 5.
2. **Adversarial verification against deterministic ground truth at every step.** The
   `h-12` artifact proves self-review isn't enough — a skeptic with the raw numbers is.
3. **Determinism split** (values by script, prose by LLM, always cross-checked) is the
   single biggest quality lever.
4. **Capture resilience**: one-page-per-call; expect session death; persist/export the
   authenticated session; stream big outputs to files.
5. **Mining disambiguation** is subtle (square boxes vs heights, defs vs usages,
   comment-safe parsing). Write the disambiguation into the scripts.

## Enhancements we *don't* do yet (candidate additions)

- **Screenshots** (full-page + component crops, per theme) for visual ground truth +
  fidelity diffing against the rebuilt preview.
- **Real interaction-state capture** via the browser (hover/focus/active → read
  *computed* styles) instead of inferring states from class names.
- **Accessibility audit**: WCAG contrast ratios for token pairs, focus-visible
  coverage, reduced-motion, ARIA role inventory.
- **Responsive capture** at multiple viewports; document breakpoint behavior.
- **Icon-set extraction**: dedupe inline SVGs, identify the icon library, map to lucide.
- **Motion system**: transitions, keyframes, durations, easings, extracted systematically.
- **Data-viz/chart system** (we saw ~97 chart tokens but didn't go deep).
- **Component-inventory checklist** to guarantee coverage.
- **Visual-fidelity QA loop**: screenshot the rebuilt preview, perceptual-diff vs the
  originals, iterate.
- **Naming strategy option**: preserve source token names vs remap to your namespace.
- **Multi-theme parity check**: ensure every component works in every theme.

---

## Reusable scripts (to generalize for the skill)

These exist (hardcoded to the Render run) in `apps/vice/design-system/_build/` and
`web-scraps/Render/dashboard/_captures/`; the skill (Step 2) parameterizes them by
**target + output dir**:

| Script | Role |
|---|---|
| `localize.js` | download + rewrite first-party assets → offline clone |
| `extract-tokens.js` | CSS → `_tokens-merged.json` / `_fonts.json` / `_classes.json` |
| `gen-tokens.js` | JSON → value-exact `colors.css` / `typography.css` / `tokens.json` |
| `extract-usage.js` | rendered DOM → `usage-data.json` (with the disambiguation fixes) |
| `gen-explorer.js` | `tokens.json` → visual token-explorer page |
| `verify-refs.js` | deterministic `var()`-ref / brace / import checker |
| `scope-components.js` | prefix component recipes under a scope root |

---

## Step 2 preview — the Claude skill

A `reliquary` skill: `SKILL.md` (when-to-use + the phased process above) +
the generalized scripts + the workflow scripts (build, guidelines, verify). Inputs:
target URL(s), auth mode, output dir, framework target (Tailwind/shadcn or plain CSS),
naming strategy. Output: the full design-system package + guidelines + preview +
provenance. (Detailed in Step 2.)


---




---

## Review-panel findings & roadmap

Six independent lens reviews (capture/auth, extraction fidelity, design-system completeness, usage/verification rigor, IP/ethics, skill packaging) were run against the real artifacts and ground truth. The findings below are **deduped, ranked by impact on generalizing beyond the Render run**, and grounded in verification of the source CSS, `usage-data.json`, and the build scripts. They go *beyond* the draft's existing "What we learned" / "Enhancements we don't do yet" lists.

> **The meta-finding:** the entire process was validated on a *best case* (Render = 777 cleanly-named hex custom-properties across 4 `.theme.*` roots, single flat-ish minified bundle, 100% hex). Every script is keyed to that shape. On a normal site it returns near-empty or garbage. Generalization is therefore not polish — it is a second extraction strategy plus a router.

### A. The capture-mode classifier is the keystone (do this first)

Add a **Phase-1.5 probe** that classifies the target and *routes* the rest of the pipeline. Without it, every downstream phase silently degrades.

- Classify into `{ token-driven | utility-compiled | css-in-js | inline/atomic | shadow-dom | mixed }`.
- **Signals:** count of `--custom-property` definitions; ratio of human-readable vs hashed class names (`.button-primary-text` vs `.sc-1ab2c3`/`.css-1x2y`); presence of runtime-injected `<style>` / `adoptedStyleSheets`; presence of `@media (prefers-color-scheme)` / `[data-theme]`; tokens-per-KB density.
- **Branch:** token-driven → current path. Anything else → the **computed-style fallback** (below). Surface the chosen mode in the verdict so a human knows how much to trust the "token system" framing.
- This is the explicit flowchart that must live at the top of `SKILL.md`.

### B. A browser `getComputedStyle` pass is the universal ground truth (the pipeline has ZERO today)

Confirmed: `grep` found **no `getComputedStyle` anywhere** — everything reads raw CSS text + static class names. This is the highest-leverage missing capability because it is the *only* path that survives Tailwind-compiled, CSS-in-JS, SCSS, inline-styled, oklch/`color-mix`, `var()`-chain, and `calc()` sites.

- In the same live/agent-browser session used for capture, sample a representative element per **role × state × theme** (button, input, h1, card, link, in normal/hover/focus/active/disabled, light/dark) and dump `getComputedStyle` for a fixed ~40-property list → `computed-tokens.json`.
- Store every color as `{ authored, resolvedRgb }` — the browser resolves `oklch`/`color-mix`/relative-color/`var()` chains to rgb for free. (Render was 100% hex so this was never exercised; a modern target breaks the swatch explorer and any contrast math without it.)
- Drives interaction-state docs from **observed deltas**, not from `--hover`/`--active` token-name suffixes (which only worked because Render names states).
- **Token-synthesis sub-skill** for no-token sites: cluster resolved values (color ΔE snap, px→scale bucketing), assign provenance-counted names (`--color-1`, `--space-2`), emit the **same `tokens.json`/`colors.css` shape** so all downstream scripts (gen-tokens, gen-explorer, verify-refs) run unchanged. Label every synthesized token **"derived from rendered DOM, not source."**

### C. Replace the flat-regex CSS parser with a real AST parser

**Verified on the source:** one minified line, 617 KB, **104 `@media` + 87 `@container` + 1 `@layer` + 76 `!important`**. The extractor's `/([^{}]+)\{([^{}]*)\}/` cannot nest at-rules — it shatters any rule inside them into broken "selector" fragments. Render's tokens survived only because they are top-level.

- Adopt **postcss/csstree** (or promote the brace-depth state machine already in `scope-components.js` — it's string/comment-safe and self-checks brace balance — into a shared parser module). Regex over compiled CSS is the single most fragile generalization risk in extraction.
- Gains for free: correct nesting, at-rule **conditions** (so tokens defined under `@media (prefers-color-scheme: dark)` / `@layer` / `[data-theme]` are captured as theme variants), `!important`, source position/order.
- Add a **var()/calc() resolver** (alias-chain folding + cycle detection) so `tokens.json` carries `{ raw, resolved }` instead of shipping literal `var(--x)` strings as values (Render had 0 aliases, so this is currently untested and would break on any two-tier system).
- **Generic theme-root discovery:** `probe-css.js` already computes "selectors defining >3 custom props" — promote it from a probe into the extractor and auto-detect `[data-theme]` / `.dark` / `prefers-color-scheme`. Stop hardcoding the four `.theme.*` selectors. Record discovered themes + per-theme token counts (parity report) and **fail loudly if <2 themes** rather than emitting empty blocks that the "all 4 themes present" verify trivially passes.
- Add an **extraction-coverage manifest**: total decls seen / captured / intentionally-skipped, color-format histogram, count of unresolved `var()`/`calc()`. (Spot-check found ~4199 custom-prop defs in raw CSS vs 3108 captured — >1000 silently dropped.)

### D. Verification rigor — the h-12 disaster is a process bug, fix the process

**Verified root cause:** `usage-workflow.js` line 41 baked a wrong human gloss into the shared block — `h-12 = 48px PROMINENT / primary-CTA size (87)` — and the Verify agent in the *same file* (line 104) reuses that **same `${SHARED}`**, so it "verified" against the lie and passed. It took an entire second workflow (`usage-fix-workflow.js`, with hand-transcribed corrected facts and the literal list of 8 broken links "seen in the wild") to unwind it across 6 docs + `spacing.css`.

- **Hard rule: authoring prompts and verification prompts MUST NOT share a facts block.** The verifier receives ONLY `usage-data.json` + `tokens.json` + the authored docs + deterministic audit outputs, with a clean prompt, and re-derives every claim.
- **Delete hand-written "KEY EMPIRICAL FACTS" prose from prompts.** Generate `facts.json` (and a `facts.md`) deterministically from extract-tokens/extract-usage and inject verbatim. The data already disproved the gloss — `rawHeights.h-12=87` AND `squareBox['w-12 h-12']=84` were both present; the disambiguation existed, the prose ignored it.
- **Compute the interpretation deterministically:** flag any `h-N` whose count ≈ its `w-N h-N` square-box count as "icon/avatar box, not control height" and emit it as a typed assertion, so no human can re-summarize it wrong.
- **Per-rule provenance tags (required field):** `OBSERVED(n=,pages=[]) | DERIVED(from=[token/class]) | PRESCRIPTIVE(reason=)`. Verifier **fails** any rule lacking a tag, or tagged OBSERVED with a count absent from `usage-data.json`. Many shipped rules are inventions read as fact (`toggle-on green`, `radio-selected violet`, `space-y-10 cards`, `tooltip inverted`).
- **Stop letting agents transcribe hex.** `interaction-states.md` hand-types `#0088e5 / #b3b3b3 / #af1d27` — exactly what the determinism split forbids. Docs reference token **names** only; inject values from `tokens.json` at assembly; lint any raw hex in a `.md` not matching `tokens.json`.
- **Deterministic doc-lint + link resolver** (extend `verify-refs.js` to walk `.md`): every cited token exists, every cited count matches data, every relative link resolves. A 5-line resolver would have caught all 8 broken cross-links pre-verify.
- **Deterministic audit bundle feeding the verifier:** `contrast.js` (WCAG 2.1 **and** APCA, per theme — **must composite 8-digit alpha hex**; source has **5468** of them — over the surface token; the 4 HC themes exist *for* contrast and are where the audit pays off), `theme-parity.js` (HC differs from base in only ~24% of tokens — document "HC overrides N, rest inherit" rather than implying 4 designed themes), `screenshot-diff.js` (pixelmatch/SSIM source vs rebuilt preview).
- **Representativeness:** report per-rule **page coverage** and down-weight single-page defaults (`settings.html` alone holds 125/278 buttons and the only table/inputs — it dominates several "defaults").

### E. Design-system completeness — mine the dimensions that were authored from thin air

The determinism split currently covers color/type only; motion, shadow, spacing, radius, breakpoints, icons, charts were all **LLM-authored-from-convention** — and several were *wrong because the source actually shipped the real values*.

- **Motion (verified ignored):** source has **12 `@keyframes`** (spin, pulse, ping, shimmer, progress-bar-stripes, timeline-enter, sandbox-*), durations **.1/.15/.2/.3/.5s**, easing **`cubic-bezier(.4,0,.2,1)` ×11**. The extractor parses only custom-props + `@font-face`, so `motion.css` invented `btn-spin 600ms` / `shimmer 1.4s`. Add **`extract-motion.js`** (transitions/keyframes/animation shorthands → `_motion.json`); `gen-tokens.js` emits `motion.css` from it; verify flags any authored duration/easing not traceable to `_motion.json`.
- **Breakpoints (verified fabricated):** source uses modern **range syntax `(width>=…)`** (63 uses) with **non-Tailwind values** (412/540/620/900/920 + a 3060–3960 hero ladder), yet `spacing.css` declares `--bp-sm:40rem … "Tailwind standard."` Add **`extract-breakpoints.js`** parsing both `min-width:` and `(width>=)/(width<=)` + `@container`; emit the actual set.
- **Charts (verified largest family, dropped):** `chart=97` tokens — **bigger than `button=74`** — but 96/97 are `--chart-event-*` markers fed only into iconography. Emit a dedicated `charts.css`, document the event-marker system, and explicitly flag "no categorical series palette found — author one."
- **Icons:** no `extract-icons.js` exists; the lucide mapping was eyeballed. Dedupe inline `<svg>` by path-data hash, record viewBox/size/stroke/fill + counts → `_icons.json` the agent maps to lucide, so coverage is provable.
- **Density:** model `--control-h-*` as a named density axis (compact/comfortable, table row-height) — this implicit gap *was* the source of the h-8/h-10 contradiction.
- **Component inventory from data:** derive the expected component set from `_token-groups.json` (every family ≥N tokens) and **diff against authored recipes** instead of the hardcoded 8-component prompt list. This surfaces uncovered families with real tokens: `stepper(21) tree(9) slider(5) accordion(4) progress(7) date(10) tag(8) skeleton(4) code(14)/logs(88)/ansi(48)`.
- **Content/voice + image policy:** add a `content-guidelines.md` authored from *structure* (casing/length/punctuation) without copying proprietary strings, and an image/asset inventory classifying brand-vs-reusable.

### F. Capture & auth robustness (parameterize + see + interact)

- **Screenshots at capture time** (none exist but favicon): `formats:['screenshot']` + `actions:[{screenshot,fullPage}]` per theme — visual ground truth for the perceptual-diff gate.
- **Scripted interaction pass:** select/textarea/checkbox/radio were all **n=0** in `usage-data.json` (they live behind clicks) yet got authored recipes. Enumerate triggers (`[aria-haspopup]`, `[data-state]`, `role=tab/combobox`, dialog openers, `<summary>`), click each, re-capture expanded DOM as a separate artifact.
- **Multi-viewport** (375/768/1440) to observe real reflow instead of guessing `px-4 → md:px-12` from class names.
- **Subtract the SPA shell before counting** (verified inflation): `dialog=99` (9×11), `navLink=941` (94×11), `actionBar=33` (3×11) are per-page-identical chrome. Compute the cross-page intersection and subtract; frequencies currently over-count the shell 11×.
- **Collapse the fragile marathon loop into one `actions[]` pipeline** (`waitFor`+scroll+click+screenshot+`executeJavascript` returning `outerHTML` + serialized `document.styleSheets` + computed samples) — fewer round-trips, less session death than the loop that crashed.
- **Resilience:** generic bounced-to-login detector (password field appeared OR URL host changed to an IdP — not the hardcoded `'Sign In to Render'` string), a **resumable capture manifest** (per-URL landed URL / status / hash / viewport / theme / auth-state / screenshot path), SPA route-discovery fallback (DOM link-harvest + interactive nav when no sitemap), scroll-to-stable for virtualized lists (`tables=1` because list content never loaded), and a robots/rate-limit/anti-bot policy (throttle `localize.js`'s 8-wide download + escalate `proxy: stealth/auto` on 403/CAPTCHA + abort on a challenge page rather than mining the interstitial).

### G. IP / licensing / ethics — enforced gates, not advisory prose

- **`classify-fonts.js`:** `_fonts.json` stores only family + src filename; the Roobert→Displaay / Neue Montreal→Pangram-Pangram **license calls were latent LLM knowledge** and *will* hallucinate foundry/price on an arbitrary target. Cross-reference Google-Fonts (OFL/Apache) + a bundled commercial-foundry table + system fonts; also scan HTML `<link>` (Google Fonts), `/_next/static/media/*.woff2` (`next/font`, no family in CSS → empty `_fonts.json` → silent licensing failure, the worst IP outcome), and computed `font-family`. **HARD-STOP on `use.typekit.net` / fontawesome** (non-transferable).
- **Pre-capture gate:** fetch + snapshot robots.txt / ToS, require a `scrape_authorization_ack` (the capture logs into a *gated, authenticated* dashboard), record in `PROVENANCE.json`.
- **PII/secret scrub** over authenticated HTML **before any agent reads it** (the snapshot baked in the logged-in user's real services/billing).
- **Output-dir IP audit (blocking):** no non-allowlisted font binaries; no raster / brand-SVG; `NOTICES.md` (OFL copyright lines, lucide ISC) + `PROVENANCE.json` present; "not affiliated" disclaimer injected (don't leave to agent discretion); **n-gram check vs source CSS** to catch verbatim paste; brand-name/product-label genericization scan.
- **`usage: internal | shipping` mode:** in shipping mode force token renaming (namespaced) + an accent-hue/scale divergence step — verbatim token *names* + value-exact reproduction is the "selection-and-arrangement" most exposed to trade-dress.

### H. Skill packaging & orchestration

- **`SKILL.md`** with YAML frontmatter + trigger phrases ("clone/extract a design system from a website", "reverse-engineer tokens from a URL"), the playbook rewritten as imperative steps (not "we ran").
- **`run.config.json`** threaded into both Node scripts (argv/env) and prompts: `{ targetName, urls[], authMode, captureDir, outDir, framework, namingStrategy, scopeClass, themeSelectors[], fontRoleMap, consumerTokenNames, componentInventory[], rigorProfile, usageMode }`. Today every script hardcodes Render: host (`localize.js`), the 4 theme selectors (`extract-tokens.js`), font remaps (`gen-tokens.js`), `.vds` (`scope-components.js`), and the Tailwind `h-(8|9|10|12|14)` / `w-(3..12)` allowlists (`extract-usage.js`) that match **nothing** on a rem/BEM/CSS-in-JS site and silently yield empty "no-evidence" guidelines.
- **Framework adapters:** `tailwind-shadcn` (current) | `plain-css` | `css-modules` | `styled-components` (theme object + ThemeProvider) | `tokens-only`. Each defines its own assemble step + "Using this in X" README section.
- **Phase DAG with gates:** capture → extract → gen-tokens → **[verify-refs gate]** → build → **[verify gate]** → usage → **[verify gate]**; refuse a downstream phase if inputs absent or a gate failed.
- **Generic remediation loop:** verify agent emits a structured punch list → a **generic fix agent** consumes it. Replace the one-off `usage-fix-workflow.js` (which hand-transcribes one run's mistakes).
- **Standard sub-agent return contract** `{ filesWritten[], findings[], warnings[] }` so the orchestrator detects agents that wrote nothing.
- **Document the runner:** these workflows export `meta` and run under a custom DSL (`agent()/parallel()/phase()/log()`), **not** plain `node`. SKILL.md must state the launch command and the write-files-return-summaries contract.
- **Guaranteed output manifest** validated at the end (`tokens/*.css`, `tokens.json` (consider W3C DTCG), `index.css`, `components/*.{css,md}`, `foundations/**`, `preview/{index,explorer}.html`, `README.md`, `PROVENANCE.json`, `NOTICES.md`, `IP-REPORT.md`), plus `--plan` (dry-run DAG + sub-agent count) and resume semantics (`outDir/.extract-state.json`).

### Breaks-on (where current scripts fail, with the handling)

| Target trait | What breaks | Handle |
|---|---|---|
| **Tailwind/utility-compiled (no semantic tokens)** | `extract-tokens` → empty `themeVars{}`; FAMILY class regex matches nothing; `gen-tokens` emits empty `colors.css` | computed-style harvest + value-frequency clustering → synthesized token layer, labeled "derived" |
| **CSS-in-JS (styled-components/emotion, hashed classes)** | `localize.js` only fetches `<link>` files, never runtime-injected `<style>`; hashed names are non-semantic so the class→token map is meaningless | serialize `document.styleSheets` (incl. injected `<style>`) via `executeJavascript`; derive semantics from computed styles keyed by tag/role |
| **oklch / hsl / color-mix / relative-color** | swatch explorer + any contrast math assume hex; one color in two syntaxes fragments into two tokens | resolve via `getComputedStyle`; store `{authored, resolvedRgb}`; normalize before dedupe |
| **8-digit alpha hex (5468 in source!)** | naive WCAG ratio is wrong (alpha not composited) | composite over the surface token before computing contrast |
| **Nested `@media`/`@container`/`@layer` (104/87/1 here)** | flat brace regex shatters rules into broken selector fragments | real AST parser (postcss/csstree); capture at-rule condition as theme key |
| **`var()`/`calc()` chains, aliased tokens** | ships literal `var(--x)`/`calc(...)` as the "value" (untested — Render had 0) | alias resolver + cycle detection + constant `calc` folding; or computed fallback |
| **Multiple stylesheets / cascade / `!important` (76 here)** | `readdir`-order concat + independent rule capture picks an arbitrary winner | preserve real `<link>`/`@import` order + specificity + `!important`, or defer to computed |
| **Inline / atomic CSS (Stylex/Panda/vanilla-extract)** | `style=""` and single-property atomic classes ignored | harvest inline styles + atomic→declaration maps from computed styles |
| **Shadow DOM / web components** | outerHTML regex + file CSS scan never pierce shadow roots / `adoptedStyleSheets` | recursively walk `element.shadowRoot` + `adoptedStyleSheets` via `executeJavascript`; else flag out-of-scope |
| **No theme classes (single `:root` / `[data-theme]` / `prefers-color-scheme`)** | 4 hardcoded `.theme.*` selectors → empty maps; 4-theme verify "passes" against emptiness | auto-discover theme roots; emit N blocks; fail if <2 found |
| **Non-Tailwind spacing / range breakpoints (412/540/900…, `width>=`)** | `h-(8|9|10|12|14)`/`w-` allowlists match nothing → empty usage-data, silent; breakpoint regex misses `(width>=)` | measure control heights/padding from computed styles; parse both media forms |
| **Minified single-line CSS** | `grep -c` reads 1 (motion/keyframes all "count 1") | match-extraction (`matchAll`/`-o`), comment/string-safe, self-test on minified input |
| **Adobe Fonts / `next/font` / CDN Google Fonts** | `extract-tokens` keys off `@font-face` in CSS → empty `_fonts.json`, licensing silently skipped or hallucinated | scan HTML `<link>`, `/_next/static/media`, computed `font-family`; HARD-STOP on Typekit |
| **Auth: SSO / magic-link / soft paywall / session death** | `'Sign In to Render'` string detector defeated; partial capture silently narrows evidence | generic detector (password field / IdP host / known content missing) + resumable queue; record captured-vs-intended page count and down-rank confidence |
| **Anti-bot / Cloudflare interstitial** | `localize.js` downloads the challenge page; extractor mines the wall's tokens | detect challenge signatures, escalate `proxy`, abort + flag |
| **Virtualized / infinite lists, gated content** | whole component families never enter the DOM (`tables=1`) | scroll-to-stable + interaction expansion before mining; emit observed-vs-not-observed list |

### Skill-impact note

The current 8 scripts are ~one genuinely reusable module (`scope-components.js`'s brace-depth parser) and seven Render-specific ones. Generalization is **two extraction strategies + a router**, not a coat of paint: (1) the token-driven path (today, hardened with a real parser + generic theme discovery), and (2) a computed-style harvest + synthesis path for everything else, both emitting the **same `tokens.json` shape** so the downstream gen/verify scripts stay identical. The decisive process change is making the **determinism split a hard machine boundary per dimension** (each of color/type/spacing/radius/shadow/motion/breakpoints/icons/charts is either MINED-from-`*.json` or AUTHORED-because-absent-and-stamped), and **structurally separating authoring from verification inputs** — those two changes alone would have prevented the h-12 artifact, the fabricated breakpoints, and the invented motion values, and are what make the skill trustworthy on a site nobody has inspected by hand.
