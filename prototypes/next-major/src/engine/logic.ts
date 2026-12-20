/**
 * defineLogic: logic is defined by type.
 *
 *   defineLogic<Self>()
 *     .init((self) => …)
 *     .on(RequestType, (request, self) => response)
 *     .onOutcome(EffectType, (outcome, self) => …)
 *     .provide(FactType, (self) => fact)
 *
 * Handlers are synchronous. Dispatch is by the request's exact $class: a
 * handler registered for a supertype, or for the same type in another
 * version of its namespace, does not answer it. The engine checks at load time that every interface
 * member the template implements, and every effect type its model
 * declares, has a handler, and that every fact type of every fact
 * interface it implements has a provider.
 */
import { type AnyFactory, type FactoryType, type Typed } from './factories.js';
import type { IEffectOutcome } from '../generated/types.js';
import type { ProviderSelf, Self } from './self.js';

export type RequestHandler<S> = (request: any, self: S) => Typed;
export type OutcomeHandler<S> = (outcome: IEffectOutcome, self: S, effect: any) => void | Typed;
export type InitHandler<S> = (self: S) => void;
export type FactProvider = (self: ProviderSelf<any, any, any>) => Typed;

/** The read-only self a provider gets, from a template's Self type. */
export type ProviderSelfOf<S> = S extends Self<infer D, infer St, any, infer F> ? ProviderSelf<D, St, F> : ProviderSelf<unknown, unknown, Record<never, never>>;

const LOGIC = Symbol.for('accordproject.template-engine.logic');

export class Logic<S> {
  readonly [LOGIC] = true;

  private constructor(
    readonly initFn: InitHandler<S> | undefined,
    readonly handlers: ReadonlyMap<string, RequestHandler<S>>,
    readonly outcomes: ReadonlyMap<string, OutcomeHandler<S>>,
    readonly providers: ReadonlyMap<string, FactProvider> = new Map(),
  ) {}

  static empty<S>(): Logic<S> {
    return new Logic<S>(undefined, new Map(), new Map(), new Map());
  }

  /** Runs when the agreement is made: sets the first state (every instance has state), and may emit, notify and set timers. */
  init(fn: InitHandler<S>): Logic<S> {
    if (this.initFn) throw new Error('init is already defined');
    return new Logic<S>(fn, this.handlers, this.outcomes, this.providers);
  }

  /** The handler for exactly one request type. Returns a response; declines by returning a Declined subtype. */
  on<F extends AnyFactory, R extends Typed>(type: F, handler: (request: FactoryType<F>, self: S) => R): Logic<S> {
    if (this.handlers.has(type.$class)) throw new Error(`A handler for ${type.$class} is already registered`);
    const next = new Map(this.handlers);
    next.set(type.$class, handler as RequestHandler<S>);
    return new Logic<S>(this.initFn, next, this.outcomes, this.providers);
  }

  /** The handler for the outcome of one effect type (and its subtypes). It never declines: a decline here is a Fault. */
  onOutcome<F extends AnyFactory>(type: F, handler: (outcome: IEffectOutcome, self: S, effect: FactoryType<F>) => void): Logic<S> {
    if (this.outcomes.has(type.$class)) throw new Error(`An outcome handler for ${type.$class} is already registered`);
    const next = new Map(this.outcomes);
    next.set(type.$class, handler as OutcomeHandler<S>);
    return new Logic<S>(this.initFn, this.handlers, next, this.providers);
  }

  /**
   * Provides a fact to the clauses below this instance: a pure function of
   * its own data and working state (inside the current savepoint), the
   * business time and its own facts. The template lists the fact's
   * interface in `implements`; a clause reads the fact through `reads` and
   * `self.facts`. The provider's self can change nothing: no setState,
   * emit, notify, timers, draft or clause handles. A provider that throws,
   * or returns a value its fact type rejects, is a Fault.
   */
  provide<F extends AnyFactory>(type: F, provider: (self: ProviderSelfOf<S>) => FactoryType<F>): Logic<S> {
    if (this.providers.has(type.$class)) throw new Error(`A provider for ${type.$class} is already registered`);
    const next = new Map(this.providers);
    next.set(type.$class, provider as unknown as FactProvider);
    return new Logic<S>(this.initFn, this.handlers, this.outcomes, next);
  }
}

export function defineLogic<S>(): Logic<S> {
  return Logic.empty<S>();
}

export function isLogic(value: unknown): value is Logic<any> {
  return !!value && typeof value === 'object' && (value as Record<symbol, unknown>)[LOGIC] === true;
}
