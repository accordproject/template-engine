/**
 * Drafting: a template's TemplateMark grammar and an instance's data →
 * markdown text, synchronously, with no clock, no locale and no I/O.
 *
 * The engine's own TemplateMark reader, because the published parser
 * (markdown-template 2.0) has none of the phase-1 fixes the design needs:
 *
 *   {{name}} {{a.b.c}}               variables, with dotted paths
 *   {{name as "D MMMM YYYY HH:mm Z"}} a DateTime written in the drafting offset
 *   {{% return f(data.x) %}}         a formula: TypeScript, `data` and the
 *                                    exports of the template's logic/helpers.ts in scope
 *   {{#if b}}…{{else}}…{{/if}}       {{#optional x}}…{{else}}…{{/optional}}
 *   {{#with x}}…{{/with}}            {{#join xs separator=", "}}…{{/join}}
 *   {{#ulist xs}}…{{/ulist}}         {{#olist xs}}…{{/olist}}  {{#foreach xs}}…{{/foreach}}
 *   {{#clause slot}}{{/clause}}      the clause in that slot, drafted in place (nothing for an empty optional slot)
 *
 * Every date-time is written in one fixed offset (the data's utcOffset, else
 * the template's default, else +00:00), and formulas see date-times already
 * written in it. Values and formula results are text: markdown punctuation
 * in them is escaped. Headings are whatever the grammar writes (ATX).
 *
 * Every variable path and block argument is bound to the data type when an
 * archive is loaded (bindGrammar): an unknown property is refused then,
 * inside {{#optional}} and {{#if}} too. Formulas are not type-checked
 * (they are transpiled, not compiled): one that reads a field the model
 * lacks fails only if it throws or returns nothing when drafted.
 *
 * The text is then made canonical: Unicode NFC, LF line endings, trailing
 * whitespace trimmed on every line and at the end, and runs of blank lines
 * collapsed to one (an empty slot leaves none). Its hash is SHA-256 over
 * that text.
 */
import ts from 'typescript';
import { sha256Hex } from './canonical.js';
import { primitiveType, type Models } from './models.js';
import { deepFreeze } from './self.js';

// ── Parsing ─────────────────────────────────────────────────────────────

type Node =
  | { kind: 'text'; text: string }
  | { kind: 'var'; path: string[]; format?: string }
  | { kind: 'formula'; code: string }
  | { kind: 'block'; block: string; arg: string; options: Record<string, string>; body: Node[]; otherwise: Node[] };

export class DraftError extends Error {}

const TAG = /\{\{(%[\s\S]*?%|[^{}]*?)\}\}/g;
const BLOCKS = new Set(['if', 'optional', 'with', 'clause', 'ulist', 'olist', 'join', 'foreach']);

function parse(grammar: string): Node[] {
  const root: Node[] = [];
  const stack: { node: Extract<Node, { kind: 'block' }>; inElse: boolean }[] = [];
  const push = (n: Node) => {
    const top = stack.at(-1);
    (top ? (top.inElse ? top.node.otherwise : top.node.body) : root).push(n);
  };
  let last = 0;
  for (const m of grammar.matchAll(TAG)) {
    if (m.index! > last) push({ kind: 'text', text: grammar.slice(last, m.index) });
    last = m.index! + m[0].length;
    const inner = m[1]!;
    if (inner.startsWith('%')) {
      push({ kind: 'formula', code: inner.slice(1, -1).trim() });
      continue;
    }
    const t = inner.trim();
    if (t.startsWith('#')) {
      const mm = /^#(\w+)\s*([\w.]*)\s*(.*)$/.exec(t);
      if (!mm || !BLOCKS.has(mm[1]!)) throw new DraftError(`Unknown block {{${t}}}`);
      const options: Record<string, string> = {};
      for (const o of mm[3]!.matchAll(/(\w+)\s*=\s*"((?:[^"\\]|\\.)*)"/g)) options[o[1]!] = JSON.parse(`"${o[2]}"`) as string;
      const node = { kind: 'block' as const, block: mm[1]!, arg: mm[2]!, options, body: [] as Node[], otherwise: [] as Node[] };
      push(node);
      stack.push({ node, inElse: false });
    } else if (t.startsWith('/')) {
      const top = stack.pop();
      if (!top || top.node.block !== t.slice(1).trim()) throw new DraftError(`{{${t}}} closes ${top ? `{{#${top.node.block}}}` : 'nothing'}`);
    } else if (t === 'else') {
      const top = stack.at(-1);
      if (!top) throw new DraftError('{{else}} outside a block');
      top.inElse = true;
    } else {
      const mm = /^([\w.]+|this)(?:\s+as\s+"([^"]*)")?$/.exec(t);
      if (!mm) throw new DraftError(`Cannot read {{${t}}}`);
      push({ kind: 'var', path: mm[1] === 'this' ? [] : mm[1]!.split('.'), ...(mm[2] !== undefined ? { format: mm[2] } : {}) });
    }
  }
  if (stack.length) throw new DraftError(`{{#${stack.at(-1)!.node.block}}} is never closed`);
  if (last < grammar.length) push({ kind: 'text', text: grammar.slice(last) });
  return root;
}

const parsed = new Map<string, Node[]>();
function parseCached(grammar: string): Node[] {
  let p = parsed.get(grammar);
  if (!p) {
    p = parse(grammar);
    parsed.set(grammar, p);
  }
  return p;
}

// ── Binding a grammar to its data type ──────────────────────────────────

/**
 * What a scope holds while binding: a Concerto type (with whether it is a
 * list), a primitive, or something the model cannot say (a map, a
 * relationship, an unknown type), whose paths are taken on trust.
 */
type BindScope = { fqn: string; array: boolean } | { primitive: string; array: boolean } | { unknown: true };

/**
 * Binds every variable path and block argument in a grammar to the data
 * type, as the innermost scope that has the path's first name would at
 * drafting. A name no scope's type declares is an unknown property, refused
 * here, so a typo fails when the template is loaded rather than drafting
 * silently as an absent optional. Slots named by {{#clause}} must be
 * declared in the manifest. Formulas are not checked: they run when
 * drafted, and a formula that reads a field the model lacks fails only if
 * it throws or returns nothing.
 */
export function bindGrammar(models: Models, grammar: string, dataType: string, what: string, slots?: readonly string[]): void {
  const key = `${dataType}\n${slots?.join(',') ?? '*'}\n${grammar}`;
  if (bound.has(key)) return;
  const nodes = parseCached(grammar);
  const typeOf = (fqn: string, path: readonly string[]): BindScope | undefined => {
    let scope: BindScope = { fqn, array: false };
    for (const name of path) {
      if (!('fqn' in scope) || scope.array) return { unknown: true };
      const decls = candidates(scope.fqn);
      if (!decls) return { unknown: true };
      const prop = decls.flatMap((d) => d.getProperties()).find((p) => p.getName() === name);
      if (!prop) return undefined;
      const primitive = primitiveType(prop);
      if (primitive !== undefined) scope = { primitive, array: prop.isArray() };
      else if (prop.constructor.name.includes('Relationship')) return { unknown: true };
      else {
        const t = prop.getFullyQualifiedTypeName();
        if (!models.has(t)) return { unknown: true };
        const d = models.declaration(t);
        if (d.isEnum()) scope = { primitive: 'Enum', array: prop.isArray() };
        else if (d.isMapDeclaration()) return { unknown: true };
        else scope = { fqn: t, array: prop.isArray() };
      }
    }
    return scope;
  };
  // A type and its subtypes: a value of an abstract (or extended) type may be any of them.
  const candidates = (fqn: string) => {
    if (!models.has(fqn)) return undefined;
    return models.declarations().filter((d) => !d.isEnum() && !d.isMapDeclaration() && models.isA(d.getFullyQualifiedName(), fqn));
  };
  const resolve = (scopes: readonly BindScope[], path: readonly string[], tag: string): BindScope => {
    if (path.length === 0) return scopes.at(-1)!;
    for (let i = scopes.length - 1; i >= 0; i--) {
      const s = scopes[i]!;
      if ('unknown' in s) return { unknown: true };
      if (!('fqn' in s) || s.array) continue;
      const decls = candidates(s.fqn);
      if (!decls) return { unknown: true };
      if (!decls.some((d) => d.getProperties().some((p) => p.getName() === path[0]))) continue;
      const t = typeOf(s.fqn, path);
      if (!t) throw new DraftError(`${what}: ${tag}: Unknown property ${path.join('.')} on ${s.fqn}`);
      return t;
    }
    throw new DraftError(`${what}: ${tag}: Unknown property ${path[0]} (no scope's type declares it; the data type is ${dataType})`);
  };
  const walk = (ns: readonly Node[], scopes: BindScope[]): void => {
    for (const n of ns) {
      if (n.kind === 'var') resolve(scopes, n.path, `{{${n.path.join('.') || 'this'}}}`);
      else if (n.kind === 'block') {
        const tag = `{{#${n.block} ${n.arg}}}`;
        if (n.block === 'clause') {
          if (slots && !slots.includes(n.arg)) throw new DraftError(`${what}: ${tag} names no slot the template declares (${slots.join(', ') || 'none'})`);
          walk(n.otherwise, scopes);
          continue;
        }
        const t = resolve(scopes, n.arg ? n.arg.split('.') : [], tag);
        if (n.block === 'if') {
          walk(n.body, scopes);
          walk(n.otherwise, scopes);
        } else if (n.block === 'optional' || n.block === 'with') {
          walk(n.body, [...scopes, t]);
          walk(n.otherwise, scopes);
        } else {
          if (!('unknown' in t) && !t.array) throw new DraftError(`${what}: ${tag} is not a list`);
          walk(n.body, [...scopes, 'unknown' in t ? t : { ...t, array: false }]);
          walk(n.otherwise, scopes);
        }
      }
    }
  };
  walk(nodes, [{ fqn: dataType, array: false }]);
  bound.add(key);
}

const bound = new Set<string>();

// ── Formulas ────────────────────────────────────────────────────────────

type Formula = (data: unknown, helpers: Readonly<Record<string, unknown>>) => unknown;
const formulas = new Map<string, Formula>();

const IDENT = /^[A-Za-z_$][\w$]*$/;

function compileFormula(code: string, helperNames: readonly string[]): Formula {
  const key = `${helperNames.join(',')}\n${code}`;
  let f = formulas.get(key);
  if (!f) {
    const js = ts.transpileModule(`function __formula() {\n${code}\n}`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText;
    const fn = new Function('data', ...helperNames, `"use strict";\n${js}\nreturn __formula();`) as (...args: unknown[]) => unknown;
    f = (data, helpers) => fn(data, ...helperNames.map((n) => helpers[n]));
    formulas.set(key, f);
  }
  return f;
}

// ── Date-times in a fixed offset ────────────────────────────────────────

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pad = (n: number, w = 2) => String(n).padStart(w, '0');

export function offsetMinutes(offset: string): number {
  const m = /^([+-])(\d{2}):(\d{2})$/.exec(offset);
  if (!m) throw new DraftError(`Not a UTC offset: ${offset}`);
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
}

function instant(iso: string): number {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(iso)) throw new DraftError(`Not an ISO 8601 date-time: ${iso}`);
  return ms;
}

/** Formats an instant in a fixed offset with a dayjs-style pattern (D, DD, M, MM, MMM, MMMM, YY, YYYY, d, ddd, dddd, H, HH, h, hh, m, mm, s, ss, SSS, A, a, Z, ZZ, [literal]). */
export function formatDateTime(iso: string, pattern: string, offset: string): string {
  const mins = offsetMinutes(offset);
  const d = new Date(instant(iso) + mins * 60_000);
  const z = `${mins < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(mins) / 60))}:${pad(Math.abs(mins) % 60)}`;
  const h = d.getUTCHours();
  const tokens: Record<string, () => string> = {
    YYYY: () => pad(d.getUTCFullYear(), 4), YY: () => pad(d.getUTCFullYear() % 100),
    MMMM: () => MONTHS[d.getUTCMonth()]!, MMM: () => MONTHS[d.getUTCMonth()]!.slice(0, 3), MM: () => pad(d.getUTCMonth() + 1), M: () => String(d.getUTCMonth() + 1),
    DD: () => pad(d.getUTCDate()), D: () => String(d.getUTCDate()),
    dddd: () => DAYS[d.getUTCDay()]!, ddd: () => DAYS[d.getUTCDay()]!.slice(0, 3), d: () => String(d.getUTCDay()),
    HH: () => pad(h), H: () => String(h), hh: () => pad(h % 12 || 12), h: () => String(h % 12 || 12),
    mm: () => pad(d.getUTCMinutes()), m: () => String(d.getUTCMinutes()),
    ss: () => pad(d.getUTCSeconds()), s: () => String(d.getUTCSeconds()), SSS: () => pad(d.getUTCMilliseconds(), 3),
    A: () => (h < 12 ? 'AM' : 'PM'), a: () => (h < 12 ? 'am' : 'pm'),
    ZZ: () => z.replace(':', ''), Z: () => z,
  };
  return pattern.replace(/\[([^\]]*)]|YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd|d|HH|H|hh|h|mm|m|ss|s|SSS|A|a|ZZ|Z/g, (t, lit: string | undefined) => (lit !== undefined ? lit : tokens[t]!()));
}

/** An instant written in a fixed offset: 2027-03-31T23:59:59.000+00:00. */
export const inOffset = (iso: string, offset: string): string => formatDateTime(iso, 'YYYY-MM-DD[T]HH:mm:ss.SSSZ', offset);

// ── Rendering ───────────────────────────────────────────────────────────

/** Markdown punctuation in a value is text, not markup. */
const escapeMarkdown = (s: string): string => s.replace(/[\\`*_[\]<>]/g, (c) => `\\${c}`);

export interface DraftContext {
  models: Models;
  grammar: string;
  /** The instance's data, with $class. */
  data: Record<string, unknown>;
  offset: string;
  helpers: Readonly<Record<string, unknown>>;
  /** The drafted text of each clause in a slot of this instance ([] for an empty slot); undefined when the template is not in a tree. */
  slot?: (name: string) => string[];
  what: string;
}

interface Scope {
  value: unknown;
}

function lookup(scopes: readonly Scope[], path: readonly string[], what: string): { value: unknown; owner: unknown; leaf?: string } {
  if (path.length === 0) return { value: scopes.at(-1)!.value, owner: undefined };
  for (let i = scopes.length - 1; i >= 0; i--) {
    const v = scopes[i]!.value;
    if (v && typeof v === 'object' && Object.hasOwn(v, path[0]!)) {
      let owner: unknown = v;
      let cur: unknown = (v as Record<string, unknown>)[path[0]!];
      for (const p of path.slice(1)) {
        owner = cur;
        cur = cur && typeof cur === 'object' ? (cur as Record<string, unknown>)[p] : undefined;
      }
      return { value: cur, owner, leaf: path.at(-1) };
    }
  }
  // An optional field that is absent is absent from every scope.
  if (path.length === 1) return { value: undefined, owner: scopes.at(-1)!.value, leaf: path[0] };
  throw new DraftError(`${what}: {{${path.join('.')}}} is not in the data`);
}

function isDateTimeField(ctx: DraftContext, owner: unknown, leaf: string | undefined): boolean {
  const cls = owner && typeof owner === 'object' ? (owner as { $class?: unknown }).$class : undefined;
  if (typeof cls !== 'string' || !leaf) return false;
  const p = ctx.models.propertyAt(cls, [leaf]);
  return !!p && primitiveType(p) === 'DateTime';
}

function textOf(ctx: DraftContext, value: unknown, owner: unknown, leaf: string | undefined, format: string | undefined, what: string): string {
  if (value === undefined || value === null) throw new DraftError(`${ctx.what}: ${what} has no value`);
  if (typeof value === 'string') {
    const dt = isDateTimeField(ctx, owner, leaf);
    if (format !== undefined) {
      if (!dt && !/^\d{4}-\d{2}-\d{2}T/.test(value)) throw new DraftError(`${ctx.what}: ${what} is not a DateTime, so it cannot be formatted as "${format}"`);
      return escapeMarkdown(formatDateTime(value, format, ctx.offset));
    }
    return escapeMarkdown(dt ? inOffset(value, ctx.offset) : value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    if (format !== undefined) throw new DraftError(`${ctx.what}: ${what}: formats for numbers are not supported`);
    return String(value);
  }
  throw new DraftError(`${ctx.what}: ${what} is a ${(value as { $class?: string }).$class ?? typeof value}; draft it with a formula`);
}

function render(ctx: DraftContext, nodes: readonly Node[], scopes: Scope[], formulaData: unknown, helperNames: readonly string[]): string {
  let out = '';
  for (const n of nodes) {
    switch (n.kind) {
      case 'text':
        out += n.text;
        break;
      case 'var': {
        const { value, owner, leaf } = lookup(scopes, n.path, ctx.what);
        out += textOf(ctx, value, owner, leaf, n.format, `{{${n.path.join('.') || 'this'}}}`);
        break;
      }
      case 'formula': {
        let result: unknown;
        try {
          result = compileFormula(n.code, helperNames)(formulaData, ctx.helpers);
        } catch (e) {
          throw new DraftError(`${ctx.what}: formula {{% ${n.code} %}} failed: ${(e as Error).message}`);
        }
        if (result === undefined || result === null) throw new DraftError(`${ctx.what}: formula {{% ${n.code} %}} returned nothing`);
        out += escapeMarkdown(String(result));
        break;
      }
      case 'block': {
        const path = n.arg ? n.arg.split('.') : [];
        switch (n.block) {
          case 'clause': {
            if (!ctx.slot) throw new DraftError(`${ctx.what}: {{#clause ${n.arg}}} names a slot, and this template is drafted outside an agreement tree`);
            const texts = ctx.slot(n.arg);
            out += texts.length ? texts.join('\n\n') : render(ctx, n.otherwise, scopes, formulaData, helperNames);
            break;
          }
          case 'if': {
            const { value } = lookup(scopes, path, ctx.what);
            out += render(ctx, value ? n.body : n.otherwise, scopes, formulaData, helperNames);
            break;
          }
          case 'optional': {
            const { value } = lookup(scopes, path, ctx.what);
            out += value === undefined || value === null
              ? render(ctx, n.otherwise, scopes, formulaData, helperNames)
              : render(ctx, n.body, [...scopes, { value }], formulaData, helperNames);
            break;
          }
          case 'with': {
            const { value } = lookup(scopes, path, ctx.what);
            if (value === undefined || value === null) throw new DraftError(`${ctx.what}: {{#with ${n.arg}}} has no value`);
            out += render(ctx, n.body, [...scopes, { value }], formulaData, helperNames);
            break;
          }
          default: {
            const { value } = lookup(scopes, path, ctx.what);
            const items = value === undefined ? [] : value;
            if (!Array.isArray(items)) throw new DraftError(`${ctx.what}: {{#${n.block} ${n.arg}}} is not a list`);
            const parts = items.map((item) => render(ctx, n.body, [...scopes, { value: item }], formulaData, helperNames).trim());
            if (n.block === 'ulist') out += parts.map((p) => `- ${p}`).join('\n');
            else if (n.block === 'olist') out += parts.map((p, i) => `${i + 1}. ${p}`).join('\n');
            else if (n.block === 'join') out += parts.join(n.options.separator ?? ', ');
            else out += parts.join('');
          }
        }
        break;
      }
    }
  }
  return out;
}

/** Canonical markdown text: NFC, LF, no trailing whitespace on any line or at the end, one blank line at most between blocks. */
export function canonicalText(text: string): string {
  return text
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+/, '')
    .replace(/\s+$/, '');
}

export const textHash = (text: string): string => sha256Hex(text);

/** Drafts one template's text from data. */
export function draftText(ctx: DraftContext): { text: string; hash: string } {
  const nodes = parseCached(ctx.grammar);
  if (typeof ctx.data.$class === 'string' && ctx.models.has(ctx.data.$class)) bindGrammar(ctx.models, ctx.grammar, ctx.data.$class, ctx.what);
  const helperNames = Object.keys(ctx.helpers).filter((n) => IDENT.test(n) && n !== 'data' && n !== 'default').sort();
  const local = deepFreeze(ctx.models.mapDateTimes(ctx.data, (iso) => inOffset(iso, ctx.offset)));
  const text = canonicalText(render(ctx, nodes, [{ value: local }], local, helperNames));
  return { text, hash: textHash(text) };
}
