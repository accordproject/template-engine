/**
 * Records the conformance vectors: runs the probe fixture through the test
 * host, and writes the session as an end-to-end vector
 * (conformance/vectors/), with every archive it ran stored by hash
 * (conformance/archives/<hash>/). Also records the drafting suite that
 * drafts a real archive (conformance/primitives/drafting/archives.json).
 *
 *   npm run record
 *
 * Every time and request id is fixed in this script, so two runs write the
 * same bytes. A recording freezes whatever happened, bugs included: review a
 * re-recorded vector's diff before it counts.
 *
 * Hand-written vectors and suites (recorded: false) are not touched. The
 * copyright licence's vectors are recorded by its own test
 * (samples/copyright-license-agreement-poc).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isCommitted, loadLibrary, TestHost, type Archive, type Result, type SessionVector } from '../src/engine/index.js';
import type { Typed } from '../src/engine/factories.js';
import { repoPath } from '../src/engine/models.js';
import { draftWith, SEMANTICS_VERSION } from '../src/engine/trigger.js';
import { CONFORMANCE, storeArchive, writeVector, type PrimitiveSuite } from './conformance.js';

const recorded: { file: string; vector: SessionVector }[] = [];
const archivesUsed = new Map<string, Archive>();

function expectKind(label: string, r: Result, kind: 'Committed' | 'Rejection' | 'Fault', response?: string): Result {
  const got = r.$class.split('.').pop();
  const said = isCommitted(r) || got === 'Rejection' ? ((r as { body: { response: Typed } }).body.response.$class.split('.').pop()) : undefined;
  if (got !== kind || (response && said !== response)) throw new Error(`${label}: expected ${kind}${response ? ` ${response}` : ''}, got ${got} ${said ?? (r as { message?: string }).message ?? ''}`);
  return r;
}

function save(host: TestHost, file: string, id: string, description: string): void {
  for (const a of host.agreement.archives.values()) archivesUsed.set(a.hash, a);
  recorded.push({ file, vector: host.session(id, description) });
}

// ── The probe fixture: savepoints, root declines, Faults, timers ─────

const fixtures = await loadLibrary(['probe-clause', 'probe-document'].map((n) => join(CONFORMANCE, 'fixtures', n)));
const probeDocument = fixtures.named('conformance-probe-document', '1.0.0');
const probeClause = fixtures.named('conformance-probe-clause', '1.0.0');
const PD = 'org.conformance.probedocument@1.0.0';
export const probeAgreement = {
  agreementId: 'probe-1',
  primary: 'doc',
  documents: [{
    documentId: 'doc', template: { hash: probeDocument.hash }, data: { $class: `${PD}.ProbeDocumentData`, title: 'Probe agreement', signedAt: '2027-01-04T09:00:00.000Z' },
    clauses: { probe: { template: { hash: probeClause.hash }, data: { $class: 'org.conformance.probeclause@1.0.0.ProbeClauseData', label: 'first' } } },
  }],
  archives: fixtures.archives(),
};

{
  const { host } = TestHost.make(probeAgreement, { start: '2027-01-04T09:00:00.000Z' });
  host.at('2027-01-04T10:00:00.000Z');
  const ask = (declines: boolean) => ({ $class: `${PD}.Ask`, clauseDeclines: declines }) as Typed;
  expectKind('ask', host.send(ask(false), 'system', { requestId: 'ask-1' }), 'Committed', 'Asked');
  expectKind('ask, clause declines', host.send(ask(true), 'system', { requestId: 'ask-2' }), 'Committed', 'Asked');
  expectKind('refuse', host.send({ $class: `${PD}.Refuse` } as Typed, 'system', { requestId: 'refuse-1' }), 'Rejection', 'DocumentRefused');
  expectKind('boom', host.send({ $class: `${PD}.Boom` } as Typed, 'system', { requestId: 'boom-1' }), 'Fault');
  expectKind('stale', host.send(ask(false), 'system', { requestId: 'ask-stale', expect: { revision: 0 } }), 'Rejection', 'StaleRevision');
  expectKind('not handled', host.send({ $class: 'org.conformance.probe.api@1.0.0.Probe', decline: false } as Typed, 'system', { requestId: 'probe-at-root' }), 'Rejection', 'RequestNotAccepted');
  expectKind('arm', host.send({ $class: `${PD}.Arm` } as Typed, 'system', { requestId: 'arm-1' }), 'Committed', 'Armed');
  host.at('2027-01-05T10:00:00.000Z');
  const fired = host.fireDueTimers();
  if (fired.length !== 1) throw new Error(`Expected one timer firing, got ${fired.length}`);
  expectKind('tick', fired[0]!, 'Committed', 'DocumentRefused');
  save(host, 'vectors/probe/savepoints-declines-faults-timers.json', 'probe/savepoints-declines-faults-timers',
    'The probe fixture (conformance/fixtures): a clause call that answers is kept; one that declines after writing and notifying is a savepoint (its writes and notification are discarded; the parent commits its own); the root declining after a write commits nothing (Rejection); a throw after a write and a notification is a Fault; a stale instance revision is StaleRevision; a request the root does not handle is RequestNotAccepted; a timer whose firing declines after writing comes back inside a Committed result that consumes the timer and changes nothing else.');
}

// ── Write ───────────────────────────────────────────────────────────────

// A text template, drafted outside any agreement: the licence's schedule of licensed works.
const scheduleDir = repoPath('samples', 'copyright-license-agreement-poc', 'schedule');
const schedule = (await loadLibrary([scheduleDir])).named('copyright-license-schedule-poc', '0.1.0');
for (const a of [...archivesUsed.values(), schedule]) storeArchive(a);
for (const { file, vector } of recorded) writeVector(file, vector);

// Recorded (the expected text is what the engine drafted), then reviewed.
const data = JSON.parse(readFileSync(join(scheduleDir, 'sample.json'), 'utf8')) as Record<string, unknown>;
const draftCases = [
  { args: [schedule.hash, data], note: 'The schedule of licensed works (samples/copyright-license-agreement-poc/schedule/sample.json)' },
  { args: [schedule.hash, { ...data, utcOffset: '+05:30' }], note: 'The same schedule drafted at +05:30' },
].map((c) => {
  const d = draftWith(schedule, c.args[1] as never);
  return { op: 'draftWith', args: c.args, expect: { text: d.text, hash: d.hash }, note: c.note };
});
const suite: PrimitiveSuite = {
  suite: 'drafting', semantics: SEMANTICS_VERSION, recorded: true,
  description: 'draftWith over archives stored by hash: the text and its hash (SHA-256 over the canonical markdown). Recorded from the engine and reviewed.',
  cases: draftCases,
};
writeFileSync(join(CONFORMANCE, 'primitives', 'drafting', 'archives.json'), `${JSON.stringify(suite, null, 1)}\n`);

console.log(`recorded ${recorded.length} session vectors, ${archivesUsed.size + 1} archives, ${draftCases.length} drafting cases`);
