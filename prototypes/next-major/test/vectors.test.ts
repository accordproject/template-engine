/**
 * Conformance vectors (design: Conformance). Runs the runner
 * (scripts/conformance.ts) over every vector in conformance/: each session
 * vector replays against archives stored by hash and must give the same
 * canonical bytes at every step, and each primitive suite's cases must give
 * their expected values. Then the template-regression comparison: a new
 * version of a template reruns its predecessor's vectors, and every field of
 * every old body must still be there with the same value.
 */
import { appendFileSync, cpSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { defineLogic, draftWith, hexOf, loadLibrary, SEMANTICS_VERSION, templateHash, TestHost, type Archive, type Logic } from '@accordproject/template-engine';
import {
  CONFORMANCE, loadStoredArchive, main, readSuites, readVectors, regressionBreach, replayVector, runSuite, storeArchive, unusedArchives, writeVector,
} from '../scripts/conformance.js';
import { repoPath } from '../src/engine/models.js';

const vectors = readVectors();
const suites = readSuites();
const vectorFile = (id: string) => vectors.find((v) => v.vector.id === id)!.vector;

/** A new version of an archive: other covered bytes (so another hash), and logic that may differ. */
function newVersion(a: Archive, logic: Logic<any> = a.logic as Logic<any>): Archive {
  const files = a.files.map((f) => (f.path === 'logic/logic.ts' ? { ...f, text: `${f.text}// a new version\n` } : f));
  return Object.freeze({ ...a, files: Object.freeze(files), hash: templateHash(a.manifest, files), logic });
}

/** The original logic with each request handler's response passed through `change` (by request $class). */
function changed(a: Archive, change: Record<string, (response: any) => any>): Logic<any> {
  const original = a.logic as Logic<any>;
  const key = (fqn: string) => ({ $class: fqn }) as never;
  let logic = defineLogic<any>().init(original.initFn!);
  for (const [fqn, h] of original.handlers) logic = logic.on(key(fqn), change[fqn] ? ((r: any, s: any) => change[fqn]!(h(r, s))) as never : h as never);
  for (const [fqn, h] of original.outcomes) logic = logic.onOutcome(key(fqn), h as never);
  return logic;
}

describe('conformance vectors', () => {
  it('has the vectors the design asks for', () => {
    expect(vectors.length).toBeGreaterThanOrEqual(2);
    expect(new Set(suites.map((s) => s.suite.suite))).toEqual(new Set(['canonical-json', 'decimals', 'drafting', 'hashing', 'calendars']));
    const results = vectors.flatMap((v) => v.vector.steps.map((s) => s.expect.result));
    for (const kind of ['Committed', 'Rejection', 'Fault'] as const) expect(results).toContain(kind);
  });

  it.each(vectors.map((v) => [v.file, v.vector] as const))('%s has the vector layout', (_file, v) => {
    expect(v.semantics).toBe(SEMANTICS_VERSION);
    expect(typeof v.recorded).toBe('boolean');
    expect(v.archives.length).toBeGreaterThan(0);
    expect(v.steps[0]!.request).toBeNull();
    expect(v.steps[0]!.inputs.expect).toBeUndefined();
    for (const s of v.steps) {
      // Until stable Fault kinds land (template-engine#228), a Fault step expects only its result.
      if (s.expect.result === 'Fault') expect(s.expect).toEqual({ result: 'Fault' });
      else expect(s.expect.body).toBeDefined();
    }
  });

  it.each(vectors.map((v) => [v.file, v.vector] as const))('%s replays byte for byte', async (_file, v) => {
    const report = await replayVector(v);
    expect(report.error).toBeUndefined();
    expect(report.steps.filter((s) => !s.ok)).toEqual([]);
    expect(report.steps).toHaveLength(v.steps.length);
  });

  it.each(suites.map((s) => [s.file, s.suite] as const))('%s passes', async (_file, suite) => {
    expect(suite.semantics).toBe(SEMANTICS_VERSION);
    expect(typeof suite.recorded).toBe('boolean');
    const report = await runSuite(suite);
    expect(report.filter((c) => !c.ok)).toEqual([]);
  });

  it('refuses an archive whose stored bytes do not match its hash', async () => {
    const hash = vectors[0]!.vector.archives[0]!;
    const root = repoPath('out', 'conformance-tampered');
    rmSync(root, { recursive: true, force: true });
    mkdirSync(root, { recursive: true });
    cpSync(join(CONFORMANCE, 'archives', hash), join(root, hash), { recursive: true });
    writeFileSync(join(root, hash, 'text', 'grammar.md'), 'Not the text that was signed.\n');
    await expect(loadStoredArchive(hash, root)).rejects.toThrow(/hashes to/);
    rmSync(root, { recursive: true, force: true });
  });

  it('only step 0 is instantiation: a later step with no request is refused', async () => {
    const v = structuredClone(vectorFile('probe/savepoints-declines-faults-timers'));
    v.steps[1]!.request = null;
    expect(await replayVector(v)).toMatchObject({ ok: false, error: 'Step 1 has no request: step 0, and only step 0, is instantiation' });
  });

  it('a step whose body differs by one field fails, and says where', async () => {
    const v = structuredClone(vectorFile('probe/savepoints-declines-faults-timers'));
    (v.steps[1]!.expect.body as { response: { clauseSaid: string } }).response.clauseSaid = 'Something else';
    const report = await replayVector(v);
    expect(report.ok).toBe(false);
    expect(report.steps[1]).toMatchObject({ ok: false, difference: expect.stringContaining('$.response.clauseSaid') });
    expect(report.steps.filter((s) => !s.ok)).toHaveLength(1);
  });
});

describe('a store in another folder', () => {
  const root = repoPath('out', 'conformance-elsewhere');
  const drafting = suites.find((s) => s.suite.cases.some((c) => c.op === 'draftWith'))!.suite;

  it('replay and drafting read the folder they are given, not the engine\'s own', async () => {
    const archives = join(root, 'empty');
    const report = await replayVector(vectors[0]!.vector, { archives });
    expect(report).toMatchObject({ ok: false, error: expect.stringMatching(/No archive .* under out\/conformance-elsewhere\/empty/) });
    const cases = await runSuite(drafting, { archives });
    expect(cases.length).toBeGreaterThan(0);
    for (const c of cases) expect(c).toMatchObject({ ok: false, difference: expect.stringContaining('No archive') });
  });

  it('the command line runs whatever store it is given', async () => {
    rmSync(root, { recursive: true, force: true });
    cpSync(CONFORMANCE, root, { recursive: true });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(await main([], root)).toBe(0);
      // Loaded archives are kept per folder, so the failing store is a folder of its own.
      cpSync(join(CONFORMANCE, 'vectors'), join(root, 'bare', 'vectors'), { recursive: true });
      expect(await main([], join(root, 'bare'))).toBe(1);
    } finally {
      log.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('a store whose archives the engine does not have', () => {
  const root = repoPath('out', 'conformance-foreign');
  const PD = 'org.conformance.probedocument@1.0.0';
  /** The probe templates with a line added to their logic, so each has a hash of its own. */
  const templates = (set: string) => ['probe-clause', 'probe-document'].map((name) => {
    const dir = join(root, set, name);
    cpSync(join(CONFORMANCE, 'fixtures', name), dir, { recursive: true });
    appendFileSync(join(dir, 'logic', 'logic.ts'), `// ${set}\n`);
    return dir;
  });

  it('the command line replays, drafts and regresses with that store alone', async () => {
    rmSync(root, { recursive: true, force: true });
    mkdirSync(root, { recursive: true });
    symlinkSync(repoPath('src'), join(root, 'src'));
    const library = await loadLibrary(templates('first'));
    const [clause, document] = ['conformance-probe-clause', 'conformance-probe-document'].map((n) => library.named(n, '1.0.0')) as [Archive, Archive];
    const data = { $class: `${PD}.ProbeDocumentData`, title: 'Elsewhere', signedAt: '2027-01-04T09:00:00.000Z' };
    const clauseData = { $class: 'org.conformance.probeclause@1.0.0.ProbeClauseData', label: 'first' };
    const { host } = TestHost.make({
      agreementId: 'elsewhere', primary: 'doc', archives: library.archives(),
      documents: [{ documentId: 'doc', template: { hash: document.hash }, data, clauses: { probe: { template: { hash: clause.hash }, data: clauseData } } }],
    }, { start: '2027-01-04T09:00:00.000Z' });
    host.send({ $class: `${PD}.Ask`, clauseDeclines: false } as never, 'system', { requestId: 'ask-1' });
    for (const a of library.archives()) {
      storeArchive(a, join(root, 'archives'));
      await expect(loadStoredArchive(a.hash)).rejects.toThrow(/No archive/); // not in the engine's own store
    }
    writeVector('vectors/elsewhere.json', host.session('elsewhere', 'A session of another repository'), root);
    const drafted = draftWith(clause, { ...clauseData, utcOffset: '+00:00' } as never);
    mkdirSync(join(root, 'primitives', 'drafting'), { recursive: true });
    writeFileSync(join(root, 'primitives', 'drafting', 'archives.json'), JSON.stringify({
      suite: 'drafting', semantics: SEMANTICS_VERSION, recorded: true,
      cases: [{ op: 'draftWith', args: [clause.hash, { ...clauseData, utcOffset: '+00:00' }], expect: { text: drafted.text, hash: drafted.hash } }],
    }));

    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const said = () => log.mock.calls.flat().join('\n');
    try {
      expect(await main([], root), said()).toBe(0);
      expect(said()).toContain('conformance: 1/1 session vectors (2 steps), 1/1 primitive cases in 1 suites');
      // Only the clause has a new version, so the document must come from the store.
      const [nextClause] = templates('second') as [string, string];
      expect(await main(['regress', nextClause], root), said()).toBe(0);
      expect(said()).toContain('template regression: 1/1 vectors pass');
    } finally {
      log.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('unused archives', () => {
  const root = repoPath('out', 'conformance-unused');
  const usedByVector = vectors[0]!.vector.archives[0]!;
  const drafting = suites.find((s) => s.suite.cases.some((c) => c.op === 'draftWith'))!;
  const usedBySuite = drafting.suite.cases.find((c) => c.op === 'draftWith')!.args[0] as string;
  const unused = 'f'.repeat(64);

  it('the store holds none', () => {
    expect(unusedArchives()).toEqual([]);
  });

  it('names an archive no session lists and no drafting case drafts, and the command line fails', async () => {
    rmSync(root, { recursive: true, force: true });
    for (const hash of vectors[0]!.vector.archives) cpSync(join(CONFORMANCE, 'archives', hash), join(root, 'archives', hash), { recursive: true });
    cpSync(join(CONFORMANCE, 'archives', usedBySuite), join(root, 'archives', usedBySuite), { recursive: true });
    for (const file of [vectors[0]!.file, drafting.file]) cpSync(join(CONFORMANCE, file), join(root, file));
    cpSync(join(CONFORMANCE, 'src'), join(root, 'src'), { recursive: true });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(unusedArchives(root)).toEqual([]);
      expect(await main([], root)).toBe(0);
      cpSync(join(CONFORMANCE, 'archives', usedByVector), join(root, 'archives', unused), { recursive: true });
      expect(unusedArchives(root)).toEqual([unused]);
      expect(await main([], root)).toBe(1);
      expect(log.mock.calls.flat().join('\n')).toContain(`unused archive ${unused}`);
      rmSync(join(root, 'archives', unused, 'package.json')); // half deleted
      expect(unusedArchives(root)).toEqual([unused]);
      expect(unusedArchives(join(root, 'vectors'))).toEqual([]); // no archives folder at all
    } finally {
      log.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('template regression', () => {
  it('every field of the old body must match; new fields are allowed', () => {
    const old = { response: { $class: 'x.Done', count: 1, items: [{ a: 1 }] }, revisionTo: 2 };
    expect(regressionBreach(old, structuredClone(old))).toBeUndefined();
    expect(regressionBreach(old, { ...old, response: { ...old.response, note: 'new' }, extra: true })).toBeUndefined();
    expect(regressionBreach(old, { ...old, response: { ...old.response, count: 2 } })).toMatch(/\$\.response\.count: 1 became 2/);
    expect(regressionBreach(old, { revisionTo: 2 })).toMatch(/\$\.response: .* became absent/);
    expect(regressionBreach(old, { ...old, response: { ...old.response, items: [{ a: 1 }, { a: 2 }] } })).toMatch(/1 items became 2/);
  });

  it('a new version that keeps the behaviour passes its predecessor\'s vectors (old hashes mapped to the new)', async () => {
    const v = vectorFile('probe/savepoints-declines-faults-timers');
    const clause = await loadStoredArchive(hexOf(v.agreement.documents[0]!.clauses!.probe!.template!.hash));
    const next = newVersion(clause);
    expect(next.hash).not.toBe(clause.hash);
    // The vector drives the clause through its parent, so its logic runs in the replay.
    expect(v.steps.filter((s) => /\.Ask$/.test((s.request as { $class?: string } | null)?.$class ?? '')).length).toBeGreaterThan(0);
    const report = await replayVector(v, { replace: new Map([[clause.hash, next]]) });
    expect(report.error).toBeUndefined();
    expect(report.steps).toHaveLength(v.steps.length);
    expect(report.steps.filter((s) => !s.ok)).toEqual([]);
  });

  it('a new version that changes a field of a response fails', async () => {
    const v = vectorFile('probe/savepoints-declines-faults-timers');
    const docHash = hexOf(v.agreement.documents.find((d) => d.documentId === v.agreement.primary)!.template.hash);
    const doc = await loadStoredArchive(docHash);
    const next = newVersion(doc, changed(doc, { 'org.conformance.probedocument@1.0.0.Ask': (r) => ({ ...r, clauseSaid: `${r.clauseSaid}!` }) }));
    const report = await replayVector(v, { replace: new Map([[docHash, next]]) });
    expect(report.ok).toBe(false);
    expect(report.steps.find((s) => !s.ok)).toMatchObject({ step: 1, difference: '$.response.clauseSaid: "ProbeCounted" became "ProbeCounted!"' });
  });

  it('a Commit may not become a Rejection', async () => {
    const v = vectorFile('probe/savepoints-declines-faults-timers');
    const docHash = hexOf(v.agreement.documents.find((d) => d.documentId === v.agreement.primary)!.template.hash);
    const doc = await loadStoredArchive(docHash);
    const next = newVersion(doc, changed(doc, {
      'org.conformance.probedocument@1.0.0.Arm': () => ({ $class: 'org.conformance.probedocument@1.0.0.DocumentRefused', reason: 'No more timers' }),
    }));
    const report = await replayVector(v, { replace: new Map([[docHash, next]]) });
    expect(report.steps.find((s) => !s.ok)).toMatchObject({ expected: 'Committed', actual: 'Rejection' });
  });
});
