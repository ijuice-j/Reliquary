// Shared CSS walker for the extractor. Comment- and string-safe, at-rule-aware,
// brace-depth state machine — handles nested @media/@supports/@container/@layer
// and CSS nesting, which a flat /([^{}]+){([^{}]*)}/ regex shatters.
//
// If `postcss` is installed it is NOT required — this is the dependency-free
// fallback that all extractor scripts use. API:
//   walkRules(css, visit)  visit({ selectors, decls, atChain, parentSelectors })
//   parseDeclarations(body) -> { prop: value }
//   collectVarSelectors(css) -> [{ selector, vars:{ '--x': value } }]   (theme roots)
//   fontFaces(css) -> [ decls ]
//   classDeclMap(css, filterRe?) -> [{ selectors, decls }]   (semantic class rules)

const NESTED_AT = /^@(media|supports|container|document|layer)\b/i; // children are rules
const DECL_AT = /^@(font-face|page|property|counter-style|font-feature-values)\b/i; // children are decls

function findDeclColon(seg) {
  let depth = 0;
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === ":" && depth === 0) return i;
  }
  return -1;
}

function splitTopCommas(s) {
  const out = []; let depth = 0, cur = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    if (c === "," && depth === 0) { out.push(cur.trim()); cur = ""; }
    else cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function parseDeclarations(body) {
  const out = {};
  // split on ; respecting strings/comments/parens
  const segs = []; let buf = "", i = 0, depth = 0;
  while (i < body.length) {
    const c = body[i];
    if (c === "/" && body[i + 1] === "*") { const e = body.indexOf("*/", i + 2); i = e < 0 ? body.length : e + 2; continue; }
    // Escaped char outside a string (e.g. --tw-content:"\'\'"): consume both, so an escaped
    // quote can never be mistaken for a string opener. Same desync bug as in walkRules.
    if (c === "\\") { buf += body.slice(i, i + 2); i += 2; continue; }
    if (c === '"' || c === "'") { let j = i + 1; while (j < body.length) { if (body[j] === "\\") { j += 2; continue; } if (body[j] === c) { j++; break; } j++; } buf += body.slice(i, j); i = j; continue; }
    if (c === "(") depth++; else if (c === ")") depth--;
    if (c === ";" && depth === 0) { segs.push(buf); buf = ""; i++; continue; }
    buf += c; i++;
  }
  if (buf.trim()) segs.push(buf);
  for (const seg of segs) {
    const s = seg.replace(/\/\*[\s\S]*?\*\//g, "").trim();
    if (!s || s[0] === "@") continue;
    const idx = findDeclColon(s);
    if (idx > 0) out[s.slice(0, idx).trim()] = s.slice(idx + 1).trim();
  }
  return out;
}

function walkRules(css, visit) {
  const stack = [{ kind: "root", decls: {}, selectors: [] }];
  const top = () => stack[stack.length - 1];
  const atChain = () => stack.filter(f => f.kind === "atrule").map(f => ({ name: f.atName, params: f.params }));
  const parentSelectors = () => stack.filter(f => f.kind === "rule").flatMap(f => f.selectors);
  let buf = "", i = 0; const n = css.length;

  const flushDecl = () => {
    const s = buf.replace(/\/\*[\s\S]*?\*\//g, "").trim(); buf = "";
    if (!s || s[0] === "@") return;
    const idx = findDeclColon(s);
    if (idx > 0) top().decls[s.slice(0, idx).trim()] = s.slice(idx + 1).trim();
  };

  while (i < n) {
    const c = css[i];
    if (c === "/" && css[i + 1] === "*") { const e = css.indexOf("*/", i + 2); buf += css.slice(i, e < 0 ? n : e + 2); i = e < 0 ? n : e + 2; continue; }
    // A backslash escape OUTSIDE a string. Tailwind arbitrary-value class names are full of
    // these: `.shadow-\[...theme\(\"colors\.neutral\.50\"\)\]` — that `\"` is an escaped
    // literal in a SELECTOR, not a string delimiter. Without this, the next branch opens a
    // string on it and scans thousands of chars for a closing quote, swallowing entire rule
    // blocks (this is what hid every @font-face and left the font/IP gate with nothing to check).
    if (c === "\\") { buf += css.slice(i, i + 2); i += 2; continue; }
    if (c === '"' || c === "'") { let j = i + 1; while (j < n) { if (css[j] === "\\") { j += 2; continue; } if (css[j] === c) { j++; break; } j++; } buf += css.slice(i, j); i = j; continue; }
    if (c === "{") {
      const prelude = buf.trim(); buf = "";
      if (prelude[0] === "@" && NESTED_AT.test(prelude)) {
        const name = prelude.match(/^@([a-z-]+)/i)[1].toLowerCase();
        stack.push({ kind: "atrule", atName: name, params: prelude.replace(/^@[a-z-]+\s*/i, ""), decls: {}, selectors: [] });
      } else if (prelude[0] === "@" && DECL_AT.test(prelude)) {
        stack.push({ kind: "rule", selectors: [prelude.match(/^@[a-z-]+/i)[0].toLowerCase()], decls: {}, isAtRule: true });
      } else if (prelude[0] === "@") { // unknown at-rule with a block (e.g. @keyframes) — treat children as rules
        stack.push({ kind: "atrule", atName: (prelude.match(/^@([a-z-]+)/i) || [, "at"])[1].toLowerCase(), params: prelude.replace(/^@[a-z-]+\s*/i, ""), decls: {}, selectors: [] });
      } else {
        stack.push({ kind: "rule", selectors: splitTopCommas(prelude), decls: {} });
      }
      i++; continue;
    }
    if (c === "}") {
      flushDecl();
      const f = top();
      if (f.kind === "rule" && Object.keys(f.decls).length) {
        visit({ selectors: f.selectors, decls: f.decls, atChain: atChain(), parentSelectors: parentSelectors().filter(s => !f.selectors.includes(s)) });
      }
      if (stack.length > 1) stack.pop();
      i++; continue;
    }
    if (c === ";") { flushDecl(); i++; continue; }
    buf += c; i++;
  }
}

function collectVarSelectors(css, minVars = 3) {
  const bySel = {};
  walkRules(css, ({ selectors, decls }) => {
    const vars = Object.fromEntries(Object.entries(decls).filter(([k]) => k.startsWith("--")));
    if (Object.keys(vars).length >= minVars) {
      for (const sel of selectors) {
        bySel[sel] = bySel[sel] || {};
        Object.assign(bySel[sel], vars);
      }
    }
  });
  return Object.entries(bySel).map(([selector, vars]) => ({ selector, vars }));
}

function fontFaces(css) {
  const out = [];
  walkRules(css, ({ selectors, decls }) => { if (selectors.includes("@font-face")) out.push(decls); });
  return out;
}

function classDeclMap(css, filterRe) {
  const out = [];
  walkRules(css, ({ selectors, decls }) => {
    for (const sel of selectors) {
      if (sel[0] !== ".") continue;
      if (filterRe && !filterRe.test(sel)) continue;
      out.push({ sel, decls });
    }
  });
  return out;
}

module.exports = { walkRules, parseDeclarations, collectVarSelectors, fontFaces, classDeclMap, splitTopCommas };
