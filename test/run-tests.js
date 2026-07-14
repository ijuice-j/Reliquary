// run-tests.js — regression tests for the bugs the first real end-to-end run surfaced.
// Dependency-free. Run with:  node test/run-tests.js
//
// These guard the two things that made that run dangerous rather than merely broken:
//   1. the CSS walker desyncing on escaped quotes (which zeroed @font-face)
//   2. a zero result passing silently (which let a gate approve on no evidence)

"use strict";

const assert = require("assert");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { walkRules, fontFaces, classDeclMap } = require("../scripts/lib/css-parse");

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    failures.push({ name, e });
    console.log(`  FAIL ${name}\n       ${e.message.split("\n")[0]}`);
  }
}

// ---------------------------------------------------------------- css-parse
console.log("\ncss-parse — escaped quotes outside strings");

// The real shape that broke it: a Tailwind arbitrary-value selector carrying an ESCAPED quote.
// `\"` there is a literal in a SELECTOR, not a string delimiter. Treating it as one opens a
// phantom string that runs until the next quote — in the real capture, 41,371 chars later —
// swallowing every rule in between, including all the @font-face blocks.
const TAILWIND_ESCAPE_CSS = `
.shadow-\\[0_2px_2px_theme\\(\\"colors\\.neutral\\.50\\"\\)\\]{--tw-shadow:0 2px 2px #fff}
@font-face{font-family:Inter Variable;font-weight:100 900;src:url(/f/inter.woff2)}
@font-face{font-family:Paper Mono;font-weight:400;src:url(/f/paper.woff2)}
.after-the-escape{color:red}
`;

test("finds @font-face AFTER an escaped-quote selector (the 41k-char swallow)", () => {
  const faces = fontFaces(TAILWIND_ESCAPE_CSS);
  assert.strictEqual(faces.length, 2, `expected 2 @font-face, got ${faces.length}`);
  const fams = faces.map((f) => (f["font-family"] || "").replace(/["']/g, ""));
  assert.deepStrictEqual(fams.sort(), ["Inter Variable", "Paper Mono"]);
});

test("still reaches rules after the escaped-quote selector", () => {
  const rules = classDeclMap(TAILWIND_ESCAPE_CSS);
  assert.ok(
    rules.some((r) => r.sel === ".after-the-escape"),
    "the rule following the escaped selector was swallowed"
  );
});

test("a real quoted string is still treated as a string", () => {
  const seen = [];
  walkRules(`.a{content:"} .not-a-rule{color:red}"}`, ({ selectors }) => seen.push(...selectors));
  assert.deepStrictEqual(seen, [".a"], "a brace inside a quoted string must not open a rule");
});

test("escaped quote inside a declaration value does not desync", () => {
  const rules = classDeclMap(`.q{--tw-content:"\\'\\'";color:blue}\n.next{color:red}`);
  assert.ok(rules.some((r) => r.sel === ".next"), "desynced on an escaped quote in a value");
});

// ---------------------------------------------------------------- expect/done
console.log("\nexpect — a zero result is a hard failure");

// Drive lib/expect through a child process, because `done()` calls process.exit(1).
function runExpect(value, allowZero) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reliquary-test-"));
  const script = path.join(dir, "probe.js");
  const lib = path.join(__dirname, "..", "scripts", "lib", "expect.js").replace(/\\/g, "/");
  fs.writeFileSync(
    script,
    `const { expect, done } = require(${JSON.stringify(lib)});\n` +
    `const cfg = ${JSON.stringify({ allowZero: allowZero || undefined })};\n` +
    `expect(cfg, "fonts.faceCount", ${value}, "a zero here means the walker is broken");\n` +
    `done(cfg, "probe");\n`
  );
  try {
    const out = execFileSync(process.execPath, [script], { encoding: "utf8", stdio: "pipe" });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status, out: (e.stdout || "") + (e.stderr || "") };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("non-zero passes (exit 0)", () => {
  const r = runExpect(9);
  assert.strictEqual(r.code, 0, "a non-zero count must not fail");
  assert.ok(/\[ok\]\s+fonts\.faceCount = 9/.test(r.out));
});

test("ZERO fails hard (exit 1) — this is the whole point", () => {
  const r = runExpect(0);
  assert.strictEqual(r.code, 1, "a zero must abort, not warn");
  assert.ok(/came back ZERO/.test(r.out), "must explain what a zero means");
});

test("the failure message tells you how to waive it", () => {
  const r = runExpect(0);
  assert.ok(/allowZero/.test(r.out), "must point at the escape hatch");
  assert.ok(/fonts\.faceCount/.test(r.out), "must name the key to waive");
});

test("an explicit, REASONED waiver passes", () => {
  const r = runExpect(0, { "fonts.faceCount": "system font stack only — verified by hand" });
  assert.strictEqual(r.code, 0, "a waived zero must pass");
  assert.ok(/\[waived\]/.test(r.out), "a waiver must be echoed, so it cannot rot quietly");
});

test("a waiver for a DIFFERENT key does not silence this one", () => {
  const r = runExpect(0, { "something.else": "unrelated" });
  assert.strictEqual(r.code, 1, "waivers must be per-key, not global");
});

// ---------------------------------------------------------------- report
console.log(
  `\n${failures.length ? "FAILED" : "PASSED"} — ${passed} passed, ${failures.length} failed\n`
);
if (failures.length) {
  for (const f of failures) console.error(`${f.name}\n${f.e.stack}\n`);
  process.exit(1);
}
