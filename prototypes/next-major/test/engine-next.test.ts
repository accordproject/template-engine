/**
 * The engine's next-major mechanisms, on small in-memory templates:
 *
 *   - facts: from the host (inputs.facts, by read name) and provided by an
 *     ancestor (computed when read, from its working state);
 *   - bindings: values from the parent, resolved and type-checked when the
 *     agreement is made;
 *   - expect: a request is stale only when it names an instance that moved;
 *   - declinedBy, and the rule for what an instance may decline with;
 *   - interface metadata read from decorators: members, @Returns,
 *     @Declines, @Emits, OperatorRequest;
 *   - text templates (no logic);
 *   - the test host's records, and running again when one moves before the commit.
 *
 * Fixture logic names its types by $class: these are not product templates.
 */
import { describe, expect, it } from 'vitest';
import {
  AgreementError, archiveFrom, defineLogic, digestOf, trigger, implementsOperatorInterfaceOf, isCommitted, isFault, isRejection,
  draftInstance, hostFactKey, loadAgreement, SEMANTICS, systemPrincipal, TestHost, TestRecords, type AgreementSpec, type Archive, type ArchiveFile, type Manifest, type Result,
} from '@accordproject/template-engine';
import type { Typed } from '../src/engine/factories.js';

const RT = 'org.accordproject.runtime@1.0.0';
const POS = 'org.test.position.api@1.0.0';
const API = 'org.test.child.api@1.0.0';
const PARENT = 'org.test.parent@1.0.0';
const CHILD = 'org.test.child@1.0.0';
const NOTE = 'org.test.note@1.0.0';
const STOCK = 'org.test.stock.api@1.0.0';
const DAY = 'org.test.day.api@1.0.0';
const type = (fqn: string) => ({ $class: fqn }) as never;
const START = '2027-01-04T09:00:00.000Z';

// ── Models ──────────────────────────────────────────────────────────────

const positionApi = `namespace ${POS}
import org.accordproject.runtime@1.0.0.{Fact}
/** The parent's position, provided to its clauses. */
concept Position extends Fact {
  o Integer count
}
`;

const stockApi = `namespace ${STOCK}
import org.accordproject.runtime@1.0.0.{Fact, FactKey}
/** What a warehouse holds of one item. */
concept StockLevel extends Fact {
  @FactKey
  o String itemId
  o Integer quantity
}
`;

const dayApi = `namespace ${DAY}
import org.accordproject.runtime@1.0.0.{Fact}
concept WorkingDay extends Fact {
  o String date
}
`;

const childApi = `namespace ${API}
import org.accordproject.runtime@1.0.0.{Request, Response, Declined, Notification, OperatorRequest, Returns, Declines, Emits}

@Returns(Seen)
@Declines(ChildNo)
@Emits(ChildNoted)
transaction Look extends Request {
  o String mode optional
}

@Returns(Seen)
transaction Quiet extends Request {
  o String mode optional
}

@Returns(Seen)
transaction Ticked extends OperatorRequest {}

transaction Seen extends Response {
  o Integer count optional
  o String day optional
}

abstract transaction ChildDeclined extends Declined {
  o String reason
}
transaction ChildNo extends ChildDeclined {}
/** A response no member's @Returns names. */
transaction Unlisted extends Response {}
/** In the namespace but named by no member's @Declines. */
transaction OtherNo extends Declined {
  o String reason
}

event ChildNoted extends Notification {}
`;

const parentModel = `namespace ${PARENT}
import org.accordproject.templatedata@1.0.0.{TemplateData, StateData}
import org.accordproject.runtime@1.0.0.{Request, Response, Declined, Effect, Returns}

concept ParentData extends TemplateData {
  o String holder
  o Integer limit
  o String itemId
}
concept ParentState extends StateData {
  o Integer count
}

transaction Bump extends Request {
  o String mode optional
  o Integer setCount optional
}
@Returns(Bumped)
transaction Strict extends Request {}
transaction ReadStock extends Request {}
transaction Restock extends Request {
  o Integer quantity
}

transaction Bumped extends Response {
  o Integer count
  o Integer childSaw optional
  o Integer quantity optional
  o String termsHash optional
}
transaction ParentNo extends Declined {
  o String reason
}
event OrderStock extends Effect {
  o Integer quantity
}
`;

const childModel = `namespace ${CHILD}
import org.accordproject.templatedata@1.0.0.{TemplateData, StateData}
concept ChildData extends TemplateData {
  o String holder
  o String label
}
concept ChildState extends StateData {
  o Integer looks
}
`;

const noteModel = `namespace ${NOTE}
import org.accordproject.templatedata@1.0.0.{TemplateData}
concept NoteData extends TemplateData {
  o String holder
}
`;

// ── Logic ───────────────────────────────────────────────────────────────

/** What the parent's provider saw, for the read-only check. */
const providerSaw: { setState?: string; emit?: string; count?: number }[] = [];

const parentLogic = defineLogic<any>()
  .init((self) => self.setState({ $class: `${PARENT}.ParentState`, count: 0 }))
  .provide(type(`${POS}.Position`), (self: any) => {
    providerSaw.push({ setState: typeof self.setState, emit: typeof self.emit, count: self.state.count });
    if (self.state.count === 99) throw new Error('position unavailable');
    if (self.state.count === 98) return { $class: `${PARENT}.ParentState`, count: 98 } as never; // not a Position
    return { $class: `${POS}.Position`, count: self.state.count } as never;
  })
  .on(type(`${PARENT}.Bump`), (request: { mode?: string; setCount?: number }, self) => {
    const count = request.setCount ?? self.state.count + 1;
    self.setState({ $class: `${PARENT}.ParentState`, count });
    const mode = request.mode ?? 'look';
    const seen = self.clauses.child.trigger({ $class: `${API}.Look`, mode: mode === 'look' ? 'look' : 'decline' });
    if (seen.$class !== `${API}.Seen`) {
      if (mode === 'pass') return seen;
      if (mode === 'copy') return { ...seen };
      if (mode === 'other') return { $class: `${API}.OtherNo`, reason: 'foreign' };
      if (mode === 'own') return { $class: `${PARENT}.ParentNo`, reason: 'own' };
    }
    return { $class: `${PARENT}.Bumped`, count, childSaw: seen.count };
  })
  .on(type(`${PARENT}.Strict`), () => ({ $class: `${PARENT}.ParentNo`, reason: 'Strict has no @Declines' }))
  .on(type(`${PARENT}.ReadStock`), (_r, self) => ({
    $class: `${PARENT}.Bumped`, count: self.state.count, quantity: self.facts.stock.quantity, termsHash: self.termsHash,
  }))
  .on(type(`${PARENT}.Restock`), (request: { quantity: number }, self) => {
    self.emit({ $class: `${PARENT}.OrderStock`, quantity: request.quantity } as never);
    return { $class: `${PARENT}.Bumped`, count: self.state.count };
  })
  .onOutcome(type(`${PARENT}.OrderStock`), () => undefined);

const childLogic = defineLogic<any>()
  .init((self) => self.setState({ $class: `${CHILD}.ChildState`, looks: 0 }))
  .on(type(`${API}.Look`), (request: { mode?: string }, self) => {
    self.setState({ $class: `${CHILD}.ChildState`, looks: self.state.looks + 1 });
    self.notify({ $class: `${API}.ChildNoted` } as never);
    if (request.mode === 'decline') return { $class: `${API}.ChildNo`, reason: 'asked to decline' };
    if (request.mode === 'other') return { $class: `${API}.OtherNo`, reason: 'not listed' };
    if (request.mode === 'wrong') return { $class: `${API}.Unlisted` };
    return { $class: `${API}.Seen`, count: self.facts.position.count, day: self.facts.workingDay?.date };
  })
  .on(type(`${API}.Quiet`), (request: { mode?: string }, self) => {
    if (request.mode === 'notify') self.notify({ $class: `${API}.ChildNoted` } as never);
    if (request.mode === 'decline') return { $class: `${API}.ChildNo`, reason: 'Quiet never declines' };
    return { $class: `${API}.Seen` };
  })
  .on(type(`${API}.Ticked`), () => ({ $class: `${API}.Seen` }));

// ── Archives ────────────────────────────────────────────────────────────

const manifest = (m: Partial<Manifest>): Manifest => ({ semantics: SEMANTICS, implements: [], slots: {}, reads: {}, documents: {}, ...m });
const files = (entries: Record<string, string>): ArchiveFile[] => Object.entries(entries).map(([path, text]) => ({ path, text }));

const note = archiveFrom({
  name: 'test-note', version: '1.0.0', manifest: manifest({}),
  files: files({ 'model/model.cto': noteModel, 'text/grammar.md': 'Note for {{holder}}.\n' }),
});

function childArchive(m: Partial<Manifest> = {}): Archive {
  return archiveFrom({
    name: 'test-child', version: '1.0.0',
    manifest: manifest({
      implements: ['org.test.child.api@1.0.0'],
      reads: {
        position: { interface: 'org.test.position.api@1.0.0', fact: 'Position' },
        workingDay: { interface: 'org.test.day.api@1.0.0', fact: 'WorkingDay', optional: true },
      },
      ...m,
    }),
    files: files({
      'model/model.cto': childModel, 'model/api.cto': childApi, 'model/position.cto': positionApi, 'model/day.cto': dayApi,
      'text/grammar.md': 'Child {{label}} for {{holder}}.\n', 'logic/logic.ts': '// in memory: test-child\n',
    }),
    logic: childLogic,
  });
}

function parentArchive(opts: { bind?: Record<string, string>; noteBind?: Record<string, string>; logic?: typeof parentLogic; slots?: Manifest['slots'] } = {}): Archive {
  return archiveFrom({
    name: 'test-parent', version: '1.0.0',
    manifest: manifest({
      implements: ['org.test.position.api@1.0.0'],
      slots: opts.slots ?? {
        child: { interface: 'org.test.child.api@1.0.0', bind: opts.bind ?? { holder: 'holder' } },
        note: { template: { hash: note.hash, name: note.name, version: note.version }, optional: true, bind: opts.noteBind ?? { holder: 'holder' } },
      },
      reads: { stock: { interface: 'org.test.stock.api@1.0.0', fact: 'StockLevel', key: 'itemId' } },
    }),
    files: files({
      'model/model.cto': parentModel, 'model/position.cto': positionApi, 'model/stock.cto': stockApi,
      'text/grammar.md': 'Parent for {{holder}}.\n\n{{#clause child}}{{/clause}}\n\n{{#clause note}}{{/clause}}\n', 'logic/logic.ts': '// in memory: test-parent\n',
    }),
    logic: opts.logic ?? parentLogic,
  });
}

const parentData = { holder: 'Ada Lovelace', limit: 3, itemId: 'widget' };

function spec(p = parentArchive(), c = childArchive(), childData: Record<string, unknown> = { label: 'one' }, withNote = true): AgreementSpec {
  return {
    agreementId: 'test-1',
    primary: 'doc',
    documents: [{
      documentId: 'doc', template: { hash: p.hash }, data: parentData,
      clauses: {
        child: { template: { hash: c.hash }, data: childData },
        ...(withNote ? { note: { data: {} } } : {}),
      },
    }],
    archives: [p, c, note],
  };
}

function made(s = spec()) {
  const records = new TestRecords();
  records.set(stock('widget', 0), 'widget');
  records.set({ $class: `${DAY}.WorkingDay`, date: '2027-01-04' } as never);
  return TestHost.make(s, {
    start: START, records,
    onApplied: (effect, host) => {
      const ordered = (effect as unknown as { quantity: number }).quantity;
      host.records.set(stock('widget', quantityOf(host) + ordered), 'widget');
    },
  });
}

const responseOf = (r: Result) => (r as unknown as { body: { response: Typed & Record<string, unknown> } }).body.response;
const bump = (fields: Record<string, unknown> = {}) => ({ $class: `${PARENT}.Bump`, ...fields }) as Typed;
const stock = (itemId: string, quantity: number) => ({ $class: `${STOCK}.StockLevel`, itemId, quantity });
const quantityOf = (host: TestHost) => host.records.get<ReturnType<typeof stock>>(`${STOCK}.StockLevel`, 'widget')!.quantity;

// ── Facts ───────────────────────────────────────────────────────────────

describe('facts', () => {
  it('resolves each read: the nearest ancestor that implements the fact interface provides it, else the host', () => {
    const { host } = made();
    const child = host.agreement.instances.get('doc/child')!;
    expect(child.reads.get('position')).toMatchObject({ factType: `${POS}.Position`, provider: 'doc' });
    expect(child.reads.get('workingDay')).toMatchObject({ factType: `${DAY}.WorkingDay`, optional: true });
    expect(child.reads.get('workingDay')!.provider).toBeUndefined();
    expect(host.agreement.hostReads.map((r) => [r.name, r.factType, r.key ?? null])).toEqual([
      ['stock', `${STOCK}.StockLevel`, 'widget'],
      ['workingDay', `${DAY}.WorkingDay`, null],
    ]);
  });

  it('a host fact: read once per request, keyed by instance and read name, with asOf the record\'s version; logic never sees it (decisions 9, 10)', () => {
    const { host } = made();
    const readStock = { $class: `${PARENT}.ReadStock` } as Typed;
    expect(responseOf(host.send(readStock, 'system'))).toMatchObject({ quantity: 0 });
    host.records.set(stock('widget', 12), 'widget');
    expect(responseOf(host.send(readStock, 'system'))).toMatchObject({ quantity: 12 });
    let fact = host.session('s').steps.at(-1)!.inputs.facts?.find((f) => f.name === 'stock');
    expect(fact).toMatchObject({ instance: 'doc', name: 'stock', asOf: '2', value: { itemId: 'widget' } });
    expect(Object.keys(fact!.value)).not.toContain('version');
    // The version is per record: a change to another item does not move this one's.
    host.records.set(stock('gadget', 1), 'gadget');
    host.send(readStock, 'system');
    fact = host.session('s').steps.at(-1)!.inputs.facts?.find((f) => f.name === 'stock');
    expect([fact!.asOf, host.records.versionOf(`${STOCK}.StockLevel`, 'gadget')]).toEqual(['2', 1]);
    expect(hostFactKey('doc', 'stock')).not.toBe(hostFactKey('doc/child', 'stock'));
  });

  it('a record that moves before the commit discards the result and runs the request again on fresh facts (decision 10)', () => {
    const { host } = made();
    const readStock = { $class: `${PARENT}.ReadStock` } as Typed;
    host.beforeCommit = ({ attempt }) => {
      if (attempt === 1) host.records.set(stock('widget', 5), 'widget');
    };
    expect(responseOf(host.send(readStock, 'system', { requestId: 'r1' }))).toMatchObject({ quantity: 5 });
    expect(host.attempts.get('r1')).toBe(2);
    // Another item's record is not in the snapshot, so moving it changes nothing.
    host.beforeCommit = () => void host.records.set(stock('gadget', 1), 'gadget');
    host.send(readStock, 'system', { requestId: 'r2' });
    expect(host.attempts.get('r2')).toBe(1);
    host.beforeCommit = ({ attempt }) => void host.records.set(stock('widget', 5 + attempt), 'widget');
    expect(() => host.send(readStock, 'system', { requestId: 'r3' })).toThrow(/kept moving before commit.*gave up after 3 attempts/);
  });

  it('a read of a fact type with a @FactKey must give a key, and a read of one without may not (decision 9)', () => {
    const reads = (r: Manifest['reads']) => {
      const p = parentArchive();
      return archiveFrom({ name: p.name, version: p.version, manifest: { ...p.manifest, reads: r }, files: p.files, logic: parentLogic });
    };
    expect(() => loadAgreement(spec(reads({ stock: { interface: 'org.test.stock.api@1.0.0', fact: 'StockLevel' } })))).toThrow(/names its record by itemId \(@FactKey\), so the read must give a key/);
    expect(() => loadAgreement(spec(reads({
      stock: { interface: 'org.test.stock.api@1.0.0', fact: 'StockLevel', key: 'itemId' },
      workingDay: { interface: 'org.test.day.api@1.0.0', fact: 'WorkingDay', key: 'itemId' },
    })))).toThrow(/names no key field \(@FactKey\)/);
  });

  it('a supplied fact whose @FactKey field does not match the read\'s key, or that no instance reads, is refused (decision 9)', () => {
    const { host } = made();
    const send = (facts: unknown[]) => trigger(host.agreement, host.state, { $class: `${PARENT}.ReadStock` } as Typed, { principal: systemPrincipal(), now: host.now(), requestId: 'k', facts } as never);
    const right = send([{ $class: `${RT}.HostFact`, instance: 'doc', name: 'stock', value: stock('widget', 0) }]);
    expect(isCommitted(right)).toBe(true);
    const wrongKey = send([{ $class: `${RT}.HostFact`, instance: 'doc', name: 'stock', value: stock('gadget', 0) }]);
    expect(isFault(wrongKey) && wrongKey.message).toMatch(/itemId .*gadget.*widget|widget.*gadget/);
    const nobody = send([{ $class: `${RT}.HostFact`, instance: 'doc/child', name: 'stock', value: stock('widget', 0) }]);
    expect(isFault(nobody)).toBe(true);
  });

  it('an effect changes the host\'s records only when delivered SUCCEEDED; decide can refuse it', () => {
    const { host } = made();
    const restock = { $class: `${PARENT}.Restock`, quantity: 5 } as unknown as Typed;
    host.send(restock, 'system');
    host.deliverEffects(() => ({ status: 'REJECTED', detail: 'no' }));
    expect(quantityOf(host)).toBe(0);
    host.send(restock, 'system');
    host.deliverEffects();
    expect(quantityOf(host)).toBe(5);
    expect(host.records.versionOf(`${STOCK}.StockLevel`, 'widget')).toBe(2); // the rejected one did not move it
  });

  it('a supplier wins over the host\'s records, and an optional fact the host leaves out is undefined', () => {
    const { host } = made();
    expect(responseOf(host.send(bump(), 'system')).childSaw).toBe(1);
    host.supply('workingDay', () => ({ $class: `${DAY}.WorkingDay`, date: '2027-01-08' }));
    host.send(bump(), 'system');
    const supplied = host.session('s').steps.at(-1)!.inputs.facts?.find((f) => f.name === 'workingDay');
    expect(supplied?.value).toMatchObject({ date: '2027-01-08' });
    expect(supplied?.asOf).toBeUndefined();
    host.supply('workingDay', () => undefined);
    expect(isCommitted(host.send(bump(), 'system'))).toBe(true);
  });

  it('a provided fact is the provider\'s working state inside the savepoint: what the parent set before it triggered the clause', () => {
    const { host } = made();
    providerSaw.length = 0;
    const r = host.send(bump({ setCount: 7 }), 'system');
    expect(responseOf(r)).toMatchObject({ count: 7, childSaw: 7 });
    // The provider's self is read-only: no setState, no emit.
    expect(providerSaw.at(-1)).toEqual({ setState: 'undefined', emit: 'undefined', count: 7 });
    // Nothing recorded: a provided fact is computed again on replay, never put in the inputs.
    expect(host.session('s').steps.at(-1)!.inputs.facts?.map((f) => f.name)).toEqual(['stock', 'workingDay']);
  });

  it('a missing required host fact is a Fault only when logic reads it, and so is a provider that throws or returns the wrong type (decision 9)', () => {
    const { host } = made();
    // Bump never reads stock: without the fact it still commits.
    const quiet = trigger(host.agreement, host.state, bump(), { principal: systemPrincipal(), now: host.now(), requestId: 'no-facts' });
    expect(isFault(quiet) ? quiet.message : 'committed').toBe('committed');
    const r = trigger(host.agreement, host.state, { $class: `${PARENT}.ReadStock` } as Typed, { principal: systemPrincipal(), now: host.now(), requestId: 'no-facts-2' });
    expect(isFault(r) && r.message).toMatch(/lack the fact stock/);
    expect(isFault(host.send(bump({ setCount: 99 }), 'system')) && (host.results.at(-1) as { message: string }).message).toMatch(/provider of .*Position .*threw: position unavailable/);
    expect(isFault(host.send(bump({ setCount: 98 }), 'system'))).toBe(true);
    host.supply('org.test.stock.api.StockLevel', () => undefined);
    expect(isCommitted(host.send(bump(), 'system'))).toBe(true); // the host left it out, and Bump never reads it
    expect(isFault(host.send({ $class: `${PARENT}.ReadStock` } as Typed, 'system'))).toBe(true);
  });

  it('a template that implements a fact interface must provide every fact type in it', () => {
    const noProvider = defineLogic<any>()
      .init((self) => self.setState({ $class: `${PARENT}.ParentState`, count: 0 }))
      .on(type(`${PARENT}.Bump`), () => ({ $class: `${PARENT}.Bumped`, count: 0 }))
      .onOutcome(type(`${PARENT}.OrderStock`), () => undefined);
    expect(() => loadAgreement(spec(parentArchive({ logic: noProvider })))).toThrow(/\.provide\(Position\)/);
  });
});

// ── Bindings ────────────────────────────────────────────────────────────

describe('bindings', () => {
  it('writes the parent\'s value into the clause\'s data before validation, and drafts it', () => {
    const { host, result } = made();
    expect(host.agreement.instances.get('doc/child')!.data).toMatchObject({ holder: 'Ada Lovelace', label: 'one' });
    expect(host.agreement.instances.get('doc/note')!.data).toMatchObject({ holder: 'Ada Lovelace' });
    expect(result.body.artifacts[0]!.text).toContain('Child one for Ada Lovelace.');
  });

  it('refuses agreement data that sets a bound field', () => {
    expect(() => loadAgreement(spec(undefined, undefined, { label: 'one', holder: 'Mallory' }))).toThrow(/may not set holder/);
  });

  it('type-checks the source against the field: an Integer cannot fill a String, and a missing path is refused', () => {
    expect(() => loadAgreement(spec(parentArchive({ bind: { holder: 'limit' } })))).toThrow(AgreementError);
    expect(() => loadAgreement(spec(parentArchive({ bind: { holder: 'limit' } })))).toThrow(/Integer is not assignable to String/);
    expect(() => loadAgreement(spec(parentArchive({ bind: { holder: 'nowhere' } })))).toThrow(/has no nowhere/);
    expect(() => loadAgreement(spec(parentArchive({ bind: { nothing: 'holder' } })))).toThrow(/has no field nothing/);
  });
});

// ── Revisions: expect ──────────────────────────────────────────────────

describe('expect', () => {
  it('a request without expect is never stale; one that names an instance that moved is a StaleRevision', () => {
    const { host } = made();
    const read = host.revisionOf('doc/child');
    expect(isCommitted(host.send(bump(), 'system'))).toBe(true); // moves doc and doc/child
    expect(isCommitted(host.send(bump(), 'system'))).toBe(true);
    const stale = host.send(bump(), 'system', { expect: { instance: 'doc/child', revision: read } });
    expect(isRejection(stale) && stale.body).toMatchObject({ response: { $class: `${RT}.StaleRevision`, instance: 'doc/child', expected: read, current: read + 2 }, declinedBy: 'doc/child' });
    expect(isCommitted(host.send(bump(), 'system', { expect: { instance: 'doc/child', revision: host.revisionOf('doc/child') } }))).toBe(true);
    // The root by default.
    expect(isRejection(host.send(bump(), 'system', { expect: { revision: 0 } }))).toBe(true);
  });

  it('naming a text template, or no instance, is not accepted', () => {
    const { host } = made();
    const r = host.send(bump(), 'system', { expect: { instance: 'doc/note', revision: 0 } });
    expect(isRejection(r) && r.body.response.$class).toBe(`${RT}.RequestNotAccepted`);
  });
});

// ── Declines ────────────────────────────────────────────────────────────

describe('declinedBy and passing a decline up', () => {
  it('the root passes up, unchanged, the decline a clause returned to it: declinedBy names the clause', () => {
    const { host } = made();
    const r = host.send(bump({ mode: 'pass' }), 'system');
    expect(isRejection(r) && r.body).toMatchObject({ response: { $class: `${API}.ChildNo` }, declinedBy: 'doc/child' });
  });

  it('a decline the root makes names the root', () => {
    const { host } = made();
    const r = host.send(bump({ mode: 'own' }), 'system');
    expect(isRejection(r) && r.body).toMatchObject({ response: { $class: `${PARENT}.ParentNo` }, declinedBy: 'doc' });
  });

  it('a copy of the clause\'s decline, or a foreign decline the root did not receive, is a Fault', () => {
    const { host } = made();
    expect(isFault(host.send(bump({ mode: 'copy' }), 'system'))).toBe(true);
    const r = host.send(bump({ mode: 'other' }), 'system');
    expect(isFault(r) && r.message).toMatch(/OtherNo, from neither its own namespace nor an interface it implements/);
  });

  it('a root request with decorators is held to them: no @Declines, never declines', () => {
    const { host } = made();
    const r = host.send({ $class: `${PARENT}.Strict` } as Typed, 'system');
    expect(isFault(r) && r.message).toMatch(/no @Declines/);
  });
});

// ── Interface metadata from decorators ─────────────────────────────────

describe('interface metadata from decorators', () => {
  it('members, @Returns, @Declines, @Emits and operator-ness are read from the metamodel', () => {
    const { host } = made();
    const spec = host.agreement.models.interfaceSpec(API);
    expect(Object.keys(spec.members)).toEqual(['Look', 'Quiet', 'Ticked']);
    expect(spec.members.Look).toEqual({ returns: `${API}.Seen`, declines: `${API}.ChildNo`, emits: `${API}.ChildNoted`, operator: false });
    expect(spec.members.Quiet).toEqual({ returns: `${API}.Seen`, operator: false });
    expect(spec.members.Ticked!.operator).toBe(true);
    const child = host.agreement.instances.get('doc/child')!.archive;
    expect(implementsOperatorInterfaceOf(host.agreement.models, child, `${API}.Ticked`)).toBe(true);
    expect(implementsOperatorInterfaceOf(host.agreement.models, child, `${API}.Look`)).toBe(false);
  });

  it('an operator request goes to each instance that implements its interface', () => {
    const { host } = made();
    const [r] = host.operator({ $class: `${API}.Ticked` } as Typed);
    expect(isCommitted(r!) && r.body.response.$class).toBe(`${API}.Seen`);
  });

  it('a clause is held to its member: a decline it does not declare, a response it does not return, and a notification it does not emit are Faults', () => {
    const parentAsks = (request: Typed) => defineLogic<any>()
      .init((self) => self.setState({ $class: `${PARENT}.ParentState`, count: 0 }))
      .provide(type(`${POS}.Position`), () => ({ $class: `${POS}.Position`, count: 0 }) as never)
      .on(type(`${PARENT}.Bump`), (_r, self) => {
        const r = self.clauses.child.trigger(request);
        return r.$class.endsWith('Seen') ? { $class: `${PARENT}.Bumped`, count: 0 } : r;
      })
      .onOutcome(type(`${PARENT}.OrderStock`), () => undefined);
    const run = (request: Typed) => made(spec(parentArchive({ logic: parentAsks(request) }))).host.send(bump(), 'system');
    expect(isRejection(run({ $class: `${API}.Look`, mode: 'decline' } as Typed))).toBe(true);
    expect((run({ $class: `${API}.Look`, mode: 'other' } as Typed) as unknown as { message: string }).message).toMatch(/OtherNo, which its member does not declare/);
    expect((run({ $class: `${API}.Look`, mode: 'wrong' } as Typed) as unknown as { message: string }).message).toMatch(/answered .*Look with .*Unlisted, which is not its @Returns/);
    expect((run({ $class: `${API}.Quiet`, mode: 'notify' } as Typed) as unknown as { message: string }).message).toMatch(/emitted .*ChildNoted while handling .*Quiet, whose @Emits is absent/);
    expect((run({ $class: `${API}.Quiet`, mode: 'decline' } as Typed) as unknown as { message: string }).message).toMatch(/no @Declines, so it never declines/);
    expect(isCommitted(run({ $class: `${API}.Quiet` } as Typed))).toBe(true);
  });

  it('each decorator takes one type; an abstract supertype stands for several, and no other', () => {
    const withApi = (change: (cto: string) => string) => {
      const c = childArchive();
      return archiveFrom({ ...c, files: c.files.map((f) => (f.path === 'model/api.cto' ? { ...f, text: change(f.text) } : f)), logic: childLogic });
    };
    const asks = (mode: string) => defineLogic<any>()
      .init((self) => self.setState({ $class: `${PARENT}.ParentState`, count: 0 }))
      .provide(type(`${POS}.Position`), () => ({ $class: `${POS}.Position`, count: 0 }) as never)
      .on(type(`${PARENT}.Bump`), (_r, self) => self.clauses.child.trigger({ $class: `${API}.Look`, mode } as Typed))
      .onOutcome(type(`${PARENT}.OrderStock`), () => undefined);
    const abstractDeclines = withApi((t) => t.replace('@Declines(ChildNo)', '@Declines(ChildDeclined)'));
    const run = (mode: string) => made(spec(parentArchive({ logic: asks(mode) }), abstractDeclines)).host.send(bump(), 'system');
    expect(isRejection(run('decline'))).toBe(true);
    expect((run('other') as unknown as { message: string }).message).toMatch(/OtherNo, which its member does not declare \(its @Declines is .*ChildDeclined\)/);
    // Two types are refused, and so is a list.
    expect(() => loadAgreement(spec(undefined, withApi((t) => t.replace('@Declines(ChildNo)', '@Declines(ChildNo, OtherNo)'))))).toThrow();
    expect(() => loadAgreement(spec(undefined, withApi((t) => t.replace('@Returns(Seen)', '@Returns(Seen[])'))))).toThrow(/takes exactly one type name/);
  });

  it('interfaces match at the exact version: a range is refused, another version does not fill a slot, and a template may implement two', () => {
    const slots = (iface: string) => ({ ...parentArchive().manifest, slots: { ...parentArchive().manifest.slots, child: { ...parentArchive().manifest.slots.child!, interface: iface } } });
    const parent = (iface: string) => archiveFrom({ ...parentArchive(), manifest: slots(iface), logic: parentArchive().logic! });
    for (const range of ['^1.0.0', '~1.0.0', '>=1.0.0', '1']) expect(() => parent(`org.test.child.api@${range}`), range).toThrow(/slot child must name an interface at an exact version/);
    expect(() => loadAgreement(spec(parent('org.test.child.api@1.1.0')))).toThrow(/asks for org.test.child.api@1.1.0; .* implements org.test.child.api@1.0.0/);

    const child = (list: unknown) => archiveFrom({ ...childArchive(), manifest: { ...childArchive().manifest, implements: list as string[] }, logic: childLogic });
    expect(() => child({ 'org.test.child.api': '1.0.0' })).toThrow(/"implements" must be a list/);
    expect(() => child([API, API])).toThrow(/lists an interface twice/);
    // 1.1.0 beside 1.0.0: the clause fills a slot that asks for either.
    const next = childApi.replace(`namespace ${API}`, 'namespace org.test.child.api@1.1.0').replace(/@(Returns|Declines|Emits)\(\w+\)\ntransaction (Quiet|Ticked)[^}]*}\n/g, '').replace('transaction Look', 'abstract transaction Look');
    const both = archiveFrom({
      ...childArchive(), manifest: { ...childArchive().manifest, implements: ['org.test.child.api@1.1.0', API] }, logic: childLogic,
      files: [...childArchive().files, { path: 'model/api-1.1.cto', text: next }],
    });
    expect(() => loadAgreement(spec(undefined, both))).not.toThrow();
    expect(() => loadAgreement(spec(parent('org.test.child.api@1.1.0'), both))).not.toThrow();
  });

  it('a handler answers exactly its own request type, never a subtype or another version', () => {
    const logic = (handled: string) => defineLogic<any>()
      .init((self) => self.setState({ $class: `${CHILD}.ChildState`, count: 0 } as Typed))
      .on(type(`${API}.Look`), () => ({ $class: `${API}.Seen` }) as Typed)
      .on(type(handled), () => ({ $class: `${API}.Seen` }) as Typed)
      .on(type(`${API}.Ticked`), () => ({ $class: `${API}.Seen` }) as Typed);
    for (const other of [`${RT}.Request`, 'org.test.child.api@1.1.0.Quiet']) {
      expect(() => loadAgreement(spec(undefined, archiveFrom({ ...childArchive(), logic: logic(other) }))), other).toThrow(/\.on\(Quiet\)/);
    }
  });

  it('a member without @Returns is refused when a template that implements it is loaded', () => {
    const bare = childApi.replace('@Returns(Seen)\ntransaction Quiet', 'transaction Quiet');
    const c = archiveFrom({ ...childArchive(), files: childArchive().files.map((f) => (f.path === 'model/api.cto' ? { ...f, text: bare } : f)), logic: childLogic });
    expect(() => loadAgreement(spec(undefined, c))).toThrow(/Quiet is a member of interface .* but carries no @Returns/);
  });
});

// ── Text templates ──────────────────────────────────────────────────────

describe('text templates (no logic)', () => {
  it('is drafted in place, has no state entry, and is skipped by instantiate', () => {
    const { host, result } = made();
    expect(host.agreement.instances.get('doc/note')!.text).toBe(true);
    expect(host.state.states['doc/note']).toBeUndefined();
    expect(Object.keys(host.state.states)).toEqual(['doc', 'doc/child']);
    expect(result.body.artifacts[0]!.text).toContain('Note for Ada Lovelace.');
    expect(isCommitted(host.send(bump(), 'system'))).toBe(true);
  });

  it('is never the target of a request', () => {
    const { host } = made();
    const r = host.send({ $class: `${API}.Ticked` } as Typed, 'system', { instance: 'doc/note' });
    expect(isRejection(r) && r.body).toMatchObject({ response: { $class: `${RT}.RequestNotAccepted` }, declinedBy: 'doc/note' });
  });

  it('is refused in an interface slot and as the document root', () => {
    const textChild = archiveFrom({ name: 'text-child', version: '1.0.0', manifest: manifest({ implements: [] }), files: files({ 'model/model.cto': childModel.replace(/concept ChildState[\s\S]*$/, ''), 'text/grammar.md': 'x\n' }) });
    expect(() => loadAgreement({ ...spec(), documents: [{ ...spec().documents[0]!, clauses: { child: { template: { hash: textChild.hash }, data: { label: 'x' } } } }], archives: [parentArchive(), textChild, note] })).toThrow(/text template \(no logic\), which cannot fill an interface slot/);
    expect(() => loadAgreement({ agreementId: 'n', primary: 'doc', documents: [{ documentId: 'doc', template: { hash: note.hash }, data: { holder: 'x' } }], archives: [note] })).toThrow(/never made the primary document/);
  });
});

// ── The terms version ───────────────────────────────────────────────────

describe('termsHash', () => {
  it('is the hash of the instance\'s drafted text and data, and does not move with commits (decision 11)', () => {
    const { host } = made();
    const doc = host.agreement.instances.get('doc')!;
    expect(doc.termsHash).toBe(digestOf({ textHash: draftInstance(host.agreement, 'doc').hash, data: doc.data }));
    const first = responseOf(host.send({ $class: `${PARENT}.ReadStock` } as Typed, 'system')).termsHash;
    host.send(bump(), 'system');
    expect(responseOf(host.send({ $class: `${PARENT}.ReadStock` } as Typed, 'system')).termsHash).toBe(first);
    expect(first).toBe(doc.termsHash);
  });

  it('does not depend on the template hash: a re-pin that changes only the logic keeps it, so an approval of it stays valid', () => {
    const before = made().host.agreement.instances.get('doc')!;
    // A patch release whose logic file changed (a new archive hash); its text and the instance's data are the same.
    const repinnedLogic = parentLogic;
    const p = parentArchive({ logic: repinnedLogic });
    const repinned = archiveFrom({ name: p.name, version: '1.0.1', manifest: p.manifest, files: p.files.map((f) => (f.path === 'logic/logic.ts' ? { ...f, text: '// in memory: test-parent 1.0.1\n' } : f)), logic: repinnedLogic });
    const after = made(spec(repinned)).host.agreement.instances.get('doc')!;
    expect(after.archive.hash).not.toBe(before.archive.hash);
    expect(after.termsHash).toBe(before.termsHash);
    // Changing the data, or the words, does change it.
    expect(made({ ...spec(), documents: [{ ...spec().documents[0]!, data: { ...parentData, holder: 'Grace Hopper' } }] }).host.agreement.instances.get('doc')!.termsHash).not.toBe(before.termsHash);
    const reworded = archiveFrom({ name: p.name, version: '1.0.2', manifest: p.manifest, files: p.files.map((f) => (f.path === 'text/grammar.md' ? { ...f, text: f.text.replace('Parent for', 'Terms for') } : f)), logic: parentLogic });
    expect(made(spec(reworded)).host.agreement.instances.get('doc')!.termsHash).not.toBe(before.termsHash);
  });

  it("covers the clauses drafted in place: a clause's new data or new words void an approval of the parent (decision 13)", () => {
    // The parent states what an approver signs so: the request, bound to the terms version
    // (self.termsHash). Bump's `mode` carries the digest the approver signed; anything else is refused.
    const digestFor = (termsHash: string) => digestOf({ request: 'pay-1', approvalId: 'pay-1/approval', termsHash });
    const approving = defineLogic<any>()
      .init((self) => self.setState({ $class: `${PARENT}.ParentState`, count: 0 }))
      .provide(type(`${POS}.Position`), () => ({ $class: `${POS}.Position`, count: 0 }) as never)
      .on(type(`${PARENT}.Bump`), (request: { mode?: string }, self) => (request.mode === digestFor(self.termsHash)
        ? { $class: `${PARENT}.Bumped`, count: 1 }
        : { $class: `${PARENT}.ParentNo`, reason: 'The approval is not over these terms as they stand' }))
      .onOutcome(type(`${PARENT}.OrderStock`), () => undefined);
    const p = parentArchive({ logic: approving });
    // The engine has no amendment of a live agreement yet, so compare two agreements that differ only in the clause.
    const asSigned = made(spec(p, childArchive(), { label: 'one' }));
    const doc = asSigned.host.agreement.instances.get('doc')!;
    const signed = digestFor(doc.termsHash);
    expect(isCommitted(asSigned.host.send(bump({ mode: signed }), 'system'))).toBe(true);

    // The clause's data changes; the parent's own data, template and words do not.
    const newData = made(spec(p, childArchive(), { label: 'two' }));
    const doc2 = newData.host.agreement.instances.get('doc')!;
    expect(doc2.data).toEqual(doc.data);
    expect(doc2.archive.hash).toBe(doc.archive.hash);
    expect(draftInstance(newData.host.agreement, 'doc').text).toContain('Child two for Ada Lovelace.');
    expect(doc2.termsHash).not.toBe(doc.termsHash);
    expect(digestFor(doc2.termsHash)).not.toBe(signed);
    const refused = newData.host.send(bump({ mode: signed }), 'system');
    expect(isRejection(refused) && refused.body).toMatchObject({ response: { $class: `${PARENT}.ParentNo` }, declinedBy: 'doc' });

    // The clause's drafted words change (a new version of its text template); its data and the parent's do not.
    const c = childArchive();
    const reworded = archiveFrom({ ...c, version: '1.0.1', files: c.files.map((f) => (f.path === 'text/grammar.md' ? { ...f, text: 'Clause {{label}} for {{holder}}.\n' } : f)), logic: childLogic });
    const newWords = made(spec(p, reworded, { label: 'one' }));
    const doc3 = newWords.host.agreement.instances.get('doc')!;
    expect(doc3.data).toEqual(doc.data);
    expect(doc3.termsHash).not.toBe(doc.termsHash);
    expect(isRejection(newWords.host.send(bump({ mode: signed }), 'system'))).toBe(true);

    // A re-pin of the clause that changes only its logic keeps the parent's terms version, and the approval.
    const repinned = archiveFrom({ ...c, version: '1.0.2', files: c.files.map((f) => (f.path === 'logic/logic.ts' ? { ...f, text: '// in memory: test-child 1.0.2\n' } : f)), logic: childLogic });
    const newLogic = made(spec(p, repinned, { label: 'one' }));
    expect(newLogic.host.agreement.instances.get('doc/child')!.archive.hash).not.toBe(asSigned.host.agreement.instances.get('doc/child')!.archive.hash);
    expect(newLogic.host.agreement.instances.get('doc')!.termsHash).toBe(doc.termsHash);
    expect(isCommitted(newLogic.host.send(bump({ mode: signed }), 'system'))).toBe(true);
  });
});
