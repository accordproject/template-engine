/**
 * `self`: what a handler sees of its own instance, and the operations it
 * may call. Everything is read-only; the state is deep-frozen, so a stray
 * write throws (a Fault) instead of silently changing anything.
 *
 *   agreementId, instanceId                     the agreement's id, and this instance's slot path
 *   data, principal, now, requestId, revision   read-only
 *   termsHash                                   the terms version: hash of the drafted text and the data
 *   agreementTermsHash                          the agreement's terms version: every document's, by id
 *   facts.<name>                                each fact the manifest's `reads` declares
 *   state                                       deep-frozen; replaced whole with setState
 *   setState, emit, notify, setTimer, cancelTimer, draft
 *   clauses.<slot>                              data and trigger, never state
 *   documents.<name>                            another document: data, and trigger if it has logic
 */
import type { Typed } from './factories.js';
import type { IEffect, INotification, IPrincipal, ITemplateReference, ITimerFiring } from '../generated/types.js';

/** An interface's API, as codegen emits it: request type → what it answers (responses and declines). */
export type ApiShape = Record<string, { request: Typed; response: Typed }>;

/** The requests an API takes. */
export type RequestOf<A> = A extends ApiShape ? A[keyof A]['request'] : never;

/** What a request gets back: the responses of every member whose request type it is. */
export type ResponseFor<A, R> = A extends ApiShape ? { [K in keyof A]: R extends A[K]['request'] ? A[K]['response'] : never }[keyof A] : never;

/**
 * A composed clause, as its parent sees it: its data, and trigger. Never
 * its state: a parent learns what a clause decided from its response. A
 * Declined response comes back as a value, with the clause's writes
 * discarded; a Fault in the clause faults the whole request.
 */
export interface ClauseHandle<D = unknown, A = never> {
  readonly instanceId: string;
  readonly data: Readonly<D>;
  trigger<R extends RequestOf<A>>(request: R): ResponseFor<A, R>;
}

/**
 * Another document of the agreement, as a template that declares it in its
 * manifest's `documents` sees it: its id and its root's data. A document
 * whose template has logic also has trigger, through the interface (or
 * template) the declaration names, under a clause call's rules: a savepoint
 * inside the request, a Declined back as a value with the callee's writes
 * discarded, a Fault faulting the whole request. Never its state.
 */
export interface TextDocumentHandle<D = unknown> {
  readonly documentId: string;
  readonly data: Readonly<D>;
}

export interface DocumentHandle<D = unknown, A = never> extends TextDocumentHandle<D> {
  trigger<R extends RequestOf<A>>(request: R): ResponseFor<A, R>;
}

/** Drafted text and its hash (SHA-256 over the canonical markdown text). */
export interface Drafted {
  readonly text: string;
  readonly hash: string;
}

/**
 * What a fact provider sees of its own instance: read-only data, its
 * working state (inside the current savepoint), business time and its own
 * facts (which resolve only upwards). Nothing it can change.
 */
export interface ProviderSelf<D, S, F extends object = Record<never, never>> {
  readonly instanceId: string;
  readonly data: Readonly<D>;
  readonly state: Readonly<S>;
  readonly now: string;
  readonly facts: Readonly<F>;
}

/**
 * The template's own facts: read name → fact type, as codegen emits it for
 * each template from its manifest's `reads` (e.g. BusinessInstantAccessFacts).
 * An optional read is `T | undefined`.
 */
export type FactsShape = Record<string, unknown>;

/**
 * The template's other documents: reference name → handle, as codegen emits
 * it for each template from its manifest's `documents` (e.g.
 * CopyrightLicenseAgreementPocDocuments). An optional reference is
 * `Handle | undefined`.
 */
export type DocumentsShape = Record<string, unknown>;

export interface Self<D, S, C extends object = Record<never, never>, F extends object = Record<never, never>, Dc extends object = Record<never, never>> {
  /** The agreement's id, for a record that travels without the agreement (an AgreementReference). */
  readonly agreementId: string;
  /** This instance's slot path, e.g. "terms/late-payment". */
  readonly instanceId: string;
  readonly data: Readonly<D>;
  /** Who is calling, as the host attests it: SystemPrincipal or ActorPrincipal. */
  readonly principal: IPrincipal;
  /** Business time, an ISO 8601 UTC instant. */
  readonly now: string;
  readonly requestId: string;
  /** This instance's revision before this request (in init, -1: init commits revision 0). */
  readonly revision: number;
  /**
   * The terms version: SHA-256 over canonical JSON of {textHash, data}, the
   * hash of the instance's drafted text (its clauses drafted in place) and
   * its canonical data. It changes only when the terms are amended (the
   * data, so the text), never on another commit or a re-pin that keeps the
   * text (a logic-only fix), so a digest that binds it survives both and is
   * voided by an amendment.
   */
  readonly termsHash: string;
  /**
   * The agreement's terms version: SHA-256 over canonical JSON of each
   * document's terms version (its root's termsHash) by document id. A
   * party's acceptance of the whole agreement binds it, so a change to the
   * text or data of any document voids it; a re-pin that keeps every text
   * and every data keeps it. Drafted when first read.
   */
  readonly agreementTermsHash: string;
  /**
   * The facts this template's manifest reads, each read when accessed: from
   * the nearest ancestor that provides it, else from the host's inputs. A
   * required fact that is missing, or a provider that throws, is a Fault.
   * Logic decides on them as if nothing else happens: it never sees a
   * fact's version, and keeping the snapshot true to the commit is the
   * host's concurrency control.
   */
  readonly facts: Readonly<F>;
  /** The current state, deep-frozen. */
  readonly state: Readonly<S>;
  readonly clauses: Readonly<C>;
  /** The other documents this template's manifest declares (`documents`), by reference name. */
  readonly documents: Readonly<Dc>;
  /** Replaces the state whole. Validated against the template's StateData type; committed only if the handler does not decline. */
  setState(next: S): void;
  /** Emits an effect, pending until its outcome. Returns its id, to match the outcome. */
  emit(effect: IEffect): string;
  /** Sends a notification to observers. Nothing comes back. */
  notify(notification: INotification): void;
  /** Sets (or replaces) a timer of this instance. The engine sets the request's timerId and dueAt. */
  setTimer(id: string, at: string, request: ITimerFiring): void;
  cancelTimer(id: string): void;
  /** Drafts this instance's own text (no arguments), or another template's text from data. Synchronous. */
  draft(template?: ITemplateReference, data?: Typed): Drafted;
}

export type AnySelf = Self<any, any, any, any, any>;

export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}
