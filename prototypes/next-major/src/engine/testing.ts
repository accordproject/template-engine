/**
 * An in-memory test host (APAP-like): what a host must do around the
 * engine, done simply enough to read.
 *
 *   - attests the inputs: the principal (through its trust layer), business
 *     time (its own clock, which never goes back), a requestId, optionally
 *     the instance revision the caller's decision rests on (`expect`), and
 *     every fact the agreement reads that no ancestor provides, read once
 *     per request and filed by reading instance and read name (from its
 *     records, or from a supplier a test registers); a record's fact
 *     carries asOf, that record's own version;
 *   - keeps a small in-memory store of records (TestRecords), each with its
 *     own version, changed by a test or by `onApplied` when an effect is
 *     delivered SUCCEEDED;
 *   - keeps the fact snapshot true until the commit (decision 10, below);
 *   - persists each Committed state, and records lineage
 *     {revision, prevStateHash, requestHash, inputsHash, stateHash};
 *   - deduplicates by requestId: a cached Rejection or Committed result is
 *     returned again, and nothing runs twice;
 *   - delivers committed notifications (at least once: to its outbox) and
 *     effects, and sends each effect's outcome back as the system principal,
 *     redelivering until an outcome is known;
 *   - fires due timers, one per occurrence, in order; sends operator
 *     requests to each instance that implements the
 *     operator's interface;
 *   - records the session as an end-to-end vector.
 *
 * Concurrency is the host's (decision 10). Logic decides against the fact
 * snapshot in its inputs as if nothing else happens; effects carry no
 * version or precondition. A host keeps the snapshot true until the
 * commit's effects are taken, either by holding the records it read or by
 * checking their versions before committing and triggering the request
 * again with fresh facts. This host does the second (check and
 * re-trigger): triggering is pure, so running a request again is safe, and
 * nothing has to lock the records against changes from outside. After
 * trigger returns and before the host accepts the result, it re-reads the
 * version of every record a host fact in the inputs was read at (its
 * asOf); if any moved, it discards the result and runs the request again
 * with fresh facts, up to MAX_ATTEMPTS times, after which it throws (a test
 * host error, not a result). `beforeCommit` lets a test change a record
 * in that window.
 *
 * The commit is where this host takes the commit's effects: from then on
 * they are the system of record's to perform (deliverEffects stands in for
 * it, later), and a change from outside that lands between the commit and
 * the delivery is the system of record's to judge. The test host applies
 * whatever it is given (a `decide` callback can refuse an effect, as a real
 * one would on its own rules; that is an ordinary REJECTED outcome). So the
 * snapshot is held to the commit, not across delivery: a real host whose
 * system of record applies effects later than its commit holds the records
 * or reserves what they need there instead.
 */
import { implementsOperatorInterfaceOf, loadAgreement, type Agreement, type AgreementRecord, type AgreementSpec, type HostRead } from './agreement.js';
import { canonicalJson, digestOf, plainCopy } from './canonical.js';
import { trigger, instantiate, isCommitted, isFault, isRejection, SEMANTICS_VERSION, type HostFactInput, type Inputs, type Result } from './trigger.js';
import type { Typed } from './factories.js';
import { systemPrincipal, TrustLayer, type Attested, type Caller } from './trust.js';
import { splitFqn, splitNamespace } from './models.js';
import type {
  IAgreementState, ICommitted, IEffect, IEffectStatus, INotification, IPrincipal, IRejection,
} from '../generated/types.js';

const RT = 'org.accordproject.runtime@1.0.0';

// ── Records ─────────────────────────────────────────────────────────────

/** A fact type without its version: "org.example.stock.api@1.0.0.StockLevel" → "org.example.stock.api.StockLevel". */
export function unversioned(factType: string): string {
  const { namespace, name } = splitFqn(factType);
  return `${splitNamespace(namespace).name}.${name}`;
}

/**
 * The host's systems of record, in memory: one fact value per fact type and
 * key (no key for a fact type with one record). Each record has its own
 * version, moved by every change to it and to no other. The host reports it
 * as the fact's asOf, and checks it at commit.
 */
export class TestRecords {
  private readonly records = new Map<string, { value: { $class: string }; version: number }>();

  private static id(factType: string, key?: string): string {
    return canonicalJson([unversioned(factType), key ?? null]);
  }

  /** Stores a record, by the fact type its $class names and its key. Returns its new version. */
  set(value: { $class: string }, key?: string): number {
    const id = TestRecords.id(value.$class, key);
    const version = (this.records.get(id)?.version ?? 0) + 1;
    this.records.set(id, { value, version });
    return version;
  }

  get<V extends { $class: string }>(factType: string, key?: string): V | undefined {
    return this.records.get(TestRecords.id(factType, key))?.value as V | undefined;
  }

  /** A record's version. 0 if it was never stored. */
  versionOf(factType: string, key?: string): number {
    return this.records.get(TestRecords.id(factType, key))?.version ?? 0;
  }
}

/** Supplies one host fact for a request: its value (with $class), or undefined to leave it out. */
export type FactSupplier = (read: HostRead, host: TestHost) => { $class: string } | undefined;

/** Decides an effect's outcome, as the system of record would. Undefined: not yet (it stays pending). */
export type EffectDeliverer = (effect: IEffect) => { status: IEffectStatus; detail?: string } | undefined;

/** One effect delivered and its outcome sent back: the effect, the outcome request (as stamped), its requestId and the result. */
export interface Delivery {
  effect: IEffect;
  /** The instance that emitted the effect, which the outcome went to. */
  instance: string;
  status: IEffectStatus;
  detail?: string;
  requestId: string;
  request: Typed;
  result: Result;
}

/** What the host attested for one request: the principal it supplied and, for an actor, the evidence verified and refused. */
export interface RequestAttestation {
  principal: IPrincipal;
  verified: Attested['verified'];
  refused: Attested['refused'];
}

/** The requestId the host gives an effect's outcome: stable, so a redelivered outcome is deduplicated like any request. */
export const outcomeRequestId = (effectId: string): string => `outcome:${effectId}`;

export interface VectorStep {
  request: Typed | null;
  inputs: Inputs;
  expect: { result: 'Committed' | 'Rejection' | 'Fault'; body?: unknown };
}

export interface SessionVector {
  id: string;
  /** What the session shows, in words (not part of what is compared). */
  description?: string;
  semantics: string;
  /** true: recorded by a test host (reviewed before it counts); false: written by hand. */
  recorded: boolean;
  archives: string[];
  /** The agreement as given (an org.accordproject.agreement@1.0.0 Agreement, less its archives), with the hashes the engine computed. */
  agreement: AgreementRecord;
  steps: VectorStep[];
}

export interface LineageEntry {
  revision: number;
  prevStateHash: string | null;
  requestHash: string | null;
  inputsHash: string;
  stateHash: string;
}

/** The window between trigger and commit: the request's id, which attempt this is (1 first) and the result about to be committed. */
export interface CommitWindow {
  requestId: string;
  attempt: number;
  result: Result;
  host: TestHost;
}

/** How many times the host runs one request before giving up on a snapshot that keeps moving. */
export const MAX_ATTEMPTS = 3;

export interface HostOptions {
  /** Business time the agreement is made at. */
  start: string;
  trust?: TrustLayer;
  /** How effects are answered when deliverEffects() is not told otherwise. Default: every effect SUCCEEDED. */
  deliver?: EffectDeliverer;
  /** The records facts are read from (default: none). */
  records?: TestRecords;
  /** Runs when an effect is delivered SUCCEEDED, before its outcome is sent: where a test moves the records the effect changes. */
  onApplied?: (effect: IEffect, host: TestHost) => void;
  /** Runs after trigger and before the host checks the snapshot and commits (see TestHost.beforeCommit). */
  beforeCommit?: (window: CommitWindow) => void;
}

export type As = Caller | 'system';

export interface SendOptions {
  requestId?: string;
  /**
   * The instance (default the primary document's root) and revision the caller's
   * decision rests on: if that instance has moved on, the request is a
   * StaleRevision Rejection. Without it a request is never stale.
   */
  expect?: { instance?: string; revision: number };
  /** The instance a system delivery is addressed to (operator requests, timer firings). */
  instance?: string;
}

const msOf = (iso: string) => Date.parse(iso);

export class TestHost {
  readonly agreement: Agreement;
  readonly trust: TrustLayer;
  state!: IAgreementState;
  /** Every notification committed, in commit order: delivered at least once. */
  readonly outbox: INotification[] = [];
  /** Every effect delivered to the system of record, with the outcome it gave. */
  readonly delivered: { effect: IEffect; status: IEffectStatus; detail?: string }[] = [];
  readonly lineage: LineageEntry[] = [];
  readonly results: Result[] = [];
  private readonly byRequestId = new Map<string, Result>();
  private readonly attestations = new Map<string, RequestAttestation>();
  private readonly inputsById = new Map<string, Inputs>();
  private readonly stampedById = new Map<string, Typed>();
  private readonly steps: VectorStep[] = [];
  /** The systems of record, which host facts are read from. */
  readonly records: TestRecords;
  private readonly onApplied?: (effect: IEffect, host: TestHost) => void;
  private readonly suppliers = new Map<string, FactSupplier>();
  private clock: number;
  private seq = 0;
  private deliver: EffectDeliverer;
  /**
   * Called after trigger returns and before the host checks that the facts
   * the request read are still at their versions and commits: a test changes
   * a record here to show the request run again on fresh
   * facts. Not called for a Fault.
   */
  beforeCommit?: (window: CommitWindow) => void;
  /** How many times each requestId ran (more than once when the snapshot moved before commit). */
  readonly attempts = new Map<string, number>();

  private constructor(readonly spec: AgreementSpec, options: HostOptions) {
    this.agreement = loadAgreement(spec);
    this.trust = options.trust ?? new TrustLayer();
    this.clock = msOf(options.start);
    this.deliver = options.deliver ?? (() => ({ status: 'SUCCEEDED' }));
    this.records = options.records ?? new TestRecords();
    if (options.onApplied) this.onApplied = options.onApplied;
    if (options.beforeCommit) this.beforeCommit = options.beforeCommit;
  }

  /** Makes the agreement (revision 0). Throws if instantiation faults. */
  static make(spec: AgreementSpec, options: HostOptions & { suppliers?: Record<string, FactSupplier> }): { host: TestHost; result: ICommitted } {
    const host = new TestHost(spec, options);
    for (const [k, f] of Object.entries(options.suppliers ?? {})) host.supply(k, f);
    const inputs: Inputs = { principal: systemPrincipal(), now: host.now(), requestId: host.nextId('instantiate'), ...host.factsInput() };
    const result = instantiate(host.agreement, inputs);
    host.inputsById.set(inputs.requestId, inputs);
    host.steps.push({ request: null, inputs, expect: { result: isCommitted(result) ? 'Committed' : 'Fault', ...(isCommitted(result) ? { body: result.body } : {}) } });
    if (!isCommitted(result)) throw new Error(`Instantiation faulted: ${(result as { message: string }).message}`);
    host.accept(result, null, inputs);
    return { host, result };
  }

  // ── Time ──────────────────────────────────────────────────────────────

  now(): string {
    return new Date(this.clock).toISOString();
  }

  /** Moves business time on. It never goes back. */
  advance(by: { days?: number; hours?: number; minutes?: number; ms?: number }): string {
    this.clock += (by.days ?? 0) * 86_400_000 + (by.hours ?? 0) * 3_600_000 + (by.minutes ?? 0) * 60_000 + (by.ms ?? 0);
    return this.now();
  }

  /** Sets business time to an instant no earlier than now. */
  at(iso: string): string {
    const t = msOf(iso);
    if (t < this.clock) throw new Error(`Business time cannot go back from ${this.now()} to ${iso}`);
    this.clock = t;
    return this.now();
  }

  // ── Facts ─────────────────────────────────────────────────────────────

  /**
   * Registers how the host reads a fact: by read name (one template's
   * `reads` key) or by fact type, unversioned ("org.example.stock.api.StockLevel").
   * A read name wins over a fact type, and both over the host's records. A supplier that returns undefined leaves the fact out.
   */
  supply(nameOrFactType: string, supplier: FactSupplier): void {
    this.suppliers.set(nameOrFactType, supplier);
  }

  /**
   * The host facts for one request: every read in the tree no ancestor
   * provides, read once, filed by reading instance and read name. A fact
   * from the host's records carries asOf, its record's version; a supplied
   * one carries none (nothing checks it at commit).
   */
  hostFacts(): HostFactInput[] {
    const out: HostFactInput[] = [];
    for (const read of this.agreement.hostReads) {
      const supplier = this.supplierOf(read);
      const value = supplier ? supplier(read, this) : this.records.get(read.factType, read.key);
      if (!value) continue;
      const asOf = supplier ? undefined : String(this.records.versionOf(read.factType, read.key));
      out.push({ instance: read.instance, name: read.name, ...(asOf !== undefined ? { asOf } : {}), value: value as HostFactInput['value'] });
    }
    return out;
  }

  private supplierOf(read: HostRead): FactSupplier | undefined {
    return this.suppliers.get(read.name) ?? this.suppliers.get(unversioned(read.factType));
  }

  /** The facts in the inputs whose record has moved since they were read: [] if the snapshot still holds. */
  private moved(inputs: Inputs): string[] {
    return (inputs.facts ?? []).flatMap((f) => {
      const read = this.agreement.hostReads.find((r) => r.instance === f.instance && r.name === f.name);
      if (f.asOf === undefined || !read) return [];
      const now = String(this.records.versionOf(read.factType, read.key));
      return now === f.asOf ? [] : [`${f.instance}'s ${f.name} (read at ${f.asOf}, now ${now})`];
    });
  }

  private factsInput(): Pick<Inputs, 'facts'> {
    return this.agreement.hostReads.length ? { facts: this.hostFacts() } : {};
  }

  // ── Requests ──────────────────────────────────────────────────────────

  private nextId(prefix: string): string {
    return `${prefix}-${++this.seq}`;
  }

  /** The current revision of an instance. */
  revisionOf(instance = this.agreement.primary): number {
    return this.state.states[instance]!.revision;
  }

  /** The current state of an instance. */
  stateOf<S = unknown>(instance = this.agreement.primary): S {
    return this.state.states[instance]!.state as unknown as S;
  }

  private attestFor(as: As): RequestAttestation {
    if (as === 'system') return { principal: systemPrincipal() as IPrincipal, verified: [], refused: [] };
    const a = this.trust.attestWithEvidence(as);
    return { principal: a.principal as IPrincipal, verified: a.verified, refused: a.refused };
  }

  /**
   * What the host attested for a request it ran: the principal, and the
   * evidence verified (and refused) for that request alone. Undefined for a
   * requestId the host has not run. A redelivered request keeps the first
   * attestation, since nothing ran again.
   */
  attestationOf(requestId: string): RequestAttestation | undefined {
    return this.attestations.get(requestId);
  }

  /**
   * The inputs the host attested for a request it ran, by requestId: the
   * principal, business time, requestId, any expect or instance, and the host
   * facts read once for it (with their asOf). A copy; undefined for a
   * requestId the host has not run. A redelivered request ran nothing, so it
   * keeps the inputs of the run that gave its stored result.
   */
  inputsOf(requestId: string): Inputs | undefined {
    const inputs = this.inputsById.get(requestId);
    return inputs && (JSON.parse(JSON.stringify(inputs)) as Inputs);
  }

  /** The request as the host ran it ($timestamp set to business time), by requestId. */
  requestOf(requestId: string): Typed | undefined {
    return this.stampedById.get(requestId);
  }

  /**
   * Sends a request at the current business time, as an actor (attested by
   * the trust layer) or as the system. If a record a host fact was read at
   * moves before the commit, the result is discarded and the request runs
   * again with fresh facts (see the header); after MAX_ATTEMPTS it throws.
   */
  send(request: Typed, as: As, options: SendOptions = {}): Result {
    const requestId = options.requestId ?? this.nextId('req');
    const cached = this.byRequestId.get(requestId);
    if (cached) return cached;
    const instance = options.instance;
    const attested = this.attestFor(as);
    const expect = options.expect ? { instance: options.expect.instance ?? this.agreement.primary, revision: options.expect.revision } : undefined;
    const now = this.now();
    // The host overwrites $timestamp with business time and discards what the caller sent.
    const stamped = { ...plainCopy(request), $timestamp: now } as Typed;
    let inputs: Inputs;
    let result: Result;
    for (let attempt = 1; ; attempt++) {
      inputs = {
        principal: attested.principal, now, requestId,
        ...(expect ? { expect } : {}), ...(instance ? { instance } : {}), ...this.factsInput(),
      };
      result = trigger(this.agreement, this.state, stamped, inputs);
      this.attempts.set(requestId, attempt);
      if (isFault(result)) break; // nothing to commit
      this.beforeCommit?.({ requestId, attempt, result, host: this });
      const moved = this.moved(inputs);
      if (moved.length === 0) break;
      if (attempt >= MAX_ATTEMPTS) {
        throw new Error(`Request ${requestId}: the facts it read kept moving before commit (${moved.join('; ')}); gave up after ${attempt} attempts`);
      }
    }
    this.attestations.set(requestId, attested);
    this.inputsById.set(requestId, inputs);
    this.stampedById.set(requestId, stamped);
    this.steps.push({ request: stamped, inputs, expect: { result: kindOf(result), ...(kindOf(result) !== 'Fault' ? { body: (result as { body: unknown }).body } : {}) } });
    this.results.push(result);
    if (isCommitted(result)) {
      this.byRequestId.set(requestId, result);
      this.accept(result, stamped, inputs);
    } else if (isRejection(result)) {
      this.byRequestId.set(requestId, result);
    }
    return result;
  }

  /** An operator request from the system principal, to every instance that implements its operator interface, in any document, in agreement order. */
  operator(request: Typed): Result[] {
    const targets = this.agreement.order.filter((id) => implementsOperatorInterfaceOf(this.agreement.models, this.agreement.instances.get(id)!.archive, request.$class));
    if (targets.length === 0) throw new Error(`No instance implements an operator interface with ${request.$class}`);
    return targets.map((id) => this.send(request, 'system', id === this.agreement.primary ? {} : { instance: id }));
  }

  private accept(result: ICommitted, request: Typed | null, inputs: Inputs): void {
    const prev = this.state;
    this.state = result.body.state;
    this.outbox.push(...result.body.notifications);
    this.lineage.push({
      revision: result.body.state.revision,
      prevStateHash: prev ? digestOf(prev) : null,
      requestHash: request ? digestOf(request) : null,
      inputsHash: digestOf(inputs),
      stateHash: digestOf(result.body.state),
    });
  }

  // ── Effects and timers ────────────────────────────────────────────────

  /** Effects still waiting for their outcome. */
  pendingEffects(): IEffect[] {
    return this.state.pendingEffects.map((p) => p.effect);
  }

  /**
   * Delivers every pending effect and sends its outcome back, until none is
   * pending (an outcome may emit more). `decide` overrides the host's
   * deliverer for this call. Returns the outcomes' results.
   */
  deliverEffects(decide?: EffectDeliverer): Result[] {
    return this.deliverAll(decide).map((d) => d.result);
  }

  /**
   * As deliverEffects, returning each delivery: the effect, the outcome and
   * its result. Each outcome's requestId is outcome:<effectId>, so an
   * outcome sent again for the same effect is a redelivery the host
   * deduplicates.
   */
  deliverAll(decide?: EffectDeliverer): Delivery[] {
    const out: Delivery[] = [];
    for (let round = 0; round < 100; round++) {
      const pending = [...this.state.pendingEffects];
      if (pending.length === 0) return out;
      let progressed = false;
      for (const { effect, instance } of pending) {
        if (!this.state.pendingEffects.some((p) => p.effect.id === effect.id)) continue;
        const outcome = (decide ?? this.deliver)(effect);
        if (!outcome) continue;
        if (outcome.status === 'SUCCEEDED') this.onApplied?.(effect, this);
        this.delivered.push({ effect, ...outcome });
        const request = { $class: `${RT}.EffectOutcome`, effectId: effect.id, status: outcome.status, ...(outcome.detail ? { detail: outcome.detail } : {}) };
        const requestId = outcomeRequestId(effect.id);
        const result = this.send(request, 'system', { requestId });
        out.push({ effect, instance, ...outcome, requestId, request: this.requestOf(requestId) ?? request, result });
        progressed = true;
      }
      if (!progressed) return out;
    }
    throw new Error('Effects kept being emitted after 100 rounds of outcomes');
  }

  /** Fires every timer due by now, earliest first, one per occurrence (a re-armed timer that is due fires again). */
  fireDueTimers(): Result[] {
    const out: Result[] = [];
    for (let i = 0; i < 10_000; i++) {
      const due = [...this.state.timers]
        .filter((t) => msOf(t.timer.at) <= this.clock)
        .sort((a, b) => msOf(a.timer.at) - msOf(b.timer.at) || this.agreement.order.indexOf(a.instance) - this.agreement.order.indexOf(b.instance));
      const next = due[0];
      if (!next) return out;
      out.push(this.send(next.timer.request as unknown as Typed, 'system', { instance: next.instance }));
    }
    throw new Error('Timers kept firing');
  }

  // ── Recording ─────────────────────────────────────────────────────────

  /**
   * The session so far, as an end-to-end vector (step 0 is instantiation):
   * every request the engine ran, with the inputs the host attested and the
   * result it gave (the full semantic body; a Fault's result only). A
   * request the host answered from its requestId cache ran nothing, so it
   * is not a step. The archives are named by hash; scripts/conformance.ts
   * stores them under conformance/archives/<hash>/.
   */
  session(id: string, description?: string): SessionVector {
    return JSON.parse(canonicalJson({
      id, ...(description ? { description } : {}), semantics: SEMANTICS_VERSION, recorded: true,
      archives: [...this.agreement.archives.keys()].sort(),
      agreement: this.agreement.record,
      steps: this.steps,
    })) as SessionVector;
  }
}

function kindOf(r: Result): 'Committed' | 'Rejection' | 'Fault' {
  return isCommitted(r) ? 'Committed' : isRejection(r) ? 'Rejection' : 'Fault';
}

export type { IRejection };
