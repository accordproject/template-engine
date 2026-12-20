/**
 * The decision 7 lint, widened by decision 14: runtime logic writes no
 * prose built from data. Notifications, effects, responses and declines
 * carry fixed text and typed fields, and observers or the host render
 * them; words that matter are drafted from a text template with
 * self.draft.
 *
 * It flags, in a template's runtime code, any string built from a value
 * that is not a literal:
 *   - a template literal with a `${…}` substitution;
 *   - `+` with a string-literal operand and a non-literal operand;
 *   - `.concat(…)` on or with a string literal, and a non-literal.
 * Formatted dates and amounts (gbp, longDate, toISOString, Intl.*, …) are
 * still named in the finding, but a party name or a period is flagged the
 * same way.
 *
 * Runtime code is the template's logic/logic.ts, and the declarations of
 * any other module in its logic/ directory (logic/helpers.ts,
 * logic/reminders.ts, …) that logic.ts imports, directly or through other
 * declarations it reaches. A helper that only the text's formulas use is
 * drafting, not runtime, and is not linted; nor is a text template (one
 * with no logic/logic.ts), whose helpers are only for its formulas.
 *
 * Exempt, because the string is an identifier or a diagnostic, not prose:
 *   1. An id or key: the string is the value of a property, or the
 *      initialiser of a variable, named `id`, `key` or `ref`, or ending in
 *      `Id`, `Key` or `Ref`, optionally followed by `Of` (orderId, lineId,
 *      effectId, approvalId, requestId, …); or it is the return value of a
 *      function so named (an id-building helper, e.g. `consentApprovalIdOf`).
 *   2. A map key: the index of an element access (`state.orders[`${a}/${b}`]`)
 *      or the first argument of a Map's get, set, has or delete.
 *   3. A Fault's message: the argument of `new Error(…)` (or any `…Error`).
 *      A thrown error is a Fault; conformance compares only that a step
 *      faulted, never its message, and no observer renders it.
 * The exemption follows the string up through parentheses, `?:`, `??`,
 * `||`, `as` and `!`, and no further.
 *
 *   npx tsx scripts/lint-runtime-text.ts [templateDir…]
 *       lints the given template directories (default: samples/* here);
 *       exits 1 and lists each finding.
 *
 * test/lint-runtime-text.test.ts runs it as part of `npm test`.
 */
import { existsSync, globSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { repoPath } from '../src/engine/models.js';

/** Calls that format a date or an amount as text (named in a finding, when the value is one). */
export const FORMATTERS = new Set([
  'gbp', 'pct', 'longDate', 'shortDate', 'formatDateTime', 'formatDate', 'formatAmount',
  'toISOString', 'toFixed', 'toPrecision', 'toLocaleString', 'toLocaleDateString', 'toLocaleTimeString', 'toUTCString', 'toDateString',
]);

/** A property, variable or function with one of these names holds an id or key, not prose (exemption 1). */
export const ID_NAME = /(^(id|key|ref)|[a-z0-9](Id|Key|Ref))(Of)?$/;

export interface Finding {
  file: string;
  line: number;
  /** The string expression, whitespace collapsed, at most 120 characters. */
  text: string;
  /** The first non-literal value it is built from. */
  value: string;
  /** The formatter that value calls, if it is a formatted date or amount. */
  formatter?: string;
}

/** The first formatter call inside a node, if any (an Intl.* constructor or call counts as one). */
function formatterIn(node: ts.Node): string | undefined {
  let found: string | undefined;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
      const callee = n.expression;
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
      if (name && FORMATTERS.has(name)) found = name;
      else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'Intl') found = `Intl.${callee.name.text}`;
    }
    if (!found) ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

const isStringLit = (n: ts.Node): boolean => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);
const isStringy = (n: ts.Node): boolean => isStringLit(n) || ts.isTemplateExpression(n);
/** A literal, or a `+` of literals: built from no value. */
const isLiteral = (n: ts.Node): boolean =>
  isStringLit(n) || ts.isNumericLiteral(n) ||
  (ts.isParenthesizedExpression(n) && isLiteral(n.expression)) ||
  (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken && isLiteral(n.left) && isLiteral(n.right));

const nameText = (n: ts.Node | undefined): string | undefined =>
  n && (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isPrivateIdentifier(n)) ? n.text : undefined;

const MAP_METHODS = new Set(['get', 'set', 'has', 'delete']);

/** Which exemption, if any, the string expression `n` falls under. */
function exemption(n: ts.Node): string | undefined {
  let child: ts.Node = n;
  let p = n.parent;
  // Up through wrappers that pass the value on unchanged, or choose between values.
  while (
    p && (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isNonNullExpression(p) || ts.isSatisfiesExpression(p) ||
      (ts.isConditionalExpression(p) && p.condition !== child) ||
      (ts.isBinaryExpression(p) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(p.operatorToken.kind)))
  ) {
    child = p;
    p = p.parent;
  }
  if (!p) return undefined;
  if (ts.isPropertyAssignment(p) && p.initializer === child && ID_NAME.test(nameText(p.name) ?? '')) return 'id';
  if (ts.isVariableDeclaration(p) && p.initializer === child && ID_NAME.test(nameText(p.name) ?? '')) return 'id';
  if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken && p.right === child) {
    const target = ts.isPropertyAccessExpression(p.left) ? p.left.name.text : ts.isIdentifier(p.left) ? p.left.text : undefined;
    if (ID_NAME.test(target ?? '')) return 'id';
  }
  if (ts.isElementAccessExpression(p) && p.argumentExpression === child) return 'map key';
  if (ts.isCallExpression(p) && p.arguments[0] === child && ts.isPropertyAccessExpression(p.expression) && MAP_METHODS.has(p.expression.name.text)) return 'map key';
  if ((ts.isNewExpression(p) || ts.isCallExpression(p)) && p.arguments?.includes(child as ts.Expression) && /Error$/.test(nameText(p.expression) ?? '')) return 'fault';
  // The return value of an id-building function.
  const fn = ts.isReturnStatement(p) ? enclosingFunction(p) : ts.isArrowFunction(p) && p.body === child ? p : undefined;
  if (fn && ID_NAME.test(functionName(fn) ?? '')) return 'id';
  return undefined;
}

function enclosingFunction(n: ts.Node): ts.FunctionLikeDeclaration | undefined {
  for (let p = n.parent; p; p = p.parent) if (ts.isFunctionLike(p)) return p as ts.FunctionLikeDeclaration;
  return undefined;
}

function functionName(fn: ts.FunctionLikeDeclaration): string | undefined {
  if (fn.name) return nameText(fn.name);
  const p = fn.parent;
  if (ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p)) return nameText(p.name);
  return undefined;
}

/** The strings the given nodes (default: the whole source) build from data. */
export function lintRuntimeText(source: string, file = 'logic.ts', only?: (sf: ts.SourceFile) => readonly ts.Node[]): Finding[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const out: Finding[] = [];
  const report = (n: ts.Node, value: ts.Node) => {
    if (exemption(n)) return;
    const { line } = sf.getLineAndCharacterOfPosition(n.getStart(sf));
    const formatter = formatterIn(n);
    out.push({
      file, line: line + 1, text: n.getText(sf).replace(/\s+/g, ' ').slice(0, 120), value: value.getText(sf).replace(/\s+/g, ' ').slice(0, 60),
      ...(formatter ? { formatter } : {}),
    });
  };
  const visit = (n: ts.Node): void => {
    if (ts.isTemplateExpression(n)) {
      report(n, n.templateSpans[0]!.expression);
      return;
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken && (isStringy(n.left) || isStringy(n.right) || isStringConcat(n.left)) && !isLiteral(n)) {
      // The outermost `+` of a chain is reported once.
      report(n, firstNonLiteral(n));
      return;
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'concat') {
      const parts = [n.expression.expression, ...n.arguments];
      if (parts.some(isStringy) && !parts.every(isLiteral)) {
        report(n, parts.find((a) => !isLiteral(a))!);
        return;
      }
    }
    ts.forEachChild(n, visit);
  };
  for (const n of only ? only(sf) : [sf]) visit(n);
  return out.sort((a, b) => a.line - b.line);
}

const isStringConcat = (n: ts.Node): boolean =>
  ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken && (isStringy(n.left) || isStringy(n.right) || isStringConcat(n.left));

function firstNonLiteral(n: ts.Node): ts.Node {
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    if (!isLiteral(n.left)) return firstNonLiteral(n.left);
    return firstNonLiteral(n.right);
  }
  return n;
}

// ── Which code is runtime ────────────────────────────────────────────────

/** A module's top-level declarations by name. */
function declarations(sf: ts.SourceFile): Map<string, ts.Node> {
  const out = new Map<string, ts.Node>();
  for (const s of sf.statements) {
    if ((ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) && s.name) out.set(s.name.text, s);
    else if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (ts.isIdentifier(d.name)) out.set(d.name.text, d);
  }
  return out;
}

/** The names a module imports from a sibling module (`./x.js`) in logic/, by sibling file. */
function siblingImports(sf: ts.SourceFile, dir: string): Map<string, Set<string> | 'all'> {
  const out = new Map<string, Set<string> | 'all'>();
  for (const s of sf.statements) {
    if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier)) continue;
    const spec = s.moduleSpecifier.text;
    if (!spec.startsWith('./')) continue;
    const file = [spec.replace(/\.js$/, '.ts'), spec, `${spec}.ts`].map((p) => join(dir, p)).find(existsSync);
    if (!file) continue;
    const bindings = s.importClause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) out.set(file, 'all');
    else if (bindings && ts.isNamedImports(bindings)) {
      const names = out.get(file);
      const set = names === 'all' ? names : (names ?? new Set<string>());
      if (set !== 'all') for (const e of bindings.elements) set.add((e.propertyName ?? e.name).text);
      out.set(file, set);
    }
  }
  return out;
}

/** The declarations reachable from `roots` within the module. */
function reachable(sf: ts.SourceFile, roots: Set<string> | 'all'): ts.Node[] {
  const decls = declarations(sf);
  if (roots === 'all') return [...decls.values()];
  const seen = new Set<string>();
  const queue = [...roots].filter((r) => decls.has(r));
  while (queue.length) {
    const name = queue.pop()!;
    if (seen.has(name)) continue;
    seen.add(name);
    const visit = (n: ts.Node): void => {
      if (ts.isIdentifier(n) && decls.has(n.text) && !seen.has(n.text)) queue.push(n.text);
      ts.forEachChild(n, visit);
    };
    visit(decls.get(name)!);
  }
  return [...seen].map((n) => decls.get(n)!);
}

/**
 * The findings for one template directory: its logic/logic.ts, and the
 * declarations logic.ts reaches in its sibling modules. A text template
 * (no logic/logic.ts) has no runtime code.
 */
export function lintTemplate(templateDir: string, root = templateDir): Finding[] {
  const logicDir = join(templateDir, 'logic');
  const logicFile = join(logicDir, 'logic.ts');
  if (!existsSync(logicFile)) return [];
  const rel = (p: string) => relative(root, p) || basename(p);
  const out: Finding[] = [];
  const seen = new Map<string, Set<string> | 'all'>();
  const pending: [string, Set<string> | 'all'][] = [[logicFile, 'all']];
  // Follow sibling imports from logic.ts, widening each module's roots as more importers are found.
  while (pending.length) {
    const [file, roots] = pending.pop()!;
    const prev = seen.get(file);
    const merged: Set<string> | 'all' = prev === 'all' || roots === 'all' ? 'all' : new Set([...(prev ?? []), ...roots]);
    if (prev !== undefined && (prev === 'all' || (merged !== 'all' && merged.size === prev.size))) continue;
    seen.set(file, merged);
    const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
    for (const [f, names] of siblingImports(sf, dirname(file))) pending.push([f, names]);
  }
  for (const [file, roots] of [...seen].sort(([a], [b]) => a.localeCompare(b))) {
    const source = readFileSync(file, 'utf8');
    out.push(...lintRuntimeText(source, rel(file), file === logicFile ? undefined : (sf) => reachable(sf, roots)));
  }
  return out;
}

/** Every template whose package.json the glob finds under `root` (default: the engine's samples). */
export function lintTemplates(root = repoPath(), templates = 'samples/*/package.json'): Finding[] {
  return globSync(templates, { cwd: root }).sort().flatMap((p) => lintTemplate(join(root, dirname(p)), root));
}

export const describeFinding = (f: Finding): string =>
  `${f.file}:${f.line}: a string built from ${f.formatter ? `${f.formatter}()` : f.value}: ${f.text}`;

if (import.meta.url === `file://${process.argv[1]}`) {
  const dirs = process.argv.slice(2);
  const findings = dirs.length ? dirs.flatMap((d) => lintTemplate(resolve(d), process.cwd())) : lintTemplates();
  for (const f of findings) console.log(describeFinding(f));
  console.log(findings.length === 0 ? 'lint-runtime-text: no strings built from data in template runtime code' : `lint-runtime-text: ${findings.length} finding(s)`);
  process.exit(findings.length === 0 ? 0 : 1);
}
