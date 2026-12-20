/**
 * Generates TypeScript types from Concerto models: the text of a types
 * module, for any repository of templates. The caller gives the models, where
 * its templates are and how the module imports the engine, and writes the
 * result (scripts/codegen.ts does, for the engine's own base models).
 *
 * For each type it emits a TypeScript interface I<Name> and a factory
 * <Name> with `create` (concrete types) and `is` (every type, following
 * supertypes), plus the supertype table `is` uses. Types are named by
 * namespace and version (see nsId below), so two versions of one namespace
 * coexist; the newest version of each is also exported by simple name. Decorator declarations
 * (concepts extending concerto.decorator@1.0.0.Decorator, such as the
 * runtime's Returns, Declines and Emits) are metadata, not values: no type
 * or factory is generated for them.
 *
 * For each interface namespace under interfaces/ that has members, and
 * each template namespace with decorated requests, it emits the API type,
 * such as LatePaymentApi, read from the
 * requests' decorators in the metamodel: each request, and what it answers
 * (@Returns) and may decline with (@Declines). The API is named from the namespace's name segment before
 * ".api", split into the words of the type names it declares
 * (latepayment → LatePaymentApi).
 *
 * For each template whose manifest reads facts it emits the facts type its
 * Self is typed with, such as CopyrightLicenseAgreementPocFacts: read name → fact
 * type, `T | undefined` for an optional read.
 *
 * For each template whose manifest uses other documents (decision 16) it
 * emits the documents type its Self is typed with, such as
 * CopyrightLicenseAgreementPocDocuments: reference name → document handle
 * (../engine/codegen-documents.ts).
 *
 * Simple type names must be unique across the newest version of each namespace.
 */
import { existsSync, globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type DocumentDeclaration, type ReadDeclaration } from '../engine/archive.js';
import { documentsType, type TemplateInfo } from '../engine/codegen-documents.js';
import { primitiveType, splitNamespace, T, type Declaration, type Models, type Property } from '../engine/models.js';

export interface GenerateOptions {
  /** Every model to generate types for. Files under interfaces/ are interface namespaces: each member must carry @Returns. */
  models: Models;
  /** The folder `templates` is relative to. */
  root: string;
  /** A glob of the templates' package.json files, for their facts and documents types. Without it, none are generated. */
  templates?: string;
  /** How the generated module imports the engine: its factories module, and the one that exports the document handle types. */
  engineImport: { factories: string; self: string };
}

/** The text of the types module. The same models and templates always give the same text. */
export function generateTypes(o: GenerateOptions): string {
  const m = o.models;
  const isAbstract = (d: Declaration) => typeof d.isAbstract === 'function' && d.isAbstract();
  const decls = m.declarations()
    .filter((d) => !m.isDecorator(d.getFullyQualifiedName()))
    .sort((a, b) => a.getFullyQualifiedName().localeCompare(b.getFullyQualifiedName()));

  /**
   * Types are named by namespace and version: each namespace version is a
   * TypeScript namespace, such as org_example_stock_api_v1_0_0,
   * holding its types under their simple names, so two versions of one
   * namespace coexist. The newest version of each namespace name is also
   * exported under the simple names (IStockLevel, StockLevel), which must be unique
   * across those newest versions.
   */
  const nsId = (ns: string): string => {
    const { name, version } = splitNamespace(ns);
    return `${name.replace(/[^A-Za-z0-9]+/g, '_')}_v${version.replace(/[^0-9]+/g, '_')}`;
  };
  const versionKey = (v: string) => v.split('.').map((x) => x.padStart(6, '0')).join('.');
  const newest = new Map<string, string>();
  for (const ns of new Set(decls.map((d) => d.getNamespace()))) {
    const { name, version } = splitNamespace(ns);
    const prior = newest.get(name);
    if (!prior || versionKey(version) > versionKey(prior)) newest.set(name, version);
  }
  const isNewest = (ns: string) => newest.get(splitNamespace(ns).name) === splitNamespace(ns).version;

  const names = new Map<string, string>();
  for (const d of decls.filter((x) => isNewest(x.getNamespace()))) {
    const prior = names.get(d.getName());
    if (prior) throw new Error(`Type name ${d.getName()} is declared in ${prior} and ${d.getNamespace()}`);
    names.set(d.getName(), d.getNamespace());
  }

  const PRIMITIVES: Record<string, string> = {
    String: 'string', DateTime: 'string', Boolean: 'boolean', Integer: 'number', Long: 'number', Double: 'number',
  };

  const isSystem = (fqn: string | null | undefined) => !fqn || fqn.startsWith('concerto@') || fqn.startsWith('concerto.');

  /** The qualified interface name of a declared type: <namespace version>.I<Name>. */
  const qualified = (fqn: string): string => {
    const d = m.declaration(fqn);
    return `${nsId(d.getNamespace())}.I${d.getName()}`;
  };

  function tsType(p: Property): string {
    let t: string;
    if (p.constructor.name.includes('Relationship')) t = 'string';
    else if (primitiveType(p) !== undefined) t = PRIMITIVES[primitiveType(p)!] ?? 'unknown';
    else {
      const fqn = p.getFullyQualifiedTypeName();
      t = isSystem(fqn) ? 'unknown' : qualified(fqn);
    }
    return p.isArray() ? `${t}[]` : t;
  }

  function kindOf(d: Declaration): string {
    return d.isEnum() ? 'enum' : d.isMapDeclaration() ? 'map' : d.isTransaction() ? 'transaction' : d.isEvent() ? 'event' : 'concept';
  }

  /** Fields the engine sets, which create() does not require. */
  function engineFields(fqn: string): string[] {
    if (m.isA(fqn, T.Emitted)) return ['id', 'revision', 'ordinal'];
    if (m.isA(fqn, T.TimerFiring)) return ['timerId', 'dueAt'];
    return [];
  }

  const out: string[] = [
    '// Generated by scripts/codegen.ts from the Concerto models. Do not edit.',
    `import { abstractType, conceptType, registerSupertypes } from '${o.engineImport.factories}';`,
    '',
  ];

  const supertypes: Record<string, string | null> = {};
  /** Per namespace version, the lines inside its TypeScript namespace (types, then any Api). */
  const bodies = new Map<string, string[]>();
  const body = (ns: string) => {
    let b = bodies.get(ns);
    if (!b) bodies.set(ns, (b = []));
    return b;
  };
  /** The simple-name exports of the newest versions. */
  const aliases: string[] = [];

  for (const d of decls) {
    const name = d.getName();
    const fqn = d.getFullyQualifiedName();
    const ns = d.getNamespace();
    const b = body(ns);
    const alias = isNewest(ns);
    b.push(`  /** ${fqn} (${isAbstract(d) ? 'abstract ' : ''}${kindOf(d)}) */`);
    if (d.isEnum()) {
      const values = d.getOwnProperties().map((p) => `'${p.getName()}'`);
      b.push(`  export type I${name} = ${values.join(' | ')};`);
      b.push(`  export const ${name} = { ${d.getOwnProperties().map((p) => `${p.getName()}: '${p.getName()}'`).join(', ')} } as const;`, '');
      if (alias) aliases.push(`export type I${name} = ${nsId(ns)}.I${name};`, `export const ${name} = ${nsId(ns)}.${name};`);
      continue;
    }
    if (d.isMapDeclaration()) {
      const valueType = d.getValue().getType() as string;
      const value = PRIMITIVES[valueType] ? undefined : d.getModelFile().getFullyQualifiedTypeName(valueType);
      const v = value === undefined ? PRIMITIVES[valueType]! : isSystem(value) ? 'unknown' : qualified(value);
      b.push(`  export type I${name} = Record<string, ${v}>;`, '');
      if (alias) aliases.push(`export type I${name} = ${nsId(ns)}.I${name};`);
      continue;
    }
    const sup = d.getSuperType();
    supertypes[fqn] = isSystem(sup) ? null : sup;
    const seen = new Set<string>();
    const fields: string[] = [];
    for (const p of d.getProperties()) {
      const pname = p.getName();
      if (seen.has(pname)) continue;
      seen.add(pname);
      if (pname === '$timestamp') {
        fields.push('    $timestamp?: string;');
        continue;
      }
      if (pname.startsWith('$')) continue;
      fields.push(`    ${pname}${p.isOptional() ? '?' : ''}: ${tsType(p)};`);
    }
    b.push(`  export interface I${name} {`, `    $class: ${isAbstract(d) ? 'string' : `'${fqn}'`};`, ...fields, '  }');
    if (isAbstract(d)) {
      b.push(`  export const ${name} = abstractType<I${name}>('${fqn}');`, '');
    } else {
      const engine = engineFields(fqn);
      const omitted = engine.length ? `, ${engine.map((f) => `'${f}'`).join(' | ')}` : '';
      b.push(`  export const ${name} = conceptType<I${name}${omitted}>('${fqn}');`, '');
    }
    if (alias) aliases.push(`export type I${name} = ${nsId(ns)}.I${name};`, `export const ${name} = ${nsId(ns)}.${name};`);
  }

  // ── Interface and template APIs ─────────────────────────────────────────

  /** Splits a run of lower-case letters into words the namespace's type names use, longest first. */
  function apiName(ns: string): string {
    const { name } = splitNamespace(ns);
    const parts = name.split('.');
    const seg = parts[parts.length - 1] === 'api' ? parts[parts.length - 2]! : parts[parts.length - 1]!;
    const words = new Set<string>();
    for (const d of m.namespaceDeclarations(ns)) for (const w of d.getName().match(/[A-Z][a-z0-9]*/g) ?? []) words.add(w);
    const sorted = [...words].sort((a, b) => b.length - a.length);
    const split = (rest: string): string[] | undefined => {
      if (rest === '') return [];
      for (const w of sorted) {
        if (rest.startsWith(w.toLowerCase())) {
          const tail = split(rest.slice(w.length));
          if (tail) return [w, ...tail];
        }
      }
      return undefined;
    };
    const found = split(seg.toLowerCase());
    return `${found ? found.join('') : seg.charAt(0).toUpperCase() + seg.slice(1)}Api`;
  }

  /**
   * The API of a namespace: each request that describes itself with
   * decorators, what it answers (@Returns) and may decline with (@Declines).
   * The decorators bind every instance that handles the request type, roots
   * included, so a caller types the answer from the request type whoever
   * handles it: an interface's API types a parent's slot handle, a root
   * template's API what a caller gets back. Emitted in the namespace version
   * as `Api`, and under its simple name (LatePaymentApi) for the newest.
   */
  const apiNamespaces = new Set<string>();
  const interfaceNamespaces = new Set(m.files.filter((f) => f.path.startsWith('interfaces/')).map((f) => /^\s*namespace\s+(\S+)/m.exec(f.cto)![1]!));
  for (const ns of [...bodies.keys()].sort()) {
    let members: [string, { returns?: string; declines?: string }][];
    if (interfaceNamespaces.has(ns)) {
      members = Object.entries(m.interfaceSpec(ns).members); // throws if a member carries no @Returns
    } else {
      members = m.members(ns).flatMap((d) => {
        const spec = m.member(d.getFullyQualifiedName());
        return spec ? [[d.getName(), spec] as [string, { returns?: string; declines?: string }]] : [];
      });
    }
    if (members.length === 0) continue; // a fact interface, or a namespace with no decorated requests
    const b = body(ns);
    b.push(`  /** The requests of ${ns}, what each answers (@Returns) and what it may decline with (@Declines). */`);
    b.push('  export type Api = {');
    for (const [req, { returns, declines }] of members) {
      const resp = [returns, declines].filter((t): t is string => t !== undefined).map(qualified);
      b.push(`    '${ns}.${req}': { request: I${req}; response: ${resp.join(' | ') || 'never'} };`);
    }
    b.push('  };', '');
    if (isNewest(ns)) aliases.push(`export type ${apiName(ns)} = ${nsId(ns)}.Api;`);
    apiNamespaces.add(ns);
  }

  for (const [ns, b] of [...bodies.entries()].sort((x, y) => x[0].localeCompare(y[0]))) {
    out.push(`/** ${ns} */`, `export namespace ${nsId(ns)} {`, ...b.slice(0, b.at(-1) === '' ? -1 : undefined), '}', '');
  }
  out.push('// The newest version of each namespace, by simple name.', ...aliases, '');

  out.push('registerSupertypes({');
  for (const [k, v] of Object.entries(supertypes)) out.push(`  '${k}': ${v ? `'${v}'` : 'null'},`);
  out.push('});', '');

  // ── Template facts ──────────────────────────────────────────────────────

  const pascal = (s: string) => s.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
  const packages = o.templates === undefined ? [] : globSync(o.templates, { cwd: o.root }).sort();
  for (const pkgPath of packages) {
    const pkg = JSON.parse(readFileSync(join(o.root, pkgPath), 'utf8')) as { name: string; accordproject?: { reads?: Record<string, ReadDeclaration> } };
    const reads = Object.entries(pkg.accordproject?.reads ?? {});
    if (reads.length === 0) continue;
    out.push(`/** The facts ${pkg.name} reads (its manifest's "reads"): self.facts.<name>. */`);
    out.push(`export type ${pascal(pkg.name)}Facts = {`);
    for (const [name, r] of reads) {
      const name_ = `${r.interface}.${r.fact}`;
      const fqn = m.has(name_) && m.isFact(name_) ? name_ : undefined;
      if (!fqn) throw new Error(`${pkg.name} reads ${name} as ${r.fact} from ${r.interface}, which no loaded fact interface declares`);
      out.push(`  readonly ${name}: ${qualified(fqn)}${r.optional ? ' | undefined' : ''};`);
    }
    out.push('};', '');
  }

  // ── Template documents ──────────────────────────────────────────────────

  type Pkg = { name: string; version: string; accordproject?: { implements?: string[]; documents?: Record<string, DocumentDeclaration> } };
  const pkgs = packages.map((p) => ({ dir: join(o.root, p, '..'), pkg: JSON.parse(readFileSync(join(o.root, p), 'utf8')) as Pkg }));
  const templates: TemplateInfo[] = pkgs.map(({ dir, pkg }) => ({
    name: pkg.name, version: pkg.version, logic: existsSync(join(dir, 'logic/logic.ts')), implements: pkg.accordproject?.implements ?? [],
    namespaces: globSync('model/*.cto', { cwd: dir }).map((f) => /^\s*namespace\s+(\S+)/m.exec(readFileSync(join(dir, f), 'utf8'))![1]!).filter((ns) => m.hasNamespace(ns)),
  }));
  let documentTypes = 0;
  for (const { pkg } of pkgs) {
    const lines = documentsType({
      owner: pkg.name, documents: pkg.accordproject?.documents ?? {}, models: m, templates,
      typeName: qualified, apiName: (ns) => (apiNamespaces.has(ns) ? `${nsId(ns)}.Api` : undefined),
    });
    if (lines.length === 0) continue;
    out.push(...lines);
    documentTypes++;
  }
  // The handle types, only when a template uses another document (so types.ts is unchanged for one that does not).
  if (documentTypes) out.splice(2, 0, `import type { DocumentHandle, TextDocumentHandle } from '${o.engineImport.self}';`);

  return out.join('\n');
}
