/**
 * The conformance runner (design: Conformance): loads every vector in
 * conformance/, runs it through the engine and compares bytes.
 *
 *   npx tsx scripts/conformance.ts                       run every session vector and primitive suite, and
 *                                                        fail if a stored archive is used by none of them
 *   npx tsx scripts/conformance.ts regress <dir>…        template regression: rerun the vectors with each
 *                                                        template directory's archive in place of its predecessor
 *
 * Session vectors (conformance/vectors/**.json) are {id, semantics,
 * recorded, archives, agreement, steps}. Step 0 is instantiation (request
 * null, revision 0); each later step is {request, inputs, expect: {result,
 * body}}, run against the state the step before committed. A step passes
 * when the result kind is the same and the RFC 8785 canonical JSON of the
 * body is the same, byte for byte. A Fault step expects only its result.
 *
 * Archives are stored by hash (conformance/archives/<hash>/: package.json
 * with the manifest, and the files the hash covers). The runner recomputes
 * each hash from the stored bytes and refuses a mismatch, so a vector cannot
 * run against the wrong template. These are source archives: their logic
 * imports the stdlib and generated types from the host's src/, which
 * conformance/src (a link to ../src) puts at the path every archive expects;
 * what they import is outside the hash.
 *
 * Primitive suites (conformance/primitives/<suite>/*.json) are
 * {suite, semantics, recorded, cases: [{op, args, expect} | {op, args, throws: true}]}.
 *
 * Template regression: a template's predecessor's vectors are rerun with
 * the new archive in its place. Every field in the old body must be in the
 * new one with the same value (after the old template's and agreement's
 * hashes are mapped to the new ones); new fields are allowed; the result
 * kind may not change.
 */
import { existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  canonicalJson, digestOf, draftWith, hexOf, trigger, instantiate, isCommitted, isRejection, loadAgreement, loadArchive, loadLibrary, repoPath, templateHash,
  type Archive, type Result, type SessionVector, type VectorStep,
} from '../src/engine/index.js';
import { readArchiveSource, type Manifest } from '../src/engine/archive.js';
import { canonicalText, formatDateTime, textHash } from '../src/engine/draft.js';
import { sha256Hex } from '../src/engine/canonical.js';
import * as money from '../src/stdlib/money.js';
import * as time from '../src/stdlib/time.js';
import type { IAgreementState, IPreciseAmount, IUnit } from '../src/generated/types.js';

export const CONFORMANCE = repoPath('conformance');
const ARCHIVES = join(CONFORMANCE, 'archives');

type Kind = VectorStep['expect']['result'];

export const kindOf = (r: Result): Kind => (isCommitted(r) ? 'Committed' : isRejection(r) ? 'Rejection' : 'Fault');
const bodyOf = (r: Result): unknown => (isCommitted(r) || isRejection(r) ? (r as { body: unknown }).body : undefined);

// ── Archives by hash ────────────────────────────────────────────────────

/** Writes an archive to conformance/archives/<hash>/: its manifest (pinned) in package.json, and the files its hash covers. */
export function storeArchive(a: Archive, root = ARCHIVES): string {
  const dir = join(root, a.hash);
  // `documents` only when the template uses another document (like the hash, which covers it only then).
  const { documents, ...rest } = a.manifest;
  const pkg = { name: a.name, version: a.version, accordproject: Object.keys(documents ?? {}).length ? a.manifest : rest };
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  for (const f of a.files) {
    mkdirSync(dirname(join(dir, f.path)), { recursive: true });
    writeFileSync(join(dir, f.path), f.text);
  }
  const back = readArchiveSource(dir);
  if (templateHash(back.manifest, back.files) !== a.hash) throw new Error(`Stored archive ${a.name}@${a.version} does not hash back to ${a.hash}`);
  return dir;
}

const stored = new Map<string, Promise<Archive>>();

/** Loads an archive from conformance/archives/<hash>/, refusing one whose stored bytes do not hash to its name. */
export function loadStoredArchive(hash: string, root = ARCHIVES): Promise<Archive> {
  const key = join(root, hash);
  let p = stored.get(key);
  if (!p) {
    p = (async () => {
      if (!existsSync(key)) throw new Error(`No archive ${hash} under ${relative(repoPath(), root)}`);
      const src = readArchiveSource(key);
      const h = templateHash(src.manifest, src.files);
      if (h !== hash) throw new Error(`The archive stored as ${hash} hashes to ${h}`);
      const a = await loadArchive(key);
      if (a.hash !== hash) throw new Error(`The archive stored as ${hash} loads as ${a.hash}`);
      return a;
    })();
    stored.set(key, p);
  }
  return p;
}

// ── Session vectors ─────────────────────────────────────────────────────

export interface StepReport {
  step: number;
  expected: Kind;
  actual: Kind;
  ok: boolean;
  /** The first path where the canonical bodies differ (conformance), or where the new body breaks the old (regression). */
  difference?: string;
}

export interface VectorReport {
  id: string;
  file?: string;
  ok: boolean;
  steps: StepReport[];
  error?: string;
}

export interface ReplayOptions {
  /** The folder of archives stored by hash (default: the engine's own, conformance/archives). */
  archives?: string;
  /** Template regression: archives to run in place of the vector's, by the hash they replace. */
  replace?: ReadonlyMap<string, Archive>;
}

/** Replaces every occurrence of each old hash in a JSON value with its new hash. */
function rehash<T>(value: T, map: ReadonlyMap<string, string>): T {
  if (map.size === 0 || value === undefined) return value;
  let s = JSON.stringify(value);
  for (const [from, to] of map) s = s.split(from).join(to);
  return JSON.parse(s) as T;
}

/** The first path at which two values' canonical forms differ. */
export function firstDifference(a: unknown, b: unknown, at = '$'): string | undefined {
  if (canonicalJson(a) === canonicalJson(b)) return undefined;
  if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    if (Array.isArray(a) && Array.isArray(b) && a.length !== b.length) return `${at} (length ${a.length} ≠ ${b.length})`;
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    for (const k of keys) {
      const d = firstDifference((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], Array.isArray(a) ? `${at}[${k}]` : `${at}.${k}`);
      if (d) return d;
    }
  }
  const show = (v: unknown) => (v === undefined ? 'absent' : canonicalJson(v).slice(0, 120));
  return `${at}: ${show(a)} ≠ ${show(b)}`;
}

/**
 * Template regression on one body: every field present in the old body is
 * in the new one with the same value (arrays element by element, the same
 * length); fields only in the new body are allowed. Returns the first
 * breach, or undefined.
 */
export function regressionBreach(old: unknown, now: unknown, at = '$'): string | undefined {
  if (old === null || typeof old !== 'object') {
    return now !== undefined && canonicalJson(old) === canonicalJson(now) ? undefined : `${at}: ${canonicalJson(old)} became ${now === undefined ? 'absent' : canonicalJson(now)}`;
  }
  if (now === null || typeof now !== 'object' || Array.isArray(old) !== Array.isArray(now)) return `${at}: ${canonicalJson(old).slice(0, 80)} became ${now === undefined ? 'absent' : canonicalJson(now).slice(0, 80)}`;
  if (Array.isArray(old)) {
    const n = now as unknown[];
    if (n.length !== old.length) return `${at}: ${old.length} items became ${n.length}`;
    for (let i = 0; i < old.length; i++) {
      const d = regressionBreach(old[i], n[i], `${at}[${i}]`);
      if (d) return d;
    }
    return undefined;
  }
  for (const k of Object.keys(old).sort()) {
    const d = regressionBreach((old as Record<string, unknown>)[k], (now as Record<string, unknown>)[k], `${at}.${k}`);
    if (d) return d;
  }
  return undefined;
}

/**
 * Replays one session vector. Without `replace`, engine conformance: each
 * step's canonical body must be byte-identical to the vector's. With it,
 * template regression: each old body must be contained in the new one.
 */
export async function replayVector(v: SessionVector, options: ReplayOptions = {}): Promise<VectorReport> {
  const report: VectorReport = { id: v.id, ok: false, steps: [] };
  const replace = options.replace ?? new Map<string, Archive>();
  const regression = replace.size > 0;
  try {
    const hashes = new Map<string, string>();
    for (const [from, a] of replace) if (v.archives.includes(from)) hashes.set(from, a.hash);
    const archives = await Promise.all(v.archives.map((h) => replace.get(h) ?? loadStoredArchive(h, options.archives)));
    // Conformance: the vector's agreement and document hashes are given, and must match. Regression: the new archives move them.
    const given = regression
      ? { ...rehash(v.agreement, hashes), agreementHash: undefined, documents: rehash(v.agreement.documents, hashes).map(({ documentHash: _, ...d }) => d) }
      : v.agreement;
    const agreement = loadAgreement({ ...given, archives });
    const recorded = hexOf(v.agreement.agreementHash);
    if (!regression && agreement.hash !== recorded) throw new Error(`The agreement hashes to ${agreement.hash}, not ${recorded}`);
    if (hashes.size) hashes.set(recorded, agreement.hash);

    let state: IAgreementState | undefined;
    for (const [i, step] of v.steps.entries()) {
      const inputs = rehash(step.inputs, hashes);
      let r: Result;
      if (i === 0) {
        if (step.request !== null) throw new Error('Step 0 must be instantiation (request null)');
        r = instantiate(agreement, inputs);
      } else {
        if (step.request === null) throw new Error(`Step ${i} has no request: step 0, and only step 0, is instantiation`);
        if (!state) throw new Error(`Step ${i} has no state: instantiation did not commit`);
        r = trigger(agreement, state, rehash(step.request, hashes), inputs);
      }
      const actual = kindOf(r);
      const s: StepReport = { step: i, expected: step.expect.result, actual, ok: actual === step.expect.result };
      if (s.ok && actual !== 'Fault') {
        const d = regression
          ? regressionBreach(rehash(step.expect.body, hashes), bodyOf(r))
          : canonicalJson(bodyOf(r)) === canonicalJson(step.expect.body) ? undefined : firstDifference(bodyOf(r), step.expect.body) ?? 'bytes differ';
        if (d) Object.assign(s, { ok: false, difference: d });
      }
      report.steps.push(s);
      if (isCommitted(r)) state = r.body.state;
    }
    report.ok = report.steps.every((s) => s.ok);
  } catch (e) {
    report.error = (e as Error).message;
  }
  return report;
}

export function readVectors(root = CONFORMANCE): { file: string; vector: SessionVector }[] {
  return globSync('vectors/**/*.json', { cwd: root }).sort().map((file) => ({ file, vector: JSON.parse(readFileSync(join(root, file), 'utf8')) as SessionVector }));
}

/** Writes a vector as reviewable JSON (the runner compares canonical bytes, so layout does not matter). */
export function writeVector(file: string, v: SessionVector, root = CONFORMANCE): void {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), `${JSON.stringify(v, null, 1)}\n`);
}

// ── Primitive suites ────────────────────────────────────────────────────

export interface PrimitiveCase {
  op: string;
  args: unknown[];
  expect?: unknown;
  /** The operation must fail (no stable error kinds yet: template-engine#228). */
  throws?: boolean;
  note?: string;
}

export interface PrimitiveSuite {
  suite: string;
  semantics: string;
  recorded: boolean;
  description?: string;
  cases: PrimitiveCase[];
}

const big = (x: unknown) => BigInt(String(x));
const amt = (x: unknown) => x as IPreciseAmount;

async function draftStored(hash: string, data: Record<string, unknown>, archives?: string): Promise<{ text: string; hash: string }> {
  const { text, hash: drafted } = draftWith(await loadStoredArchive(hash, archives), data as never);
  return { text, hash: drafted };
}

/** The operations primitive suites name: the engine's own and the stdlib's, with JSON in and out (integers beyond doubles as strings). */
export const OPS: Record<string, (...args: any[]) => unknown | Promise<unknown>> = {
  // canonical JSON and hashing
  canonicalJson: (v: unknown) => canonicalJson(v),
  sha256Hex: (s: string) => sha256Hex(s),
  digestOf: (v: unknown) => digestOf(v),
  templateHash: (manifest: Manifest, files: { path: string; text: string }[]) => templateHash(manifest, files),
  // drafting
  canonicalText: (t: string) => canonicalText(t),
  textHash: (t: string) => textHash(t),
  formatDateTime: (iso: string, pattern: string, offset: string) => formatDateTime(iso, pattern, offset),
  draftWith: (hash: string, data: Record<string, unknown>) => draftStored(hash, data),
  // decimals and money (PreciseAmount: an integer unscaledValue at the unit's scale)
  'money.parse': (text: string, unit: IUnit) => money.parse(text, unit),
  'money.add': (a: unknown, b: unknown) => money.add(amt(a), amt(b)),
  'money.sub': (a: unknown, b: unknown) => money.sub(amt(a), amt(b)),
  'money.compare': (a: unknown, b: unknown) => money.compare(amt(a), amt(b)),
  'money.multiply': (a: unknown, n: unknown) => money.multiply(amt(a), big(n)),
  'money.rescale': (a: unknown, scale: number) => money.rescale(amt(a), scale),
  'money.decimal': (a: unknown) => money.decimal(amt(a)),
  'money.divideHalfEven': (n: unknown, d: unknown) => money.divideHalfEven(big(n), big(d)).toString(),
  // calendars (ISO 8601 instants; no time zones)
  'time.addDays': (iso: string, days: number) => time.addDays(iso, days),
  'time.dateOf': (iso: string) => time.dateOf(iso),
  'time.monthOf': (iso: string) => time.monthOf(iso),
  'time.isLastDayOfMonth': (iso: string) => time.isLastDayOfMonth(iso),
  'time.later': (a: string, b: string) => time.later(a, b),
  'time.isBefore': (a: string, b: string) => time.isBefore(a, b),
};

export interface CaseReport {
  index: number;
  op: string;
  ok: boolean;
  difference?: string;
}

/** Runs a suite's cases. `archives` is the folder draftWith reads stored archives from, as for replayVector. */
export async function runSuite(suite: PrimitiveSuite, { archives }: Pick<ReplayOptions, 'archives'> = {}): Promise<CaseReport[]> {
  const out: CaseReport[] = [];
  for (const [index, c] of suite.cases.entries()) {
    const op: ((...args: any[]) => unknown) | undefined = c.op === 'draftWith' ? (hash, data) => draftStored(hash, data, archives) : OPS[c.op];
    if (!op) {
      out.push({ index, op: c.op, ok: false, difference: `unknown op ${c.op}` });
      continue;
    }
    try {
      const got = await op(...c.args);
      if (c.throws) out.push({ index, op: c.op, ok: false, difference: `expected a failure, got ${canonicalJson(got)}` });
      else if (canonicalJson(got) === canonicalJson(c.expect)) out.push({ index, op: c.op, ok: true });
      else out.push({ index, op: c.op, ok: false, difference: firstDifference(got, c.expect) ?? 'bytes differ' });
    } catch (e) {
      out.push(c.throws ? { index, op: c.op, ok: true } : { index, op: c.op, ok: false, difference: `threw: ${(e as Error).message}` });
    }
  }
  return out;
}

export function readSuites(root = CONFORMANCE): { file: string; suite: PrimitiveSuite }[] {
  return globSync('primitives/*/*.json', { cwd: root }).sort().map((file) => ({ file, suite: JSON.parse(readFileSync(join(root, file), 'utf8')) as PrimitiveSuite }));
}

/** The stored archives that no session lists and no drafting case drafts, such as those a re-recording left behind. Delete them by hand. */
export function unusedArchives(root = CONFORMANCE): string[] {
  const used = new Set([
    ...readVectors(root).flatMap(({ vector }) => vector.archives),
    ...readSuites(root).flatMap(({ suite }) => suite.cases.filter((c) => c.op === 'draftWith').map((c) => c.args[0] as string)),
  ]);
  return globSync('archives/*', { cwd: root }).map((p) => basename(p)).filter((hash) => !used.has(hash)).sort();
}

// ── Template regression ─────────────────────────────────────────────────

/**
 * Reruns every vector that uses an archive named like one of `archives`
 * (same template name, a different hash) with the new archive in its place.
 */
export async function regress(archives: readonly Archive[], root = CONFORMANCE): Promise<VectorReport[]> {
  const out: VectorReport[] = [];
  for (const { file, vector } of readVectors(root)) {
    const replace = new Map<string, Archive>();
    for (const h of vector.archives) {
      const old = await loadStoredArchive(h, join(root, 'archives'));
      const next = archives.find((a) => a.name === old.name && a.hash !== h);
      if (next) replace.set(h, next);
    }
    if (replace.size) out.push({ ...(await replayVector(vector, { replace, archives: join(root, 'archives') })), file });
  }
  return out;
}

// ── CLI ─────────────────────────────────────────────────────────────────

/** The command line, over the vectors, suites and archives under `root`. Returns the exit code. */
export async function main(argv: string[], root = CONFORMANCE): Promise<number> {
  const archives = join(root, 'archives');
  const print = (r: VectorReport) => {
    const bad = r.steps.filter((s) => !s.ok);
    console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.file ?? r.id}: ${r.steps.length} steps${r.error ? `; ${r.error}` : ''}`);
    for (const s of bad) console.log(`       step ${s.step}: expected ${s.expected}, got ${s.actual}${s.difference ? `; ${s.difference}` : ''}`);
  };
  if (argv[0] === 'regress') {
    const dirs = argv.slice(1);
    if (!dirs.length) throw new Error('regress needs one or more template directories');
    // The stored archives stand in for the packaging step: a new template's unpinned references pin to them by name and version.
    const library = await loadLibrary(dirs);
    const reports = await regress(library.archives(), root);
    reports.forEach(print);
    console.log(`template regression: ${reports.filter((r) => r.ok).length}/${reports.length} vectors pass`);
    return reports.every((r) => r.ok) ? 0 : 1;
  }
  let failed = 0;
  const vectors = readVectors(root);
  for (const { file, vector } of vectors) {
    const r = { ...(await replayVector(vector, { archives })), file };
    if (!r.ok) failed++;
    print(r);
  }
  let cases = 0;
  let caseFailures = 0;
  const suites = readSuites(root);
  for (const { file, suite } of suites) {
    const rs = await runSuite(suite, { archives });
    cases += rs.length;
    const bad = rs.filter((c) => !c.ok);
    caseFailures += bad.length;
    console.log(`${bad.length ? 'FAIL' : 'ok  '} ${file}: ${rs.length - bad.length}/${rs.length} cases`);
    for (const c of bad) console.log(`       case ${c.index} (${c.op}): ${c.difference}`);
  }
  const unused = unusedArchives(root);
  for (const hash of unused) console.log(`FAIL unused archive ${hash}: no session or drafting case uses it; delete its folder`);
  const steps = vectors.reduce((n, v) => n + v.vector.steps.length, 0);
  console.log(`conformance: ${vectors.length - failed}/${vectors.length} session vectors (${steps} steps), ${cases - caseFailures}/${cases} primitive cases in ${suites.length} suites`);
  return failed || caseFailures || unused.length ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exit(await main(process.argv.slice(2)));
}
