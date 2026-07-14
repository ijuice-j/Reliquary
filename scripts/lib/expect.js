// expect.js — a zero result is a HARD FAILURE, not a warning.
//
// WHY THIS EXISTS
//   Every bug the first real end-to-end run surfaced shared one pathology: a script found
//   nothing, printed a warning, and passed. The determinism split catches AGENTS who fabricate
//   (doc-lint caught them inventing --color-kumo-subtle; the usage verifier caught OBSERVED
//   tags on data facts.json does not contain). It was blind to SCRIPTS coming up empty.
//
//   The worst case was not a crash. It was `@font-face: 0` — caused by an escape-handling bug
//   in the CSS walker — which meant the Phase 6 licensing gate had an EMPTY LIST to inspect,
//   found no commercial fonts in it, and reported PASS. A guardrail that silently inspects
//   nothing is worse than no guardrail, because it manufactures false confidence. That run
//   would have shipped Cloudflare's proprietary Paper Mono.
//
//   So: mined quantities that must be non-zero for the pipeline to mean anything now ABORT the
//   script. A gate may only report PASS on evidence it actually has.
//
// LEGITIMATE ZEROS
//   Some zeros are real: a target using only system fonts has no @font-face; a target with no
//   charts has no chart tokens. The escape hatch therefore requires a WRITTEN REASON, not a
//   boolean — waiving a check should be a deliberate, reviewable act, not a silent `true`:
//
//     "allowZero": {
//       "fonts.faceCount": "target loads no webfonts; system stack only — checked by hand in
//                           capture/static/*.css on 2026-07-14"
//     }
//
//   A waiver is echoed on every run, so it cannot rot quietly.
//
// USAGE
//   const { expect, done } = require("./lib/expect");
//   expect(cfg, "tokens.customProperties", n, "No custom properties parsed. On a token-driven
//                                              target this means the CSS walker is broken.");
//   ... more expects ...
//   done(cfg, "extract-tokens");   // exits 1 if any expectation failed

"use strict";

const state = [];

/**
 * Record an expectation that `value` is non-zero.
 * @param {object} cfg    the run config (read for cfg.allowZero)
 * @param {string} key    dotted id, e.g. "fonts.faceCount" — this is what a waiver names
 * @param {number} value  the mined quantity
 * @param {string} means  what a ZERO would mean. Write the diagnosis, not the symptom.
 */
function expect(cfg, key, value, means) {
  const n = Number(value) || 0;
  const waiver = (cfg && cfg.allowZero && cfg.allowZero[key]) || null;
  state.push({ key, value: n, means, waiver });
  return n;
}

/**
 * Report every expectation and exit(1) if any hit zero without a waiver.
 * @param {object} cfg     the run config
 * @param {string} script  name, for the message
 */
function done(cfg, script) {
  const zeros = state.filter((e) => e.value === 0);
  const waived = zeros.filter((e) => e.waiver);
  const failed = zeros.filter((e) => !e.waiver);

  for (const e of state.filter((x) => x.value > 0)) {
    console.log(`  [ok]      ${e.key} = ${e.value}`);
  }
  for (const e of waived) {
    console.log(`  [waived]  ${e.key} = 0 — ${e.waiver}`);
  }

  if (!failed.length) {
    state.length = 0;
    return;
  }

  console.error(
    `\n[${script}] FAILED — ${failed.length} mined quantity/quantities came back ZERO.\n\n` +
    `A zero here is not "nothing to do". It is the signature of a broken extractor, and every\n` +
    `downstream gate would inspect an empty list, find no problems in it, and report PASS.\n`
  );
  for (const e of failed) {
    console.error(`  ${e.key} = 0`);
    console.error(`    ${e.means}\n`);
  }
  console.error(
    `If a zero is genuinely correct for this target, waive it EXPLICITLY in run.config.json\n` +
    `with a reason — and satisfy yourself it is true first:\n\n` +
    `  "allowZero": {\n` +
    failed.map((e) => `    ${JSON.stringify(e.key)}: "why this is legitimately zero"`).join(",\n") +
    `\n  }\n`
  );
  state.length = 0;
  process.exit(1);
}

/** Test seam: drop recorded expectations without reporting. */
function reset() {
  state.length = 0;
}

module.exports = { expect, done, reset };
