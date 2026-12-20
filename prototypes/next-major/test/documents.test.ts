/**
 * Decision 16: an agreement holds documents. On small in-memory templates:
 *
 *   - a primary document with logic (where a caller's request enters), a
 *     document with logic it uses through an interface, and a text
 *     document (a schedule) it reads;
 *   - instance ids by document; init, state and drafting per document;
 *   - a call to another document is a savepoint;
 *   - outcomes, timers and operator requests reach an instance in a
 *     non-primary document;
 *   - the load-time checks on references;
 *   - self.agreementTermsHash and an acceptance bound to it.
 *
 * Fixture logic names its types by $class: these are not product templates.
 */
import { describe, expect, it } from 'vitest';
import {
  AgreementError, archiveFrom, contentHash, defineLogic, hexOf, digestOf, draftInstance, isCommitted, isRejection, loadAgreement, SEMANTICS, TestHost,
  type AgreementDocumentSpec, type AgreementSpec, type Archive, type ArchiveFile, type Manifest, type Result,
} from '@accordproject/template-engine';
import type { Typed } from '../src/engine/factories.js';

const RT = 'org.accordproject.runtime@1.0.0';
const PRIMARY = 'org.test.primary@1.0.0';
const SERVICE = 'org.test.service@1.0.0';
const SVC = 'org.test.svc.api@1.0.0';
const SCHEDULE = 'org.test.schedule@1.0.0';
const START = '2027-01-04T09:00:00.000Z';
const type = (fqn: string) => ({ $class: fqn }) as never;

// ── Models ──────────────────────────────────────────────────────────────

const svcApi = `namespace ${SVC}
import org.accordproject.runtime@1.0.0.{Request, Response, Declined, Notification, OperatorRequest, Returns, Declines, Emits}

@Returns(Served)
@Declines(SvcNo)
@Emits(SvcNoted)
transaction Serve extends Request {
  o String mode optional
}

/** Sets a timer and emits an effect. */
@Returns(Served)
transaction ArmSvc extends Request {}

@Returns(Served)
transaction Sweep extends OperatorRequest {}

transaction Served extends Response {
  o Integer serves optional
}
transaction SvcNo extends Declined {
  o String reason
}
event SvcNoted extends Notification {}
`;

const primaryModel = `namespace ${PRIMARY}
import org.accordproject.templatedata@1.0.0.{TemplateData, StateData}
import org.accordproject.runtime@1.0.0.{Request, Response, Declined}

concept PrimaryData extends TemplateData {
  o String holder
}
concept PrimaryState extends StateData {
  o Integer count
  o Integer accepted
}
transaction Call extends Request {
  o String mode optional
}
transaction ReadSchedule extends Request {}
transaction Accept extends Request {
  o String digest
}
transaction Arm extends Request {}
transaction Called extends Response {
  o String said optional
  o String title optional
  o String documentId optional
  o Boolean hasTrigger optional
  o String agreementId optional
}
transaction Accepted extends Response {
  o String agreementTermsHash
}
transaction AcceptNo extends Declined {
  o String reason
}
`;

const serviceModel = `namespace ${SERVICE}
import org.accordproject.templatedata@1.0.0.{TemplateData, StateData}
import org.accordproject.runtime@1.0.0.{TimerFiring, Effect}

concept ServiceData extends TemplateData {
  o String name
}
concept ServiceState extends StateData {
  o Integer serves
  o Integer ticks
  o Integer outcomes
  o Integer sweeps
}
transaction SvcTick extends TimerFiring {}
event SvcEffect extends Effect {
  o String note
}
`;

const scheduleModel = `namespace ${SCHEDULE}
import org.accordproject.templatedata@1.0.0.{TemplateData}
concept ScheduleData extends TemplateData {
  o String title
}
`;

// ── Logic ───────────────────────────────────────────────────────────────

/** The digest a party signs to accept the whole agreement: it binds the agreement's terms version. */
const acceptanceDigest = (agreementTermsHash: string) => digestOf({ accepting: 'the agreement', agreementTermsHash });

const primaryLogic = defineLogic<any>()
  .init((self) => self.setState({ $class: `${PRIMARY}.PrimaryState`, count: 0, accepted: 0 }))
  .on(type(`${PRIMARY}.Call`), (request: { mode?: string }, self) => {
    self.setState({ ...self.state, count: self.state.count + 1 });
    const answer = self.documents.svc.trigger({ $class: `${SVC}.Serve`, ...(request.mode ? { mode: request.mode } : {}) });
    if (request.mode === 'pass' && answer.$class === `${SVC}.SvcNo`) return answer;
    return { $class: `${PRIMARY}.Called`, said: answer.$class.split('.').pop() };
  })
  .on(type(`${PRIMARY}.ReadSchedule`), (_r, self) => ({
    $class: `${PRIMARY}.Called`, title: self.documents.sched.data.title, documentId: self.documents.sched.documentId,
    hasTrigger: typeof self.documents.sched.trigger === 'function', agreementId: self.agreementId,
  }))
  .on(type(`${PRIMARY}.Accept`), (request: { digest: string }, self) => {
    if (request.digest !== acceptanceDigest(self.agreementTermsHash)) return { $class: `${PRIMARY}.AcceptNo`, reason: 'The acceptance is not over the agreement as it stands' };
    self.setState({ ...self.state, accepted: self.state.accepted + 1 });
    return { $class: `${PRIMARY}.Accepted`, agreementTermsHash: self.agreementTermsHash };
  })
  .on(type(`${PRIMARY}.Arm`), (_r, self) => {
    const answer = self.documents.svc.trigger({ $class: `${SVC}.ArmSvc` });
    return { $class: `${PRIMARY}.Called`, said: answer.$class.split('.').pop() };
  });

const serviceState = (s: Record<string, number>, change: Record<string, number>) => ({ $class: `${SERVICE}.ServiceState`, ...s, ...change });
const serviceLogic = defineLogic<any>()
  .init((self) => self.setState({ $class: `${SERVICE}.ServiceState`, serves: 0, ticks: 0, outcomes: 0, sweeps: 0 }))
  .on(type(`${SVC}.Serve`), (request: { mode?: string }, self) => {
    self.setState(serviceState(self.state, { serves: self.state.serves + 1 }));
    self.notify({ $class: `${SVC}.SvcNoted` } as never);
    if (request.mode === 'decline' || request.mode === 'pass') return { $class: `${SVC}.SvcNo`, reason: 'asked to decline' };
    return { $class: `${SVC}.Served`, serves: self.state.serves };
  })
  .on(type(`${SVC}.ArmSvc`), (_r, self) => {
    self.setTimer('tick', '2027-01-05T09:00:00.000Z', { $class: `${SERVICE}.SvcTick` } as never);
    self.emit({ $class: `${SERVICE}.SvcEffect`, note: 'armed' } as never);
    return { $class: `${SVC}.Served` };
  })
  .on(type(`${SVC}.Sweep`), (_r, self) => {
    self.setState(serviceState(self.state, { sweeps: self.state.sweeps + 1 }));
    return { $class: `${SVC}.Served` };
  })
  .on(type(`${SERVICE}.SvcTick`), (_r, self) => {
    self.setState(serviceState(self.state, { ticks: self.state.ticks + 1 }));
    return { $class: `${SVC}.Served` };
  })
  .onOutcome(type(`${SERVICE}.SvcEffect`), (_o, self) => {
    self.setState(serviceState(self.state, { outcomes: self.state.outcomes + 1 }));
  });

// ── Archives ────────────────────────────────────────────────────────────

const manifest = (m: Partial<Manifest>): Manifest => ({ semantics: SEMANTICS, implements: [], slots: {}, reads: {}, documents: {}, ...m });
const files = (entries: Record<string, string>): ArchiveFile[] => Object.entries(entries).map(([path, text]) => ({ path, text }));

function scheduleArchive(grammar = 'Schedule: {{title}}.\n', version = '1.0.0'): Archive {
  return archiveFrom({ name: 'test-schedule', version, manifest: manifest({}), files: files({ 'model/model.cto': scheduleModel, 'text/grammar.md': grammar }) });
}

function serviceArchive(opts: { documents?: Manifest['documents']; version?: string; logicFile?: string } = {}): Archive {
  return archiveFrom({
    name: 'test-service', version: opts.version ?? '1.0.0',
    manifest: manifest({ implements: ['org.test.svc.api@1.0.0'], documents: opts.documents ?? {} }),
    files: files({
      'model/model.cto': serviceModel, 'model/api.cto': svcApi, 'text/grammar.md': 'Service {{name}}.\n',
      'logic/logic.ts': opts.logicFile ?? '// in memory: test-service\n',
    }),
    logic: serviceLogic,
  });
}

function primaryArchive(schedule: Archive, documents?: Manifest['documents']): Archive {
  return archiveFrom({
    name: 'test-primary', version: '1.0.0',
    manifest: manifest({
      documents: documents ?? {
        svc: { interface: 'org.test.svc.api@1.0.0' },
        sched: { template: { hash: schedule.hash, name: schedule.name, version: schedule.version } },
      },
    }),
    files: files({ 'model/model.cto': primaryModel, 'text/grammar.md': 'Licence for {{holder}}, with its schedule attached.\n', 'logic/logic.ts': '// in memory: test-primary\n' }),
    logic: primaryLogic,
  });
}

interface Parts { schedule?: Archive; service?: Archive; primary?: Archive; scheduleTitle?: string; serviceName?: string }
function spec(parts: Parts = {}, change: (docs: AgreementDocumentSpec[]) => AgreementDocumentSpec[] = (d) => d): AgreementSpec {
  const schedule = parts.schedule ?? scheduleArchive();
  const service = parts.service ?? serviceArchive();
  const primary = parts.primary ?? primaryArchive(schedule);
  return {
    agreementId: 'test-docs',
    primary: 'licence',
    documents: change([
      { documentId: 'licence', template: { hash: primary.hash }, data: { holder: 'Ada Lovelace' }, references: { svc: 'service', sched: 'schedule' } },
      { documentId: 'service', template: { hash: service.hash }, data: { name: parts.serviceName ?? 'Fulfilment' } },
      { documentId: 'schedule', template: { hash: schedule.hash }, data: { title: parts.scheduleTitle ?? 'Licensed works' } },
    ]),
    archives: [...new Map([primary, service, schedule].map((a) => [a.hash, a])).values()],
  };
}

const made = (s = spec()) => TestHost.make(s, { start: START });
const responseOf = (r: Result) => (r as unknown as { body: { response: Typed & Record<string, unknown> } }).body.response;
const ask = (name: string, fields: Record<string, unknown> = {}) => ({ $class: `${PRIMARY}.${name}`, ...fields }) as Typed;

// ── Tests ───────────────────────────────────────────────────────────────

describe('an agreement holds documents (decision 16)', () => {
  it('makes each document the root of its own tree: ids by document, init primary first, state for documents with logic, one draft per document', () => {
    const { host, result } = made();
    const a = host.agreement;
    expect(a.primary).toBe('licence');
    expect([...a.documents.keys()]).toEqual(['licence', 'service', 'schedule']);
    expect(a.order).toEqual(['licence', 'service', 'schedule']);
    expect(a.instances.get('schedule')!).toMatchObject({ document: 'schedule', text: true });
    expect(a.documents.get('schedule')!.text).toBe(true);
    expect(Object.keys(host.state.states)).toEqual(['licence', 'service']);
    // Each document drafts its own text and hash.
    expect(result.body.artifacts.map((x) => [x.kind, x.instance, x.text])).toEqual([
      ['agreement', 'licence', 'Licence for Ada Lovelace, with its schedule attached.'],
      ['agreement', 'service', 'Service Fulfilment.'],
      ['agreement', 'schedule', 'Schedule: Licensed works.'],
    ]);
    expect(result.body.artifacts[2]!.hash).toEqual(contentHash(draftInstance(a, 'schedule').hash));
    // The record is the agreement as given, with the hashes the engine computed; giving them back loads the same agreement.
    expect(a.record).toMatchObject({ agreementId: 'test-docs', agreementHash: { algorithm: { type: 'SHA_256' }, value: a.hash, encoding: 'HEX' }, primary: 'licence' });
    expect(a.record.documents.map((d) => [d.documentId, hexOf(d.documentHash)])).toEqual([...a.documents.values()].map((d) => [d.documentId, d.documentHash]));
    expect(loadAgreement({ ...a.record, archives: spec().archives }).hash).toBe(a.hash);
  });

  it("a caller's request enters the primary document's root; one addressed to another document is not accepted", () => {
    const { host } = made();
    expect(responseOf(host.send(ask('Call'), 'system'))).toMatchObject({ $class: `${PRIMARY}.Called`, said: 'Served' });
    const r = host.send({ $class: `${SVC}.Serve` } as Typed, 'system', { instance: 'service' });
    expect(isRejection(r) && r.body).toMatchObject({ response: { $class: `${RT}.RequestNotAccepted`, reason: expect.stringMatching(/enters at the primary document's root, licence/) }, declinedBy: 'service' });
  });

  it('a call from the primary to another document is a savepoint: on a decline its writes and notifications are discarded', () => {
    const { host } = made();
    const declined = host.send(ask('Call', { mode: 'decline' }), 'system');
    expect(isCommitted(declined)).toBe(true);
    if (!isCommitted(declined)) return;
    expect(declined.body.response).toMatchObject({ said: 'SvcNo' });
    expect(declined.body.notifications).toEqual([]);
    expect(host.stateOf<{ count: number }>('licence').count).toBe(1);
    expect(host.stateOf<{ serves: number }>('service').serves).toBe(0);
    expect(host.revisionOf('service')).toBe(0);

    const served = host.send(ask('Call'), 'system');
    expect(isCommitted(served) && served.body.notifications.map((n) => [n.$class, n.id])).toEqual([[`${SVC}.SvcNoted`, 'test-docs/service/2/0']]);
    expect(host.stateOf<{ serves: number }>('service').serves).toBe(1);

    // A decline the primary passes up unchanged names the document that made it.
    const passed = host.send(ask('Call', { mode: 'pass' }), 'system');
    expect(isRejection(passed) && passed.body).toMatchObject({ response: { $class: `${SVC}.SvcNo` }, declinedBy: 'service' });
  });

  it("reads a text document's data; a text document has no trigger", () => {
    const { host } = made();
    expect(responseOf(host.send(ask('ReadSchedule'), 'system'))).toMatchObject({ title: 'Licensed works', documentId: 'schedule', hasTrigger: false });
  });

  it('outcomes, timers and operator requests reach an instance in a non-primary document', () => {
    const { host } = made();
    const armed = host.send(ask('Arm'), 'system');
    expect(isCommitted(armed) && armed.body.effects.map((e) => e.id)).toEqual(['test-docs/service/1/0']);
    expect(host.state.pendingEffects.map((p) => p.instance)).toEqual(['service']);
    expect(host.state.timers.map((t) => [t.instance, t.timer.id])).toEqual([['service', 'tick']]);

    const [outcome] = host.deliverEffects();
    expect(isCommitted(outcome!) && outcome.body.response.$class).toBe(`${RT}.EffectOutcomeRecorded`);
    expect(host.stateOf<{ outcomes: number }>('service').outcomes).toBe(1);

    host.at('2027-01-05T09:00:00.000Z');
    const [fired] = host.fireDueTimers();
    expect(isCommitted(fired!)).toBe(true);
    expect(host.stateOf<{ ticks: number }>('service').ticks).toBe(1);

    const swept = host.operator({ $class: `${SVC}.Sweep` } as Typed);
    expect(swept).toHaveLength(1);
    expect(isCommitted(swept[0]!)).toBe(true);
    expect(host.stateOf<{ sweeps: number }>('service').sweeps).toBe(1);
  });

  it('refuses a cycle of document references', () => {
    const peer = { peer: { interface: 'org.test.svc.api@1.0.0', optional: true } };
    const service = serviceArchive({ documents: peer });
    const two = (docs: AgreementDocumentSpec[]) => [
      ...docs.map((d) => (d.documentId === 'service' ? { ...d, references: { peer: 'service-2' } } : d)),
      { documentId: 'service-2', template: { hash: service.hash }, data: { name: 'Backup' }, references: { peer: 'service' } },
    ];
    expect(() => loadAgreement(spec({ service }, two))).toThrow(/Document references form a cycle: service → service-2 → service/);
    const itself = (docs: AgreementDocumentSpec[]) => docs.map((d) => (d.documentId === 'service' ? { ...d, references: { peer: 'service' } } : d));
    expect(() => loadAgreement(spec({ service }, itself))).toThrow(/cycle: service → service/);
    // The optional reference left empty is not a cycle.
    expect(loadAgreement(spec({ service })).documents.get('service')!.references.get('peer')).toEqual({ name: 'peer', declarations: [peer.peer] });
  });

  it('refuses a document with logic that the primary cannot reach; an unreferenced text document is kept', () => {
    const orphan = (docs: AgreementDocumentSpec[]) => [...docs, { documentId: 'orphan', template: { hash: serviceArchive().hash }, data: { name: 'Nobody' } }];
    expect(() => loadAgreement(spec({}, orphan))).toThrow(AgreementError);
    expect(() => loadAgreement(spec({}, orphan))).toThrow(/Document orphan has logic but is not reachable from the primary document licence/);
    const annex = (docs: AgreementDocumentSpec[]) => [...docs, { documentId: 'annex', template: { hash: scheduleArchive().hash }, data: { title: 'Annex' } }];
    expect(loadAgreement(spec({}, annex)).order).toEqual(['licence', 'service', 'schedule', 'annex']);
  });

  it('refuses a text template as the primary document', () => {
    expect(() => loadAgreement({ ...spec(), primary: 'schedule' })).toThrow(/test-schedule@1.0.0 is a text template \(no logic\): it is drafted, never made the primary document/);
  });

  it('refuses a required reference left empty, and a reference filled by the wrong document or named by no template', () => {
    const without = (docs: AgreementDocumentSpec[]) => docs.map((d) => (d.documentId === 'licence' ? { ...d, references: { sched: 'schedule' } } : d));
    expect(() => loadAgreement(spec({}, without))).toThrow(/Required document reference svc of licence \(test-primary\) is not filled/);
    const swapped = (docs: AgreementDocumentSpec[]) => docs.map((d) => (d.documentId === 'licence' ? { ...d, references: { svc: 'schedule', sched: 'service' } } : d));
    expect(() => loadAgreement(spec({}, swapped))).toThrow(/must implement org.test.svc.api@1.0.0; document schedule is test-schedule@1.0.0, a text template \(no logic\)/);
    const unknown = (docs: AgreementDocumentSpec[]) => docs.map((d) => (d.documentId === 'licence' ? { ...d, references: { ...d.references, extra: 'schedule' } } : d));
    expect(() => loadAgreement(spec({}, unknown))).toThrow(/fills the document reference extra, which none of its templates declares/);
    const missing = (docs: AgreementDocumentSpec[]) => docs.filter((d) => d.documentId !== 'schedule');
    expect(() => loadAgreement(spec({}, missing))).toThrow(/with schedule, which is not among the agreement's documents/);
    // A schedule of another template (new words) does not fill a reference fixed to the template by hash.
    const other = scheduleArchive('Annexed schedule: {{title}}.\n', '1.1.0');
    expect(() => loadAgreement(spec({ schedule: other, primary: primaryArchive(scheduleArchive()) }))).toThrow(/fixed to template .*; document schedule is test-schedule@1.1.0/);
  });

  it('checks a given agreementHash and documentHash, and covers references and parties in the hash', () => {
    const { host } = made();
    expect(() => loadAgreement({ ...spec(), agreementHash: '0'.repeat(64) })).toThrow(/gives the hash 0{64}, but it hashes to/);
    expect(() => loadAgreement(spec({}, (docs) => docs.map((d) => ({ ...d, documentHash: '1'.repeat(64) }))))).toThrow(/Document licence gives the hash 1{64}/);
    // Given as ContentHash values they are checked the same way, and only SHA-256 as hex is supported.
    const typed = contentHash('0'.repeat(64));
    expect(() => loadAgreement({ ...spec(), agreementHash: typed })).toThrow(/gives the hash 0{64}, but it hashes to/);
    const sha512 = { ...typed, algorithm: { type: 'SHA_512' } };
    expect(() => loadAgreement({ ...spec(), agreementHash: sha512 })).toThrow(AgreementError);
    expect(() => loadAgreement({ ...spec(), agreementHash: sha512 })).toThrow(/Only SHA_256 content hashes/);
    const withParties = loadAgreement({ ...spec(), parties: [{ id: 'ada', scheme: 'party', label: 'Ada Lovelace' }] });
    expect(withParties.hash).not.toBe(host.agreement.hash);
    expect(withParties.record.parties).toEqual([{ id: 'ada', scheme: 'party', label: 'Ada Lovelace' }]);
  });
});

describe('self.agreementId', () => {
  it("is the agreement's id, the one its record and its state carry", () => {
    const { host } = made();
    expect(responseOf(host.send(ask('ReadSchedule'), 'system'))).toMatchObject({ agreementId: 'test-docs' });
    expect(host.agreement.record.agreementId).toBe('test-docs');
    expect(host.state.agreement).toBe('test-docs');
  });
});

describe('self.agreementTermsHash (decision 16)', () => {
  it("is the digest of every document's terms version by document id", () => {
    const { host } = made();
    const a = host.agreement;
    expect(a.agreementTermsHash).toBe(digestOf(Object.fromEntries(['licence', 'service', 'schedule'].map((id) => [id, a.instances.get(id)!.termsHash]))));
    expect(a.documents.get('schedule')!.termsHash).toBe(digestOf({ textHash: draftInstance(a, 'schedule').hash, data: a.instances.get('schedule')!.data }));
  });

  it("an acceptance bound to it is voided by a change to another document's data, and kept by a logic-only re-pin", () => {
    const signedOver = made();
    const signed = acceptanceDigest(signedOver.host.agreement.agreementTermsHash);
    expect(responseOf(signedOver.host.send(ask('Accept', { digest: signed }), 'system'))).toMatchObject({ $class: `${PRIMARY}.Accepted` });

    // The schedule's data changes; the licence's own data, template and words do not, so its own termsHash stays.
    const amended = made(spec({ scheduleTitle: 'Licensed works, as amended' }));
    expect(amended.host.agreement.instances.get('licence')!.termsHash).toBe(signedOver.host.agreement.instances.get('licence')!.termsHash);
    expect(amended.host.agreement.agreementTermsHash).not.toBe(signedOver.host.agreement.agreementTermsHash);
    const refused = amended.host.send(ask('Accept', { digest: signed }), 'system');
    expect(isRejection(refused) && refused.body).toMatchObject({ response: { $class: `${PRIMARY}.AcceptNo` }, declinedBy: 'licence' });

    // So does the data of a document with logic.
    expect(made(spec({ serviceName: 'Fulfilment and support' })).host.agreement.agreementTermsHash).not.toBe(signedOver.host.agreement.agreementTermsHash);

    // A re-pin of the service that changes only its logic: a new template hash, the same texts and data.
    const repinned = serviceArchive({ version: '1.0.1', logicFile: '// in memory: test-service 1.0.1\n' });
    const kept = made(spec({ service: repinned }));
    expect(kept.host.agreement.instances.get('service')!.archive.hash).not.toBe(signedOver.host.agreement.instances.get('service')!.archive.hash);
    expect(kept.host.agreement.hash).not.toBe(signedOver.host.agreement.hash);
    expect(kept.host.agreement.agreementTermsHash).toBe(signedOver.host.agreement.agreementTermsHash);
    expect(responseOf(kept.host.send(ask('Accept', { digest: signed }), 'system'))).toMatchObject({ $class: `${PRIMARY}.Accepted` });
  });
});
