/**
 * The engine boundary:
 *
 *   instantiate(agreement, inputs)                 → Committed (revision 0) | Fault
 *   trigger(agreement, state, request, inputs)     → Committed | Rejection | Fault
 *
 * Pure and synchronous: no clock, no storage, no network. Everything a run
 * reads is in the agreement, the state, the request or the inputs.
 *
 * Routing. A caller's request enters at the primary document's root (an
 * agreement holds documents, decision 16). An EffectOutcome goes to the
 * instance that emitted the effect (its id names it in pendingEffects), in
 * any document; a duplicate is discarded. A TimerFiring goes to the
 * instance `inputs.instance` names (default the primary's root), in any
 * document, and consumes its timer. A request from the system principal
 * that extends OperatorRequest and is a member of an interface the target
 * implements (such as end of day) is an operator request, to the instance
 * `inputs.instance` names in any document; any other request is answered
 * as a caller's, whoever sends it. A text template (no logic) is never a
 * target.
 *
 * Revisions. A request is stale only if its inputs name an instance and the
 * revision the caller read (`expect`) and that instance has moved on: the
 * engine then returns a StaleRevision Rejection. Without `expect` a request
 * is never stale. An outcome ignores `expect`: it cannot be rejected.
 *
 * Facts. Every fact a template reads (`self.facts.<name>`) comes from the
 * nearest ancestor that provides it, computed when read from the
 * provider's working state, or else from `inputs.facts`, by reading
 * instance and read name. A keyed fact (its type names a @FactKey field)
 * must have that field equal to the read's key, whoever supplies it. A
 * required host fact the inputs lack faults the request only if logic
 * reads it; a provider that throws or returns a value its fact type
 * rejects is a Fault. Logic never sees a fact's version (HostFact.asOf):
 * that is the host's, for its concurrency control.
 *
 * Results. The root's Declined answers a caller's request as a Rejection
 * (nothing committed) that names the instance that made it (declinedBy). A
 * Declined from a timer firing or an operator request comes back inside a
 * Committed result: the revision moves, the timer or occurrence is consumed,
 * nothing else changes. A Declined from an outcome handler, an uncaught
 * error, a state that fails its StateData type, or a response its member
 * does not allow, is a Fault.
 *
 * What a handler may answer. A request type's decorators say (Models.member),
 * and they bind every instance that handles the type, whether or not it
 * implements the interface that declares it, roots included: an accepted
 * response must be of the type @Returns names, or a subtype of it; a
 * Declined, of the type @Declines names (without @Declines it never
 * declines); a notification emitted while handling it, of the type @Emits
 * names. Each names one type, and an abstract type stands for several. An
 * instance may also pass up, unchanged (the same value),
 * a Declined a clause returned to it in this request. A request with no
 * decorators keeps the namespace rule: its Declined must come from the
 * template's own namespace or an interface it implements, or be passed up.
 *
 * Savepoints. Each clause call, and each call to another document
 * (self.documents.<name>.trigger), is a savepoint inside the request: when
 * the callee declines, the writes, effects, timers, notifications and
 * artifacts made since the call are discarded and the Declined comes back
 * to the caller as a value. A Fault in a callee faults the whole request,
 * even if the caller catches the error.
 *
 * Drafting. Revision 0 drafts each document's text (an `agreement`
 * artifact per document, the primary first), and the host keeps each one.
 */
import type { Agreement, Instance } from './agreement.js';
import { hostFactKey, implementsInterface, implementsNamespaceOf, implementsOperatorInterfaceOf, ownNamespaces, type ResolvedRead } from './agreement.js';
import { verifyArchive, type Archive } from './archive.js';
import { contentHash, hexOf } from './content-hash.js';
import { canonicalJson, digestOf, plainCopy } from './canonical.js';
import { draftText, type DraftContext } from './draft.js';
import type { Typed } from './factories.js';
import { baseModelFiles, modelsFor, ModelValidationError, splitFqn, T, type MemberSpec, type Models } from './models.js';
import { deepFreeze, type AnySelf, type ClauseHandle, type DocumentHandle, type Drafted, type ProviderSelf } from './self.js';
import type {
  IAgreementState, IArtifact, ICommitted, IEffect, IEffectOutcome, IFault, IHostFact, IInputs, IInstanceState, INotification,
  IPendingEffect, IPrincipal, IRejection, IResponse, IScheduledTimer, ITemplateReference, ITimerCancelled, ITimerFiring,
} from '../generated/types.js';

export const ENGINE = 'accordproject-template-engine@1.0.0-draft';
export const SEMANTICS_VERSION = '1.0.0-draft';

export type Result = ICommitted | IRejection | IFault;
/** A fact the host read for this request ($class optional: the engine fills it in). */
export type HostFactInput = Omit<IHostFact, '$class'> & { $class?: string };

/** The inputs the host attests. `$class`es of the inputs, `expect` and each fact are optional: the engine fills them in. */
export type Inputs = Omit<IInputs, '$class' | 'expect' | 'facts'> & {
  $class?: string;
  /** The instance whose state the caller's decision rests on, and the revision it read. */
  expect?: { instance: string; revision: number; $class?: string };
  facts?: HostFactInput[];
};

const RT = 'org.accordproject.runtime@1.0.0';

export const isCommitted = (r: Result): r is ICommitted => r.$class === `${RT}.Committed`;
export const isRejection = (r: Result): r is IRejection => r.$class === `${RT}.Rejection`;
export const isFault = (r: Result): r is IFault => r.$class === `${RT}.Fault`;

/** A defect raised by the engine on logic's behalf (bad state, undeclared decline, …). */
export class EngineFault extends Error {
  constructor(message: string, readonly instance?: string) {
    super(message);
  }
}

// ── The transaction ─────────────────────────────────────────────────────

interface Working {
  states: Map<string, IInstanceState>;
  changed: Set<string>;
  emitted: { instance: string; kind: 'effect' | 'notification'; value: Typed }[];
  ordinal: number;
  timers: IScheduledTimer[];
  timersSet: IScheduledTimer[];
  timersCancelled: ITimerCancelled[];
  pending: IPendingEffect[];
  artifacts: IArtifact[];
}

interface Tx {
  agreement: Agreement;
  principal: IPrincipal;
  now: string;
  requestId: string;
  /** The agreement revision this request commits as. */
  revisionTo: number;
  /** Each instance's revision before the request (-1 during instantiation). */
  baseRevision: Map<string, number>;
  baseStates: Map<string, IInstanceState>;
  w: Working;
  fault?: unknown;
  depth: number;
  initialising: boolean;
  /** The host's facts for this request, by reading instance and read name (hostFactKey). */
  facts: ReadonlyMap<string, IHostFact>;
  /** Each response a clause returned in this request (by identity): the instance it was returned to, and the one that made it. */
  received: Map<object, { to: string; madeBy: string }>;
  /** Each Declined an instance made in this request (by identity) → that instance. */
  madeBy: Map<object, string>;
}

const snapshot = (w: Working): Working => ({
  states: new Map(w.states), changed: new Set(w.changed), emitted: [...w.emitted], ordinal: w.ordinal,
  timers: [...w.timers], timersSet: [...w.timersSet], timersCancelled: [...w.timersCancelled], pending: [...w.pending], artifacts: [...w.artifacts],
});

const MAX_DEPTH = 32;
const draftCache = new Map<string, Drafted>();

function stamp<V extends Typed>(value: V, now: string): V {
  return { ...value, $timestamp: now } as V;
}

function fail(tx: Tx, e: unknown): never {
  tx.fault ??= e;
  throw e;
}

function instanceOf(tx: Tx, id: string): Instance {
  const i = tx.agreement.instances.get(id);
  if (!i) throw new EngineFault(`No instance ${id}`);
  return i;
}

function validate(tx: Tx, value: unknown, expected: string, what: string, instance?: string): void {
  try {
    tx.agreement.models.validate(value, expected, what);
  } catch (e) {
    throw new EngineFault((e as Error).message, instance);
  }
}

// ── Drafting ────────────────────────────────────────────────────────────

function draftOf(tx: Tx, archive: Archive, data: Typed & Record<string, unknown>, offset: string, slot: DraftContext['slot'], what: string): Drafted {
  const grammar = archive.files.find((f) => f.path === 'text/grammar.md')?.text;
  if (grammar === undefined) throw new EngineFault(`${archive.name} has no text to draft`);
  const key = digestOf({ template: archive.hash, data, offset, slots: slot ? 'tree' : 'none' });
  const slotKey = slot ? `${key}:${tx.agreement.hash}` : key;
  let d = draftCache.get(slotKey);
  if (!d) {
    d = Object.freeze(draftText({ models: tx.agreement.models, grammar, data, offset, helpers: archive.helpers, ...(slot ? { slot } : {}), what }));
    draftCache.set(slotKey, d);
  }
  return d;
}

/** Drafts an instance's own text, with each composed clause drafted in place. */
export function draftInstance(agreement: Agreement, id: string): Drafted {
  const tx = { agreement } as Tx;
  const go = (iid: string): Drafted => {
    const inst = instanceOf(tx, iid);
    return draftOf(tx, inst.archive, inst.data as Typed & Record<string, unknown>, inst.utcOffset, (slot) => {
      const s = inst.slots.get(slot);
      if (!s) throw new EngineFault(`${inst.archive.name}'s text names slot ${slot}, which its manifest does not declare`);
      return s.ids.map((cid) => go(cid).text);
    }, `${iid} (${inst.archive.name})`);
  };
  return go(id);
}

/**
 * Drafts one template outside any agreement tree, as self.draft(template,
 * data) does: for a host re-drafting a text (an approval request, a
 * delegation) to check it against a stored hash, or verifying evidence
 * offline. The data carries its $class; the offset is the data's
 * utcOffset, else the template's default, else +00:00. A {{#clause}} in
 * the text cannot be drafted outside a tree.
 */
export function draftWith(archive: Archive, data: Typed & Record<string, unknown>, options: { models?: Models } = {}): Drafted {
  verifyArchive(archive);
  const grammar = archive.files.find((f) => f.path === 'text/grammar.md')?.text;
  if (grammar === undefined) throw new EngineFault(`${archive.name} has no text to draft`);
  const models = options.models ?? modelsFor([...baseModelFiles(), ...archive.files.filter((f) => f.path.endsWith('.cto')).map((f) => ({ path: `${archive.name}/${f.path}`, cto: f.text }))]);
  models.validate(data, T.TemplateData, `the data drafting ${archive.name}`);
  const offset = (data.utcOffset as string | undefined) ?? archive.manifest.utcOffset ?? '+00:00';
  return Object.freeze(draftText({ models, grammar, data, offset, helpers: archive.helpers, what: archive.name }));
}

function referenceTo(a: Archive): ITemplateReference {
  return { $class: T.TemplateReference, hash: contentHash(a.hash), name: a.name, version: a.version } as ITemplateReference;
}

// ── self ────────────────────────────────────────────────────────────────

/** A keyed fact must be the record the read names: its @FactKey field equal to the read's key. */
function keyProblem(r: { key?: string; keyField?: string; name: string }, value: unknown, reader: string): string | undefined {
  if (r.keyField === undefined || r.key === undefined) return undefined;
  const got = (value as Record<string, unknown> | undefined)?.[r.keyField];
  return String(got) === r.key ? undefined : `The fact ${r.name} that ${reader} reads is for ${r.keyField} ${String(got)}, not ${r.key}, the record its read names`;
}

/** Reads one fact: from its provider (computed now, from the provider's working state), else from the host's inputs. */
function readFact(tx: Tx, reader: Instance, r: ResolvedRead): unknown {
  if (tx.fault) throw tx.fault;
  if (r.provider) {
    const p = instanceOf(tx, r.provider);
    const fn = p.archive.logic?.providers.get(r.factType);
    if (!fn) return fail(tx, new EngineFault(`${p.id} has no provider for ${r.factType}, which ${reader.id} reads as ${r.name}`, p.id));
    let v: unknown;
    try {
      v = fn(providerSelf(tx, p));
    } catch (e) {
      return fail(tx, tx.fault ?? new EngineFault(`${p.id}'s provider of ${r.factType} (read by ${reader.id} as ${r.name}) threw: ${(e as Error).message ?? String(e)}`, p.id));
    }
    try {
      checkSync(v, `${p.id}'s provider of ${r.factType}`, p.id);
      const value = plainCopy(v) as Typed;
      validate(tx, value, r.factType, `the ${r.factType} ${p.id} provides`, p.id);
      const wrong = keyProblem(r, value, reader.id);
      if (wrong) throw new EngineFault(`${p.id}'s provider of ${r.factType}: ${wrong}`, p.id);
      return deepFreeze(value);
    } catch (e) {
      return fail(tx, e);
    }
  }
  const f = tx.facts.get(hostFactKey(reader.id, r.name));
  if (!f) {
    if (r.optional) return undefined;
    // The host supplies every fact the agreement reads with every request; one it left out faults only when read.
    return fail(tx, new EngineFault(`The inputs lack the fact ${r.name} (${r.factType}${r.key !== undefined ? ` for ${r.key}` : ''}) that ${reader.id} reads`, reader.id));
  }
  return f.value;
}

function factsOf(tx: Tx, inst: Instance): Readonly<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const r of inst.reads.values()) Object.defineProperty(out, r.name, { enumerable: true, get: () => readFact(tx, inst, r) });
  return Object.freeze(out);
}

/** A provider's self: read-only data, working state, business time and its own facts (resolving upwards only). */
function providerSelf(tx: Tx, inst: Instance): ProviderSelf<unknown, unknown, Record<string, unknown>> {
  const facts = factsOf(tx, inst);
  return Object.freeze({
    instanceId: inst.id,
    data: inst.data,
    get state() {
      return tx.w.states.get(inst.id)?.state as unknown;
    },
    now: tx.now,
    facts,
  }) as ProviderSelf<unknown, unknown, Record<string, unknown>>;
}

function makeSelf(tx: Tx, inst: Instance, handling?: { request: string; spec?: MemberSpec }): AnySelf {
  const id = inst.id;
  const models = tx.agreement.models;
  const clauses: Record<string, unknown> = {};
  for (const [slot, s] of inst.slots) {
    const handle = (cid: string): ClauseHandle<unknown, any> => Object.freeze({
      instanceId: cid,
      data: instanceOf(tx, cid).data,
      trigger: (request: Typed) => (instanceOf(tx, cid).text
        ? fail(tx, new EngineFault(`${id} triggered ${cid}, a text template: it is drafted, never triggered`, id))
        : callClause(tx, id, cid, request)),
    }) as ClauseHandle<unknown, any>;
    if (s.declaration.many) clauses[slot] = new Map(s.ids.map((cid, i) => [s.keys[i]!, handle(cid)]));
    else clauses[slot] = s.ids[0] ? handle(s.ids[0]) : undefined;
  }
  Object.freeze(clauses);

  // Other documents: data always; trigger for one with logic, a savepoint as a clause call is.
  const documents: Record<string, unknown> = {};
  const refs = tx.agreement.documents.get(inst.document)!.references;
  for (const name of Object.keys(inst.archive.manifest.documents)) {
    const target = refs.get(name)?.documentId;
    if (target === undefined) {
      documents[name] = undefined;
      continue;
    }
    const root = instanceOf(tx, target);
    documents[name] = Object.freeze({
      documentId: target,
      data: root.data,
      ...(root.text ? {} : { trigger: (request: Typed) => callClause(tx, id, target, request) }),
    }) as DocumentHandle<unknown, any>;
  }
  Object.freeze(documents);

  const self: AnySelf = {
    agreementId: tx.agreement.agreementId,
    instanceId: id,
    data: inst.data,
    principal: tx.principal,
    now: tx.now,
    requestId: tx.requestId,
    revision: tx.baseRevision.get(id) ?? -1,
    termsHash: inst.termsHash,
    get agreementTermsHash() {
      return tx.agreement.agreementTermsHash;
    },
    facts: factsOf(tx, inst),
    get state() {
      return tx.w.states.get(id)?.state as never;
    },
    clauses,
    documents,
    setState(next: Typed) {
      const value = plainCopy(next);
      validate(tx, value, inst.stateType!, `${id}'s new state`, id);
      const prior = tx.w.states.get(id)!;
      tx.w.states.set(id, { ...prior, state: deepFreeze(value) } as IInstanceState);
      tx.w.changed.add(id);
    },
    emit(effect: IEffect): string {
      const v = plainCopy(effect) as Typed;
      if (!models.isA(v.$class, T.Effect)) throw new EngineFault(`emit takes an Effect; ${v.$class} is not one (use notify for a Notification)`, id);
      if (!inst.archive.logic!.outcomes.has(v.$class)) throw new EngineFault(`${inst.archive.name} emits ${v.$class} but has no .onOutcome handler for it`, id);
      return emitValue(tx, id, 'effect', v);
    },
    notify(notification: INotification): void {
      const v = plainCopy(notification) as Typed;
      if (!models.isA(v.$class, T.Notification)) throw new EngineFault(`notify takes a Notification; ${v.$class} is not one (use emit for an Effect)`, id);
      const spec = handling?.spec;
      if (spec && !(spec.emits && models.isA(v.$class, spec.emits))) {
        throw new EngineFault(`${id} emitted ${v.$class} while handling ${handling!.request}, whose @Emits ${spec.emits ? `is ${spec.emits}` : 'is absent (it emits no notification)'}`, id);
      }
      emitValue(tx, id, 'notification', v);
    },
    setTimer(timerId: string, at: string, request: ITimerFiring): void {
      const r = { ...plainCopy(request), timerId, dueAt: at } as Typed;
      if (!models.isA(r.$class, T.TimerFiring)) throw new EngineFault(`A timer's request must extend TimerFiring; ${r.$class} does not`, id);
      if (!inst.archive.logic!.handlers.has(r.$class)) throw new EngineFault(`${inst.archive.name} sets a timer whose request ${r.$class} it does not handle`, id);
      const timer = { $class: `${RT}.ScheduledTimer`, instance: id, timer: { $class: `${RT}.Timer`, id: timerId, at, request: r } } as IScheduledTimer;
      validate(tx, timer, `${RT}.ScheduledTimer`, `timer ${timerId}`, id);
      tx.w.timers = [...tx.w.timers.filter((t) => !(t.instance === id && t.timer.id === timerId)), timer];
      tx.w.timersSet.push(timer);
    },
    cancelTimer(timerId: string): void {
      const had = tx.w.timers.some((t) => t.instance === id && t.timer.id === timerId);
      tx.w.timers = tx.w.timers.filter((t) => !(t.instance === id && t.timer.id === timerId));
      if (had) tx.w.timersCancelled.push({ $class: `${RT}.TimerCancelled`, instance: id, id: timerId } as ITimerCancelled);
    },
    draft(template?: ITemplateReference, data?: Typed): Drafted {
      let d: Drafted;
      let archive: Archive;
      if (!template && !data) {
        archive = inst.archive;
        d = draftInstance(tx.agreement, id);
      } else {
        archive = template ? tx.agreement.archives.get(hexOf(template.hash))! : inst.archive;
        if (!archive) throw new EngineFault(`draft names template ${hexOf(template!.hash)}, which is not among the agreement's archives`, id);
        const value = plainCopy(data ?? inst.data) as Typed & Record<string, unknown>;
        validate(tx, value, T.TemplateData, `the data ${id} drafts ${archive.name} from`, id);
        const offset = (value.utcOffset as string | undefined) ?? archive.manifest.utcOffset ?? '+00:00';
        d = draftOf(tx, archive, value, offset, undefined, `${archive.name} (drafted by ${id})`);
      }
      tx.w.artifacts.push({ $class: `${RT}.Artifact`, kind: 'draft', text: d.text, hash: contentHash(d.hash), template: referenceTo(archive), instance: id } as IArtifact);
      return d;
    },
  };
  return Object.freeze(self);
}

function emitValue(tx: Tx, instance: string, kind: 'effect' | 'notification', v: Typed): string {
  const ordinal = tx.w.ordinal++;
  const id = `${tx.agreement.agreementId}/${instance}/${tx.revisionTo}/${ordinal}`;
  const value = deepFreeze({ ...v, id, revision: tx.revisionTo, ordinal, $timestamp: tx.now });
  validate(tx, value, kind === 'effect' ? T.Effect : T.Notification, `${v.$class} emitted by ${instance}`, instance);
  tx.w.emitted.push({ instance, kind, value });
  if (kind === 'effect') tx.w.pending.push({ $class: `${RT}.PendingEffect`, instance, effect: value } as unknown as IPendingEffect);
  return id;
}

// ── Running handlers ────────────────────────────────────────────────────

function checkSync(result: unknown, what: string, instance: string): void {
  if (result && typeof (result as { then?: unknown }).then === 'function') throw new EngineFault(`${what} returned a Promise: handlers are synchronous`, instance);
}

function checkResponse(tx: Tx, inst: Instance, response: unknown, requestClass: string): Typed {
  if (!response || typeof response !== 'object' || typeof (response as Typed).$class !== 'string') {
    throw new EngineFault(`The handler for ${requestClass} returned no response`, inst.id);
  }
  // A response a clause returned to this instance, returned again as it is: already checked, stamped and frozen.
  if (tx.received.get(response)?.to === inst.id) return response as Typed;
  const r = plainCopy(stamp(response as Typed, tx.now));
  validate(tx, r, T.Response, `${inst.id}'s response to ${requestClass}`, inst.id);
  return deepFreeze(r);
}

/**
 * The decorators that hold an instance's answer to a request: those of the
 * request type, or its nearest decorated supertype short of Request. They
 * bind every instance that handles the type, whether or not it implements
 * the interface that declares it (decision 12): a caller types the answer
 * from the request type alone, whoever handles it.
 */
function memberSpecOf(models: Models, requestFqn: string): MemberSpec | undefined {
  for (const t of models.lineage(requestFqn)) {
    if (t === T.Request || t === T.OperatorRequest || t === T.TimerFiring) return undefined;
    const spec = models.member(t);
    if (spec) return spec;
  }
  return undefined;
}

/**
 * Holds a handler's answer to what its request allows (see the header):
 * its member's @Returns and @Declines, a decline passed up unchanged, or,
 * for an undecorated own request, the namespace rule. Records who made each
 * Declined, for the Rejection's declinedBy.
 */
function checkAnswer(tx: Tx, inst: Instance, requestFqn: string, spec: MemberSpec | undefined, response: Typed): void {
  const models = tx.agreement.models;
  const passed = tx.received.get(response);
  if (models.isA(response.$class, T.Declined)) {
    if (passed && passed.to === inst.id) return; // passed up unchanged: its maker stays
    if (spec) {
      if (!(spec.declines && models.isA(response.$class, spec.declines))) {
        throw new EngineFault(`${inst.id} declined ${requestFqn} with ${response.$class}, which ${spec.declines ? `its member does not declare (its @Declines is ${spec.declines})` : 'it may not: the member has no @Declines, so it never declines'}`, inst.id);
      }
    } else {
      const own = new Set(ownNamespaces(models, inst.archive));
      const { namespace } = splitFqn(response.$class);
      if (!own.has(namespace) && !implementsInterface(inst.archive, namespace)) {
        throw new EngineFault(`${inst.id} declined ${requestFqn} with ${response.$class}, from neither its own namespace nor an interface it implements, and no clause returned it to ${inst.id} in this request`, inst.id);
      }
    }
    tx.madeBy.set(response, inst.id);
    return;
  }
  if (spec?.returns && !models.isA(response.$class, spec.returns)) {
    throw new EngineFault(`${inst.id} answered ${requestFqn} with ${response.$class}, which is not its @Returns (${spec.returns})`, inst.id);
  }
}

/** Runs one request in one instance. Throws on a Fault; returns the response (Declined included). */
function runRequest(tx: Tx, inst: Instance, request: Typed): Typed {
  const models = tx.agreement.models;
  const handler = inst.archive.logic?.handlers.get(request.$class);
  if (!handler) throw new EngineFault(`${inst.archive.name} has no handler for ${request.$class}`, inst.id);
  const spec = memberSpecOf(models, request.$class);
  const self = makeSelf(tx, inst, { request: request.$class, ...(spec ? { spec } : {}) });
  const result = handler(request, self);
  checkSync(result, `The handler for ${request.$class}`, inst.id);
  if (tx.fault) throw tx.fault;
  const response = checkResponse(tx, inst, result, request.$class);
  checkAnswer(tx, inst, request.$class, spec, response);
  return response;
}

const isDeclined = (tx: Tx, r: Typed) => tx.agreement.models.isA(r.$class, T.Declined);

/** A parent triggers a clause, or an instance another document: a savepoint. */
function callClause(tx: Tx, parentId: string, clauseId: string, request: Typed): Typed {
  if (tx.fault) throw tx.fault;
  try {
    if (tx.initialising) throw new EngineFault(`${parentId} triggered ${clauseId} during init: clauses and documents are triggered by requests, after the agreement is made`, parentId);
    if (++tx.depth > MAX_DEPTH) throw new EngineFault(`Clause and document calls nest deeper than ${MAX_DEPTH}`, parentId);
    const clause = instanceOf(tx, clauseId);
    const req = deepFreeze(plainCopy(stamp(request, tx.now)));
    validate(tx, req, T.Request, `the request ${parentId} sent ${clauseId}`, parentId);
    if (!implementsNamespaceOf(clause.archive, req.$class)) {
      throw new EngineFault(`${parentId} sent ${clauseId} a ${req.$class}, which is not a member of any interface ${clause.archive.name} implements`, parentId);
    }
    const saved = snapshot(tx.w);
    const response = runRequest(tx, clause, req);
    if (isDeclined(tx, response)) tx.w = saved;
    tx.received.set(response, { to: parentId, madeBy: tx.madeBy.get(response) ?? clauseId });
    tx.depth--;
    return response;
  } catch (e) {
    return fail(tx, e);
  }
}

// ── State in and out ────────────────────────────────────────────────────

function checkState(agreement: Agreement, state: IAgreementState): void {
  if (state.agreement !== agreement.agreementId || hexOf(state.agreementHash) !== agreement.hash) {
    throw new EngineFault(`The state is for agreement ${state.agreement} (${hexOf(state.agreementHash)}), not ${agreement.agreementId} (${agreement.hash})`);
  }
  for (const id of agreement.order) {
    const inst = agreement.instances.get(id)!;
    const s = state.states[id];
    if (inst.text) {
      if (s) throw new EngineFault(`The state has an entry for ${id}, a text template (which has no state)`, id);
      continue;
    }
    if (!s) throw new EngineFault(`The state has no entry for ${id}`);
    if (hexOf(s.template) !== inst.archive.hash) throw new EngineFault(`${id}'s state was written by template ${hexOf(s.template)}, not ${inst.archive.hash}`, id);
    agreement.models.validate(s.state, inst.stateType!, `${id}'s stored state`);
  }
}

/**
 * The host's facts by reading instance and read name: each one a read in
 * the tree that no ancestor provides, of the fact type that read reads,
 * and (for a keyed fact) the record its key names. One the inputs lack is
 * not checked here: it faults only if logic reads it.
 */
function hostFacts(agreement: Agreement, inputs: Inputs): Map<string, IHostFact> {
  const reads = new Map(agreement.hostReads.map((r) => [hostFactKey(r.instance, r.name), r]));
  const out = new Map<string, IHostFact>();
  for (const f of inputs.facts ?? []) {
    const k = hostFactKey(f.instance, f.name);
    if (out.has(k)) throw new EngineFault(`The inputs give the fact ${f.name} for ${f.instance} twice`);
    const r = reads.get(k);
    if (!r) throw new EngineFault(`The inputs give a fact ${f.name} for ${f.instance}, which reads no such fact from the host`);
    try {
      agreement.models.validate(f.value, r.factType, `the fact ${f.name} for ${f.instance}`);
    } catch (e) {
      throw new EngineFault((e as Error).message, f.instance);
    }
    const wrong = keyProblem(r, f.value, f.instance);
    if (wrong) throw new EngineFault(wrong, f.instance);
    out.set(k, deepFreeze(plainCopy({ ...f, $class: `${RT}.HostFact` })) as IHostFact);
  }
  return out;
}

/** The inputs with the $class each nested value needs, for validation and for logic. */
function normalisedInputs(inputs: Inputs, principal: IPrincipal): Record<string, unknown> {
  return {
    ...inputs, $class: `${RT}.Inputs`, principal,
    ...(inputs.expect ? { expect: { ...inputs.expect, $class: `${RT}.RevisionExpectation` } } : {}),
    ...(inputs.facts ? { facts: inputs.facts.map((f) => ({ ...f, $class: `${RT}.HostFact` })) } : {}),
  };
}

function newTx(agreement: Agreement, state: IAgreementState | undefined, inputs: Inputs, initialising: boolean): Tx {
  const facts = hostFacts(agreement, inputs);
  const states = new Map<string, IInstanceState>();
  const baseRevision = new Map<string, number>();
  if (state) {
    for (const [id, s] of Object.entries(state.states)) {
      states.set(id, deepFreeze(plainCopy(s)));
      baseRevision.set(id, s.revision);
    }
  }
  return {
    agreement, principal: deepFreeze(plainCopy(inputs.principal)), now: inputs.now, requestId: inputs.requestId,
    revisionTo: state ? state.revision + 1 : 0, baseRevision, baseStates: new Map(states),
    w: {
      states, changed: new Set(), emitted: [], ordinal: 0, timers: state ? [...state.timers] : [], timersSet: [], timersCancelled: [],
      pending: state ? [...state.pendingEffects] : [], artifacts: [],
    },
    depth: 0, initialising, facts, received: new Map(), madeBy: new Map(),
  };
}

function provenance(started: number) {
  return { $class: `${RT}.Provenance`, engine: ENGINE, semantics: SEMANTICS_VERSION, durationMs: Math.max(0, Math.round(performance.now() - started)) };
}

function commit(tx: Tx, response: Typed, started: number, revisionFrom: number): ICommitted {
  if (tx.fault) throw tx.fault;
  const states: Record<string, IInstanceState> = {};
  for (const id of tx.agreement.order) {
    if (tx.agreement.instances.get(id)!.text) continue;
    const s = tx.w.states.get(id);
    if (!s || s.state === undefined) throw new EngineFault(`${id} has no state: every instance has state, so init must set it`, id);
    const before = tx.baseStates.get(id);
    const moved = before !== undefined && tx.w.changed.has(id) && canonicalJson(before.state) !== canonicalJson(s.state);
    states[id] = { $class: `${RT}.InstanceState`, template: s.template, revision: before === undefined ? 0 : moved ? before.revision + 1 : before.revision, state: s.state } as IInstanceState;
  }
  const state = {
    $class: `${RT}.AgreementState`, agreement: tx.agreement.agreementId, agreementHash: contentHash(tx.agreement.hash), revision: tx.revisionTo,
    businessTime: tx.now, states, pendingEffects: tx.w.pending, timers: tx.w.timers,
  } as IAgreementState;
  const body = {
    $class: `${RT}.CommittedBody`,
    response,
    state,
    notifications: tx.w.emitted.filter((e) => e.kind === 'notification').map((e) => e.value) as INotification[],
    effects: tx.w.emitted.filter((e) => e.kind === 'effect').map((e) => e.value) as IEffect[],
    timersSet: tx.w.timersSet,
    timersCancelled: tx.w.timersCancelled,
    artifacts: tx.w.artifacts,
    revisionFrom,
    revisionTo: tx.revisionTo,
  };
  return deepFreeze(plainCopy({ $class: `${RT}.Committed`, body, provenance: provenance(started) })) as unknown as ICommitted;
}

function faultOf(e: unknown, started: number): IFault {
  const instance = e instanceof EngineFault ? e.instance : undefined;
  const message = e instanceof Error ? e.message : String(e);
  return deepFreeze({ $class: `${RT}.Fault`, message, ...(instance ? { instance } : {}), provenance: provenance(started) }) as unknown as IFault;
}

function rejection(response: Typed, declinedBy: string, started: number): IRejection {
  return deepFreeze(plainCopy({ $class: `${RT}.Rejection`, body: { $class: `${RT}.RejectionBody`, response, declinedBy }, provenance: provenance(started) })) as unknown as IRejection;
}

const declined = (name: string, fields: Record<string, unknown>, now: string): Typed => ({ $class: `${RT}.${name}`, ...fields, $timestamp: now }) as Typed;

// ── The boundary ────────────────────────────────────────────────────────

/**
 * Makes the agreement: runs each instance's init document by document, the
 * primary first, each in tree order (a parent before its clauses), drafts
 * each document, and commits revision 0. A failing init is a Fault.
 */
export function instantiate(agreement: Agreement, inputs: Inputs): ICommitted | IFault {
  const started = performance.now();
  try {
    const tx = newTx(agreement, undefined, inputs, true);
    validate(tx, normalisedInputs(inputs, tx.principal), `${RT}.Inputs`, 'the inputs');
    for (const id of agreement.order) {
      const inst = agreement.instances.get(id)!;
      if (inst.text) continue; // a text template is drafted in place; it has no init and no state
      tx.w.states.set(id, { $class: `${RT}.InstanceState`, template: contentHash(inst.archive.hash), revision: 0, state: undefined } as unknown as IInstanceState);
      const init = inst.archive.logic!.initFn!;
      const r = init(makeSelf(tx, inst));
      checkSync(r, `${inst.archive.name}'s init`, id);
      if (tx.fault) throw tx.fault;
      if (tx.w.states.get(id)!.state === undefined) throw new EngineFault(`${inst.archive.name}'s init set no state: every instance has state`, id);
    }
    tx.initialising = false;
    // Each document drafts its own text and hash, kept by the host as evidence.
    for (const documentId of agreement.documents.keys()) {
      const text = draftInstance(agreement, documentId);
      tx.w.artifacts.push({
        $class: `${RT}.Artifact`, kind: 'agreement', text: text.text, hash: contentHash(text.hash),
        template: referenceTo(agreement.instances.get(documentId)!.archive), instance: documentId,
      } as IArtifact);
    }
    const response = { $class: `${RT}.Instantiated`, agreement: agreement.agreementId, agreementHash: contentHash(agreement.hash), $timestamp: inputs.now };
    return commit(tx, response, started, -1);
  } catch (e) {
    return faultOf(e, started);
  }
}

/** Runs one request against the agreement's state. */
export function trigger(agreement: Agreement, state: IAgreementState, request: Typed, inputs: Inputs): Result {
  const started = performance.now();
  let tx: Tx | undefined;
  try {
    checkState(agreement, state);
    if (Date.parse(inputs.now) < Date.parse(state.businessTime)) {
      throw new EngineFault(`Business time ${inputs.now} is earlier than the last commit's, ${state.businessTime}`);
    }
    const models = agreement.models;
    tx = newTx(agreement, state, inputs, false);
    const t = tx;
    validate(t, normalisedInputs(inputs, t.principal), `${RT}.Inputs`, 'the inputs');
    const rootId = agreement.primary;

    let req: Typed;
    try {
      if (!request || typeof request.$class !== 'string') throw new ModelValidationError('The request has no $class');
      req = deepFreeze(plainCopy(stamp(request, inputs.now)));
      models.validate(req, T.Request, 'the request');
    } catch (e) {
      return rejection(declined('RequestNotAccepted', { requestType: String(request?.$class), reason: (e as Error).message }, inputs.now), inputs.instance ?? rootId, started);
    }

    const system = models.isA(t.principal.$class, T.SystemPrincipal);

    // An effect's outcome: to the instance that emitted it.
    if (models.isA(req.$class, T.EffectOutcome)) {
      if (!system) return rejection(declined('RequestNotAccepted', { requestType: req.$class, reason: 'Only the host (the system principal) reports an effect outcome' }, inputs.now), rootId, started);
      const outcome = req as unknown as IEffectOutcome;
      const pending = t.w.pending.find((p) => p.effect.id === outcome.effectId);
      if (!pending) {
        // A duplicate (or an outcome for an effect never emitted): discarded, nothing changes.
        return deepFreeze({
          $class: `${RT}.Committed`,
          body: {
            $class: `${RT}.CommittedBody`, response: { $class: `${RT}.EffectOutcomeDiscarded`, effectId: outcome.effectId, $timestamp: inputs.now }, state,
            notifications: [], effects: [], timersSet: [], timersCancelled: [], artifacts: [], revisionFrom: state.revision, revisionTo: state.revision,
          },
          provenance: provenance(started),
        }) as unknown as ICommitted;
      }
      const inst = instanceOf(t, pending.instance);
      t.w.pending = t.w.pending.filter((p) => p !== pending);
      const handler = inst.archive.logic?.outcomes.get(pending.effect.$class);
      if (!handler) throw new EngineFault(`${inst.archive.name} has no outcome handler for ${pending.effect.$class}`, inst.id);
      const r = handler(outcome, makeSelf(t, inst), pending.effect);
      checkSync(r, `The outcome handler for ${pending.effect.$class}`, inst.id);
      if (t.fault) throw t.fault;
      if (r && typeof r === 'object' && models.isA((r as Typed).$class, T.Declined)) {
        throw new EngineFault(`The outcome handler for ${pending.effect.$class} declined (${(r as Typed).$class}): an outcome cannot be rejected`, inst.id);
      }
      return commit(t, { $class: `${RT}.EffectOutcomeRecorded`, effectId: outcome.effectId, status: outcome.status, $timestamp: inputs.now } as Typed, started, state.revision);
    }

    const targetId = inputs.instance ?? rootId;
    const target = agreement.instances.get(targetId);
    const notAccepted = (reason: string) => rejection(declined('RequestNotAccepted', { requestType: req.$class, reason }, inputs.now), targetId, started);
    if (!target) return notAccepted(`No instance ${targetId}`);
    if (target.text) return notAccepted(`${targetId} is a text template: it is drafted, never the target of a request`);
    const timer = models.isA(req.$class, T.TimerFiring);
    const operator = !timer && system && implementsOperatorInterfaceOf(models, target.archive, req.$class);
    if (targetId !== rootId && !timer && !operator) return notAccepted(`A caller's request enters at the primary document's root, ${rootId}`);
    if (timer && !system) return notAccepted('Only the host (the system principal) fires a timer');

    // Stale only if the caller named the instance its decision rests on, and that instance has moved on.
    if (inputs.expect) {
      const { instance, revision } = inputs.expect;
      const named = agreement.instances.get(instance);
      if (!named || named.text) return notAccepted(`The inputs expect ${instance}, which is not an instance with state in this agreement`);
      const current = state.states[instance]!.revision;
      if (current !== revision) {
        return rejection(declined('StaleRevision', { instance, expected: revision, current }, inputs.now), instance, started);
      }
    }
    if (!target.archive.logic!.handlers.has(req.$class)) return notAccepted(`${target.archive.name} does not handle ${req.$class}`);

    if (timer) {
      const firing = req as unknown as ITimerFiring;
      const due = t.w.timers.find((x) => x.instance === targetId && x.timer.id === firing.timerId);
      if (!due) throw new EngineFault(`${targetId} has no timer ${firing.timerId}`, targetId);
      t.w.timers = t.w.timers.filter((x) => x !== due);
    }
    const consumed = snapshot(t.w);
    const response = runRequest(t, target, req);
    if (t.fault) throw t.fault;
    if (isDeclined(t, response)) {
      if (!timer && !operator) return rejection(response, t.madeBy.get(response) ?? targetId, started);
      // A timer firing or an operator occurrence that declines is consumed, and nothing else changes.
      t.w = consumed;
      return commit(t, response, started, state.revision);
    }
    return commit(t, response, started, state.revision);
  } catch (e) {
    return faultOf(tx?.fault ?? e, started);
  }
}

export type { IResponse };
