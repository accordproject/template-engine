/**
 * Writes the hand-written session vectors (recorded: false). Each expected
 * body is spelled out here from the design, not taken from the engine: this
 * script never runs a template. It only hashes, with the primitives the
 * hashing and canonical-JSON suites pin down.
 *
 *   npx tsx scripts/hand-vectors.ts
 *
 * conformance/vectors/probe/hand-written-savepoint.json, over the probe
 * fixture (conformance/fixtures):
 *
 *   0  instantiation: init in tree order, revision 0, the agreement text drafted at the template's +05:30
 *   1  Ask, the clause declining after it wrote and notified: the clause's write and notification never
 *      existed (its revision stays 0, and the parent's notification takes ordinal 0); the parent commits
 *   2  Refuse: the root declines after writing; a Rejection carries only its Declined
 *   3  Ask expecting doc at revision 0, now 1: StaleRevision {instance doc, expected 0, current 1}, declinedBy doc
 *   4  Boom: a throw after writing and notifying is a Fault, with no body
 *   5  Ask, the clause answering: both commit, the clause's notification first (ordinal 0)
 */
import { join } from 'node:path';
import { digestOf, sha256Hex, templateHash, type SessionVector } from '../src/engine/index.js';
import { readArchiveSource } from '../src/engine/archive.js';
import { CONFORMANCE, writeVector } from './conformance.js';

const RT = 'org.accordproject.runtime@1.0.0';
const TEMPLATE = 'org.accordproject.template@1.0.0';
const PD = 'org.conformance.probedocument@1.0.0';
const PC = 'org.conformance.probeclause@1.0.0';
const API = 'org.conformance.probe.api@1.0.0';

/** A hash as a modelled value holds it, written out by hand: an org.accordproject.crypto@1.0.0 ContentHash, SHA-256 as hex. */
const CRYPTO = 'org.accordproject.crypto@1.0.0';
const typedHash = (hex: string) => ({ $class: `${CRYPTO}.ContentHash`, algorithm: { $class: `${CRYPTO}.HashAlgorithm`, type: 'SHA_256' }, value: hex, encoding: 'HEX' });
/** The same in an agreement record, which carries no $class. */
const recordHash = (hex: string) => ({ algorithm: { type: 'SHA_256' }, value: hex, encoding: 'HEX' });

/** The archives, by the hash of the files and manifest the fixtures declare (the template-hash rule the hashing suite checks). */
const hashOf = (name: string) => {
  const src = readArchiveSource(join(CONFORMANCE, 'fixtures', name));
  return { hash: templateHash(src.manifest, src.files), name: src.name, version: src.version };
};
const doc = hashOf('probe-document');
const clause = hashOf('probe-clause');

const agreementId = 'probe-hand';
const rootData = { $class: `${PD}.ProbeDocumentData`, title: 'Probe agreement', signedAt: '2027-01-04T09:00:00.000Z' };
const clauseData = { $class: `${PC}.ProbeClauseData`, label: 'first' };
// Decision 9: no implicit utcOffset copy. The probe slot binds nothing, so the clause's data is as given (it drafts no dates).
const clauseDataAsMade = clauseData;
const instances = [{ id: 'doc', template: doc.hash, data: rootData }, { id: 'doc/probe', template: clause.hash, data: clauseDataAsMade }];
// Decision 16: one document, no references and no parties, so the agreement's hash covers its id and instances only.
const agreementHash = typedHash(digestOf({ agreementId, instances }));
const documentHash = recordHash(digestOf({ documentId: 'doc', instances }));

const system = { $class: `${RT}.SystemPrincipal` };
/** What the host attests: the system principal, business time and the requestId; and, when the caller's decision rests on it, the instance revision it expects. */
const plainInputs = (now: string, requestId: string, expect?: { instance: string; revision: number }) => ({ principal: system, now, requestId, ...(expect ? { expect } : {}) });

const docState = (asked: number, clauseSaid: string[]) => ({ $class: `${PD}.ProbeDocumentState`, asked, clauseSaid, ticks: 0 });
const clauseState = (count: number) => ({ $class: `${PC}.ProbeClauseState`, count });
const instance = (template: string, revision: number, state: unknown) => ({ $class: `${RT}.InstanceState`, template: typedHash(template), revision, state });
const agreementState = (revision: number, businessTime: string, states: Record<string, unknown>) => ({
  $class: `${RT}.AgreementState`, agreement: agreementId, agreementHash, revision, businessTime, states, pendingEffects: [], timers: [],
});
const ref = (a: { hash: string; name: string; version: string }) => ({ $class: `${TEMPLATE}.TemplateReference`, hash: typedHash(a.hash), name: a.name, version: a.version });
/** An emitted value: its id is (agreement, instance path, revision, ordinal); its $timestamp the commit's business time. */
const emitted = (value: Record<string, unknown>, instancePath: string, revision: number, ordinal: number, now: string) => ({
  ...value, id: `${agreementId}/${instancePath}/${revision}/${ordinal}`, revision, ordinal, $timestamp: now,
});
const committed = (b: { response: unknown; state: unknown; notifications?: unknown[]; artifacts?: unknown[]; revisionFrom: number; revisionTo: number }) => ({
  $class: `${RT}.CommittedBody`, response: b.response, state: b.state, notifications: b.notifications ?? [], effects: [], timersSet: [], timersCancelled: [],
  artifacts: b.artifacts ?? [], revisionFrom: b.revisionFrom, revisionTo: b.revisionTo,
});

const T0 = '2027-01-04T09:00:00.000Z';
const T1 = '2027-01-04T10:00:00.000Z';
const T2 = '2027-01-04T11:00:00.000Z';
// The agreement text: the root's grammar with signedAt in +05:30 and the clause drafted in place; canonical markdown, no trailing newline.
const text = '# Probe agreement\n\nSigned at 2027-01-04T14:30:00.000+05:30.\n\nThe probe clause, first.';

const vector: SessionVector = {
  id: 'probe/hand-written-savepoint',
  description: 'Written by hand from the design (scripts/hand-vectors.ts runs no template): instantiation; a clause that declines after writing and notifying is a savepoint whose write and notification never existed, while its parent commits; a root decline after a write is a Rejection carrying only its Declined; a request expecting an instance revision that has moved on; a Fault; then a clause that answers.',
  semantics: '1.0.0-draft',
  recorded: false,
  archives: [doc.hash, clause.hash].sort(),
  agreement: {
    agreementId, agreementHash: recordHash(agreementHash.value), primary: 'doc',
    documents: [{ documentId: 'doc', documentHash, template: { hash: recordHash(doc.hash) }, data: rootData, clauses: { probe: { template: { hash: recordHash(clause.hash) }, data: clauseData } } }],
  },
  steps: [
    {
      request: null, inputs: plainInputs(T0, 'instantiate'),
      expect: { result: 'Committed', body: committed({
        response: { $class: `${RT}.Instantiated`, agreement: agreementId, agreementHash, $timestamp: T0 },
        state: agreementState(0, T0, { doc: instance(doc.hash, 0, docState(0, [])), 'doc/probe': instance(clause.hash, 0, clauseState(0)) }),
        artifacts: [{ $class: `${RT}.Artifact`, kind: 'agreement', text, hash: typedHash(sha256Hex(text)), template: ref(doc), instance: 'doc' }],
        revisionFrom: -1, revisionTo: 0,
      }) },
    },
    {
      request: { $class: `${PD}.Ask`, clauseDeclines: true } as never, inputs: plainInputs(T1, 'ask-declines'),
      expect: { result: 'Committed', body: committed({
        response: { $class: `${PD}.Asked`, clauseSaid: 'ProbeDeclined', $timestamp: T1 },
        state: agreementState(1, T1, { doc: instance(doc.hash, 1, docState(1, ['ProbeDeclined'])), 'doc/probe': instance(clause.hash, 0, clauseState(0)) }),
        notifications: [emitted({ $class: `${PD}.AnswerRecorded`, clauseSaid: 'ProbeDeclined' }, 'doc', 1, 0, T1)],
        revisionFrom: 0, revisionTo: 1,
      }) },
    },
    {
      request: { $class: `${PD}.Refuse` } as never, inputs: plainInputs(T1, 'refuse'),
      expect: { result: 'Rejection', body: { $class: `${RT}.RejectionBody`, response: { $class: `${PD}.DocumentRefused`, reason: 'Refused after writing', $timestamp: T1 }, declinedBy: 'doc' } },
    },
    {
      request: { $class: `${PD}.Ask`, clauseDeclines: false } as never, inputs: plainInputs(T1, 'ask-stale', { instance: 'doc', revision: 0 }),
      expect: { result: 'Rejection', body: { $class: `${RT}.RejectionBody`, response: { $class: `${RT}.StaleRevision`, instance: 'doc', expected: 0, current: 1, $timestamp: T1 }, declinedBy: 'doc' } },
    },
    { request: { $class: `${PD}.Boom` } as never, inputs: plainInputs(T1, 'boom'), expect: { result: 'Fault' } },
    {
      request: { $class: `${PD}.Ask`, clauseDeclines: false } as never, inputs: plainInputs(T2, 'ask-answers', { instance: 'doc', revision: 1 }),
      expect: { result: 'Committed', body: committed({
        response: { $class: `${PD}.Asked`, clauseSaid: 'ProbeCounted', $timestamp: T2 },
        state: agreementState(2, T2, { doc: instance(doc.hash, 2, docState(2, ['ProbeDeclined', 'ProbeCounted'])), 'doc/probe': instance(clause.hash, 1, clauseState(1)) }),
        notifications: [
          emitted({ $class: `${API}.ProbeNoted`, count: 1 }, 'doc/probe', 2, 0, T2),
          emitted({ $class: `${PD}.AnswerRecorded`, clauseSaid: 'ProbeCounted' }, 'doc', 2, 1, T2),
        ],
        revisionFrom: 1, revisionTo: 2,
      }) },
    },
  ],
};

writeVector('vectors/probe/hand-written-savepoint.json', vector);
console.log(`wrote ${vector.id}: ${vector.steps.length} steps, archives ${vector.archives.map((h) => h.slice(0, 12)).join(', ')}`);
