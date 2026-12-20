/**
 * Template archives: what runs and drafts, by content hash.
 *
 * An archive is a template directory (package.json, model/, text/,
 * logic/), already in memory. Its hash covers only what runs and drafts:
 * the grammar, the models, the logic if it has any, and the `implements`,
 * `slots` (with their bindings), `reads`, `documents`, `semantics` and
 * `utcOffset` fields of the manifest's `accordproject` section. It is
 * SHA-256 over canonical JSON:
 *
 *   { "files": [{ "path", "sha256" }, …sorted by path], "implements", "slots", "reads"?, "documents"?, "semantics", "utcOffset"? }
 *
 * (`reads` only when the template reads a fact, and `documents` only when
 * it uses another document, so a template that does neither keeps the hash
 * it had before facts and documents existed.)
 *
 * A template without logic is a text template: it is drafted, never
 * triggered.
 *
 * with text normalised as drafting normalises it (NFC, LF line endings).
 * This is a source archive: the hash covers the TypeScript logic, and the
 * host loads it with tsx. The README, samples, data and tests ride outside
 * the hash.
 *
 * Packaging (pinning a TemplateReference whose hash is "UNPINNED") does not
 * exist yet; loadLibrary stands in for it: it hashes the archives a
 * reference names first, by name and version, and writes their hashes into
 * the manifests that name them, so pinning a parent pins the set.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { canonicalJson, sha256Hex } from './canonical.js';
import { contentHash } from './content-hash.js';
import { isLogic, type Logic } from './logic.js';
import { baseModelFiles, modelsFor } from './models.js';

export const SEMANTICS = '1.0.0-draft';
export const UNPINNED = 'UNPINNED';

export interface TemplateRef {
  hash: string;
  name?: string;
  version?: string;
  location?: string;
}

/** One slot a parent declares: an interface at an exact version, or one template by hash. */
export interface SlotDeclaration {
  interface?: string;
  template?: TemplateRef;
  optional?: boolean;
  /** Several clauses, each keyed by the value at `key` (a dotted path) in its data. */
  many?: boolean;
  key?: string;
  /**
   * Values that do not change, from the parent: clause data field → dotted
   * path in the parent's data. Resolved and type-checked when the agreement
   * is made, and written into the clause's data before it is validated.
   */
  bind?: Record<string, string>;
}

/** One fact a template reads (`self.facts.<name>`): from the nearest ancestor that provides it, else from the host. */
export interface ReadDeclaration {
  /** The fact interface, at an exact version: "org.example.stock.api@1.0.0". */
  interface: string;
  /** The fact type's simple name in that interface: "StockLevel". */
  fact: string;
  /** The dotted path, in the reading template's own data, of the value that names the record to read. */
  key?: string;
  /** An optional fact is a typed undefined when the host supplies none. */
  optional?: boolean;
}

/**
 * Another document of the agreement a template uses (`self.documents.<name>`):
 * one template by hash, or any template implementing an interface. The
 * agreement says which of its documents fills it (an AgreementDocument's
 * `references`).
 */
export interface DocumentDeclaration {
  template?: TemplateRef;
  interface?: string;
  optional?: boolean;
}

export interface Manifest {
  runtime?: string;
  semantics: string;
  utcOffset?: string;
  /** The interface namespaces (name@version) whose members the logic handles. It may list two versions of one interface. */
  implements: string[];
  slots: Record<string, SlotDeclaration>;
  /** Read name → the fact it reads. */
  reads: Record<string, ReadDeclaration>;
  /** Reference name → the other document it uses (decision 16). */
  documents: Record<string, DocumentDeclaration>;
}

export interface ArchiveFile {
  path: string;
  text: string;
}

export interface Archive {
  readonly hash: string;
  readonly name: string;
  readonly version: string;
  readonly manifest: Manifest;
  /** The files the hash covers, normalised, sorted by path. */
  readonly files: readonly ArchiveFile[];
  /** Undefined for a text template: drafted, never triggered, with no state. */
  readonly logic?: Logic<any>;
  /** The helpers module's exports (logic/helpers.ts), in scope in formulas. */
  readonly helpers: Readonly<Record<string, unknown>>;
  readonly dir?: string;
}

export class ArchiveError extends Error {}

/** Text as drafting and hashing see it: Unicode NFC, LF line endings. */
export const normaliseText = (text: string): string => text.normalize('NFC').replace(/\r\n?/g, '\n');

/** The manifest fields the hash covers. `implements` is a set, so it is covered sorted. */
function coveredManifest(m: Manifest): Record<string, unknown> {
  return {
    implements: [...m.implements].sort(), slots: m.slots, semantics: m.semantics,
    ...(Object.keys(m.reads ?? {}).length > 0 ? { reads: m.reads } : {}),
    ...(Object.keys(m.documents ?? {}).length > 0 ? { documents: m.documents } : {}),
    ...(m.utcOffset !== undefined ? { utcOffset: m.utcOffset } : {}),
  };
}

export function templateHash(manifest: Manifest, files: readonly ArchiveFile[]): string {
  const listed = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map((f) => ({ path: f.path, sha256: sha256Hex(normaliseText(f.text)) }));
  return sha256Hex(canonicalJson({ files: listed, ...coveredManifest(manifest) }));
}

/** Recomputes an archive's hash; throws on a mismatch. */
export function verifyArchive(a: Archive): void {
  const h = templateHash(a.manifest, a.files);
  if (h !== a.hash) throw new ArchiveError(`Archive ${a.name}@${a.version} does not match its hash: it claims ${a.hash}, its files hash to ${h}`);
}

function walk(dir: string, root: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p, root) : [relative(root, p).split('\\').join('/')];
  });
}

interface PackageJson {
  name: string;
  version: string;
  accordproject?: Partial<Manifest>;
}

/** Reads a template directory's manifest and covered files (no logic yet). */
export function readArchiveSource(dir: string): { name: string; version: string; manifest: Manifest; files: ArchiveFile[] } {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as PackageJson;
  const ap = pkg.accordproject;
  if (!ap) throw new ArchiveError(`${dir}/package.json has no accordproject section`);
  if (!ap.implements || !ap.slots) throw new ArchiveError(`${pkg.name}: the accordproject section must have "implements" (as [] when empty) and "slots" (as {} when empty)`);
  if (ap.semantics !== SEMANTICS) throw new ArchiveError(`${pkg.name} declares engine semantics ${ap.semantics}; this engine implements ${SEMANTICS}`);
  const manifest: Manifest = {
    ...(ap.runtime ? { runtime: ap.runtime } : {}),
    semantics: ap.semantics,
    ...(ap.utcOffset !== undefined ? { utcOffset: ap.utcOffset } : {}),
    implements: ap.implements,
    slots: ap.slots,
    reads: ap.reads ?? {},
    documents: ap.documents ?? {},
  };
  checkManifest(pkg.name, manifest);
  const covered = [
    ...walk(join(dir, 'model'), dir).filter((p) => p.endsWith('.cto')),
    ...walk(join(dir, 'text'), dir).filter((p) => p === 'text/grammar.md'),
    ...walk(join(dir, 'logic'), dir).filter((p) => /\.(ts|js|mjs)$/.test(p) && !p.startsWith('logic/generated/')),
  ].sort();
  const files = covered.map((p) => ({ path: p, text: normaliseText(readFileSync(join(dir, p), 'utf8')) }));
  return { name: pkg.name, version: pkg.version, manifest, files };
}

/** The shape of `implements`, `reads`, `documents` and `slots`. */
function checkManifest(name: string, m: Manifest): void {
  if (!Array.isArray(m.implements)) throw new ArchiveError(`${name}: "implements" must be a list of interface namespaces, such as ["org.example.api@1.0.0"]`);
  for (const ns of m.implements) checkInterface(ns, `${name}: implements`);
  if (new Set(m.implements).size !== m.implements.length) throw new ArchiveError(`${name}: "implements" lists an interface twice: ${m.implements.join(', ')}`);
  for (const [r, d] of Object.entries(m.reads)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(r)) throw new ArchiveError(`${name}: read ${r} must be an identifier (logic reads self.facts.${r})`);
    if (!d || typeof d.interface !== 'string' || typeof d.fact !== 'string') throw new ArchiveError(`${name}: read ${r} needs an interface (name@version) and a fact`);
    checkInterface(d.interface, `${name}: read ${r}`);
    if (d.key !== undefined && typeof d.key !== 'string') throw new ArchiveError(`${name}: read ${r}'s key must be a dotted path in the template's data`);
  }
  for (const [n, d] of Object.entries(m.documents)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(n)) throw new ArchiveError(`${name}: document reference ${n} must be an identifier (logic reads self.documents.${n})`);
    if (!d || (d.template === undefined) === (d.interface === undefined)) throw new ArchiveError(`${name}: document reference ${n} must name either a template ({"template": {"hash": …}}) or an interface ("name@version"), not both`);
    if (d.interface !== undefined) checkInterface(d.interface, `${name}: document reference ${n}`);
    if (d.template !== undefined && typeof d.template.hash !== 'string') throw new ArchiveError(`${name}: document reference ${n}'s template must give a hash`);
  }
  for (const [slot, s] of Object.entries(m.slots)) {
    if (s.interface !== undefined) checkInterface(s.interface, `${name}: slot ${slot}`);
    for (const [field, path] of Object.entries(s.bind ?? {})) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(field)) throw new ArchiveError(`${name}: slot ${slot} binds ${field}; a bound field must be a top-level field of the clause's data`);
      if (typeof path !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(path)) throw new ArchiveError(`${name}: slot ${slot} binds ${field} to ${String(path)}, which is not a dotted path`);
    }
  }
}

/**
 * Makes an archive from its manifest, covered files and loaded logic (none
 * for a text template), hashing it. loadArchive uses it; a host or a test
 * holding templates in memory can too.
 */
export function archiveFrom(src: { name: string; version: string; manifest: Manifest; files: readonly ArchiveFile[]; logic?: Logic<any>; helpers?: Record<string, unknown>; dir?: string }): Archive {
  const manifest: Manifest = { ...src.manifest, reads: src.manifest.reads ?? {}, documents: src.manifest.documents ?? {} };
  checkManifest(src.name, manifest);
  const files = [...src.files].map((f) => ({ path: f.path, text: normaliseText(f.text) })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  if (src.logic !== undefined && !isLogic(src.logic)) throw new ArchiveError(`${src.name}: its logic must be made with defineLogic<…>()…`);
  return Object.freeze({
    hash: templateHash(manifest, files), name: src.name, version: src.version, manifest, files: Object.freeze(files),
    ...(src.logic ? { logic: src.logic } : {}), helpers: Object.freeze({ ...(src.helpers ?? {}) }), ...(src.dir ? { dir: src.dir } : {}),
  });
}

async function importModule(path: string): Promise<Record<string, unknown>> {
  return (await import(pathToFileURL(path).href)) as Record<string, unknown>;
}

/**
 * Loads a template directory as an archive. `pin` resolves a reference
 * whose hash is "UNPINNED" (by name and version) to a hash.
 */
export async function loadArchive(dir: string, pin?: (ref: TemplateRef) => string | undefined): Promise<Archive> {
  const src = readArchiveSource(dir);
  const manifest = pinManifest(src.manifest, pin);
  // No logic/logic.ts: a text template (drafted, never triggered). A helpers module alone is for its formulas.
  const logicPath = ['logic/logic.ts', 'logic/logic.js'].map((p) => join(dir, p)).find(existsSync);
  let logic: Logic<any> | undefined;
  if (logicPath) {
    const mod = await importModule(logicPath);
    if (!isLogic(mod.default)) throw new ArchiveError(`${src.name}: logic/logic.ts must export default defineLogic<…>()…`);
    logic = mod.default;
  }
  const helpersPath = ['logic/helpers.ts', 'logic/helpers.js'].map((p) => join(dir, p)).find(existsSync);
  const helpers = helpersPath ? { ...(await importModule(helpersPath)) } : {};
  return archiveFrom({ name: src.name, version: src.version, manifest, files: src.files, ...(logic ? { logic } : {}), helpers, dir: resolve(dir) });
}

function pinManifest(m: Manifest, pin?: (ref: TemplateRef) => string | undefined): Manifest {
  const pinned = <D extends { template?: TemplateRef }>(what: string, entries: Record<string, D>): Record<string, D> => {
    const out: Record<string, D> = {};
    for (const [name, s] of Object.entries(entries)) {
      if (s.template && s.template.hash === UNPINNED) {
        const hash = pin?.(s.template);
        if (!hash) throw new ArchiveError(`${what} ${name} names ${s.template.name}@${s.template.version} with an unpinned hash, and no archive by that name and version was loaded`);
        out[name] = { ...s, template: { ...s.template, hash } };
      } else out[name] = s;
    }
    return out;
  };
  return { ...m, slots: pinned('Slot', m.slots), documents: pinned('Document reference', m.documents) };
}

/** The archives a host has resolved, by hash and by name@version. */
export class Library {
  private readonly byHash = new Map<string, Archive>();
  private readonly byLabel = new Map<string, Archive>();

  constructor(archives: Iterable<Archive> = []) {
    for (const a of archives) this.add(a);
  }

  add(a: Archive): void {
    this.byHash.set(a.hash, a);
    this.byLabel.set(`${a.name}@${a.version}`, a);
  }

  get(hash: string): Archive | undefined {
    return this.byHash.get(hash);
  }

  named(name: string, version: string): Archive {
    const a = this.byLabel.get(`${name}@${version}`);
    if (!a) throw new ArchiveError(`No archive ${name}@${version} is loaded`);
    return a;
  }

  archives(): Archive[] {
    return [...this.byHash.values()];
  }

  /**
   * Pins every TemplateReference in a value whose hash is "UNPINNED" to the
   * loaded archive with its name and version (the packaging step's stand-in).
   * The hash it writes is a ContentHash, as the TemplateReference model has it.
   */
  pin<T>(value: T): T {
    const walk = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(walk);
      if (!v || typeof v !== 'object') return v;
      const o = v as Record<string, unknown>;
      if (o.hash === UNPINNED && typeof o.name === 'string' && typeof o.version === 'string') {
        return { ...o, hash: contentHash(this.named(o.name, o.version).hash) };
      }
      return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, walk(x)]));
    };
    return walk(value) as T;
  }
}

/**
 * Loads template directories, pinning each unpinned slot or document
 * reference to the archive with its name and version: an archive is hashed
 * after every archive it names. Each archive's models are then checked
 * (checkModels), unless it names a hash that is not among them: what that
 * template supplies is not known until an agreement is made.
 */
export async function loadLibrary(dirs: readonly string[]): Promise<Library> {
  const sources = new Map<string, { dir: string; src: ReturnType<typeof readArchiveSource> }>(dirs.map((d) => {
    const s = readArchiveSource(d);
    return [`${s.name}@${s.version}`, { dir: d, src: s }] as const;
  }));
  const library = new Library();
  const loading = new Map<string, Promise<Archive>>();
  const load = (label: string, chain: string[]): Promise<Archive> => {
    if (chain.includes(label)) throw new ArchiveError(`Templates name each other in a cycle: ${[...chain, label].join(' → ')}`);
    let p = loading.get(label);
    if (!p) {
      const entry = sources.get(label);
      if (!entry) throw new ArchiveError(`No template directory ${label} was given`);
      p = (async () => {
        const deps = [...Object.values(entry.src.manifest.slots), ...Object.values(entry.src.manifest.documents)]
          .filter((s) => s.template?.hash === UNPINNED).map((s) => `${s.template!.name}@${s.template!.version}`);
        const hashes = new Map<string, string>();
        for (const d of deps) hashes.set(d, (await load(d, [...chain, label])).hash);
        const a = await loadArchive(entry.dir, (ref) => hashes.get(`${ref.name}@${ref.version}`));
        library.add(a);
        return a;
      })();
      loading.set(label, p);
    }
    return p;
  };
  for (const label of sources.keys()) await load(label, []);
  for (const a of library.archives()) {
    const named = namedBy(a, library);
    if (named) checkModels(a, named);
  }
  return library;
}

/** The archives a manifest names by hash, and those they name in turn. Undefined if the library lacks one. */
function namedBy(a: Archive, library: Library): Archive[] | undefined {
  const found = new Map<string, Archive>();
  const next = [a];
  for (let x = next.pop(); x; x = next.pop()) {
    for (const d of [...Object.values(x.manifest.slots), ...Object.values(x.manifest.documents)]) {
      if (!d.template || found.has(d.template.hash)) continue;
      const named = library.get(d.template.hash);
      if (!named) return undefined;
      found.set(named.hash, named);
      next.push(named);
    }
  }
  return [...found.values()];
}

/**
 * Refuses an archive whose models do not load from the base models, its own
 * files and the templates it names by hash (`named`). Those are all its
 * hash fixes: a type that only happens to be loaded beside it, such as one
 * from whatever fills an interface slot, could be missing or differ in
 * another agreement.
 */
export function checkModels(a: Archive, named: readonly Archive[]): void {
  const files = [a, ...named].flatMap((x) => x.files.filter((f) => f.path.endsWith('.cto')).map((f) => ({ path: `${x.name}@${x.version}/${f.path}`, cto: f.text })));
  try {
    modelsFor([...baseModelFiles(), ...files]);
  } catch (e) {
    throw new ArchiveError(`${a.name}@${a.version}: its models do not load from the base models, its own files and the templates it names by hash. ${(e as Error).message}`);
  }
}

// ── Interfaces ──────────────────────────────────────────────────────────

/** Refuses anything but an interface namespace at an exact version: "org.example.api@1.0.0", never a range. */
function checkInterface(ns: unknown, what: string): void {
  if (typeof ns !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*@\d+\.\d+\.\d+$/.test(ns)) {
    throw new ArchiveError(`${what} must name an interface at an exact version (name@1.0.0, not a range): ${String(ns)}`);
  }
}
