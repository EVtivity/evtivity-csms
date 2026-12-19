// The one-copy guard of the load management rules: every load management
// decision lives in @evtivity/load-rules, and no other code may define it
// again. Three checks over every source file outside that package:
//
// 1. Names: no function, and no top-level constant, carries the name of a
//    value the package exports.
// 2. Function fingerprints: no function body has the token shape of a
//    function in the package. Identifiers and literals are replaced by
//    placeholders and comments and spacing dropped, so a copy that was
//    renamed, reformatted or given other numbers or strings still matches; a
//    match whose literals differ is reported as a variant. Bodies under
//    MIN_TOKENS tokens are left out: the next shorter shapes in the package
//    (one-line type guards and unit conversions, 22 tokens and less) are
//    shared by dozens of unrelated CSMS helpers.
// 3. File fingerprints: no file has the token shape of a package file.

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

export const MIN_TOKENS = 23;

const SKIP_DIRS = new Set(['node_modules', 'dist', 'generated', 'coverage', '.bundle-check']);

/** Every .ts, .tsx, .mts, .mjs, .js and .cjs file under `dir`. */
export function codeFiles(dir) {
  const out = [];
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    // fail-open: a folder that does not exist holds no code to scan
    return out;
  }
  for (const name of names) {
    if (SKIP_DIRS.has(name) || name.startsWith('.test-gen-')) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...codeFiles(full));
    else if (/\.(ts|tsx|mts|mjs|js|cjs)$/.test(name) && !name.endsWith('.d.ts')) out.push(full);
  }
  return out.sort();
}

function parse(file, text) {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
}

const LITERALS = new Set([
  ts.SyntaxKind.NumericLiteral,
  ts.SyntaxKind.BigIntLiteral,
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.RegularExpressionLiteral,
]);

/**
 * The token shape of a code fragment: identifiers as `$`, everything else as
 * written; with `masked`, every number, string and regular expression literal
 * as `#` too.
 */
export function tokenShape(text, isTsx = false, masked = false) {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    true,
    isTsx ? ts.LanguageVariant.JSX : ts.LanguageVariant.Standard,
    text,
  );
  const tokens = [];
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
    if (kind === ts.SyntaxKind.Identifier) tokens.push('$');
    else if (masked && LITERALS.has(kind)) tokens.push('#');
    else tokens.push(scanner.getTokenText());
  }
  return tokens;
}

const hash = (tokens) => createHash('sha256').update(tokens.join(' ')).digest('hex');

function functionName(node) {
  if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.name != null) {
    return node.name.getText();
  }
  if (
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
    ts.isVariableDeclaration(node.parent)
  ) {
    return node.parent.name.getText();
  }
  return null;
}

/**
 * Each named function in a file: its name, line, body fingerprint with the
 * literals masked (null when too short) and with the literals as written.
 * `exact` is computed on first read: the guard needs it only for a body whose
 * masked fingerprint matches a rules function, so most bodies are scanned
 * once. `source` is the file already parsed, when the caller has it.
 */
export function functionsOf(file, text, source = parse(file, text)) {
  const isTsx = file.endsWith('.tsx');
  const out = [];
  const visit = (node) => {
    const name = functionName(node);
    if (name != null && node.body != null) {
      const body = node.body.getText(source);
      const shape = tokenShape(body, isTsx, true);
      let exact;
      out.push({
        name,
        line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        fingerprint: shape.length >= MIN_TOKENS ? hash(shape) : null,
        get exact() {
          exact ??= hash(tokenShape(body, isTsx));
          return exact;
        },
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

/** The top-level constant, class and enum names a file declares. */
export function topLevelConstants(file, text, source = parse(file, text)) {
  const out = [];
  for (const st of source.statements) {
    if ((ts.isClassDeclaration(st) || ts.isEnumDeclaration(st)) && st.name != null) {
      out.push(st.name.text);
    }
    if (!ts.isVariableStatement(st)) continue;
    for (const d of st.declarationList.declarations) {
      if (ts.isIdentifier(d.name)) out.push(d.name.text);
    }
  }
  return out;
}

/** The value names a file exports (functions, constants, classes), types left out. */
export function exportedValueNames(file, text) {
  const source = parse(file, text);
  const out = [];
  for (const st of source.statements) {
    const exported = ts.canHaveModifiers(st)
      ? (ts.getModifiers(st) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
      : false;
    if (!exported) continue;
    if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) out.push(d.name.text);
      }
    } else if (
      (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st) || ts.isEnumDeclaration(st)) &&
      st.name != null
    ) {
      out.push(st.name.text);
    }
  }
  return out;
}

/**
 * What the rules package holds: its exported value names (with their module),
 * the fingerprints of its function bodies and of its files.
 */
export function rulesInventory(rulesSrc) {
  const names = new Map();
  const functions = new Map();
  const files = new Map();
  for (const file of codeFiles(rulesSrc)) {
    const rel = path.relative(rulesSrc, file);
    if (rel.split(path.sep).includes('__tests__') || rel === 'index.ts') continue;
    const text = readFileSync(file, 'utf8');
    for (const name of exportedValueNames(file, text)) names.set(name, rel);
    for (const fn of functionsOf(file, text)) {
      if (fn.fingerprint != null) {
        functions.set(fn.fingerprint, { label: `${rel}#${fn.name}`, exact: fn.exact });
      }
    }
    files.set(hash(tokenShape(text, false, true)), rel);
  }
  return { names, functions, files };
}

/**
 * Every place outside the rules package that defines a rules name again or
 * holds a copy of a rules function or file, as `<file>:<line> <what>` lines.
 * `files` are the files to scan, `root` makes their paths relative, and
 * `allowedNames` maps `<file>#<name>` to the reason a same-name definition
 * is not a copy.
 */
export function duplicateFindings({ rulesSrc, files, root, allowedNames = {} }) {
  const inventory = rulesInventory(rulesSrc);
  const findings = [];
  for (const file of files) {
    const rel = path.relative(root, file).split(path.sep).join('/');
    const text = readFileSync(file, 'utf8');
    // One parse per file, shared by the function and constant checks.
    const source = parse(file, text);
    const fileModule = inventory.files.get(hash(tokenShape(text, file.endsWith('.tsx'), true)));
    if (fileModule != null) findings.push(`${rel}:1 copy of the file ${fileModule}`);
    for (const fn of functionsOf(file, text, source)) {
      if (allowedNames[`${rel}#${fn.name}`] != null) continue;
      const copied = fn.fingerprint == null ? undefined : inventory.functions.get(fn.fingerprint);
      if (copied != null) {
        const how = copied.exact === fn.exact ? 'copies' : 'is a variant of (other literals)';
        findings.push(`${rel}:${String(fn.line)} ${fn.name} ${how} ${copied.label}`);
      } else if (inventory.names.has(fn.name)) {
        findings.push(
          `${rel}:${String(fn.line)} ${fn.name} redefines ${inventory.names.get(fn.name)}#${fn.name}`,
        );
      }
    }
    for (const name of topLevelConstants(file, text, source)) {
      if (inventory.names.has(name) && allowedNames[`${rel}#${name}`] == null) {
        if (findings.some((f) => f.startsWith(`${rel}:`) && f.includes(` ${name} `))) continue;
        findings.push(`${rel} ${name} redefines ${inventory.names.get(name)}#${name}`);
      }
    }
  }
  return findings;
}
