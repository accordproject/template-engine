/**
 * Type factories: every value logic makes is made with its type's factory
 * (`Type.create({...})`), so logic never writes a $class string, and
 * recognised with `Type.is(value)`, which follows the model's supertypes.
 * The factories are generated from the models into src/generated/types.ts
 * (npm run compile), with the supertype table they need, so recognising a
 * value needs no model at run time.
 *
 * Fields the engine sets are never required: `$timestamp` (business time),
 * `Emitted`'s `id`, `revision` and `ordinal`, and a `TimerFiring`'s
 * `timerId` and `dueAt` (from setTimer).
 */

export interface Typed {
  $class: string;
}

/** fqn → its supertype's fqn (null for a root type). Filled by the generated module and by loaded archives. */
const SUPERTYPES = new Map<string, string | null>();

export function registerSupertypes(table: Readonly<Record<string, string | null>>): void {
  for (const [k, v] of Object.entries(table)) SUPERTYPES.set(k, v);
}

/** The type and its supertypes, nearest first, as far as they are registered. */
export function lineageOf(fqn: string): string[] {
  const out: string[] = [];
  let current: string | null | undefined = fqn;
  while (current && out.length < 64) {
    out.push(current);
    current = SUPERTYPES.get(current);
  }
  return out;
}

export function isA(cls: string, fqn: string): boolean {
  if (cls === fqn) return true;
  return lineageOf(cls).includes(fqn);
}

/** What create() takes: every field but $class and the engine's, which are optional. */
export type CreateFields<T, O extends PropertyKey = never> =
  Omit<T, '$class' | '$timestamp' | O> & Partial<Pick<T, Extract<O, keyof T>>>;

/** A factory for an abstract type: it can recognise values, not make them. */
export interface AbstractFactory<T extends Typed> {
  readonly $class: string;
  readonly abstract: true;
  /** True if the value is this type or any subtype of it. */
  is(value: unknown): value is T;
}

export interface TypeFactory<T extends Typed, O extends PropertyKey = never> {
  readonly $class: T['$class'];
  readonly abstract: false;
  /** Fills in $class. Every required field must be given, except those the engine sets. */
  create(fields: CreateFields<T, O>): T;
  /** True if the value is this type or any subtype of it. */
  is(value: unknown): value is T;
}

/** A factory of any kind; also the key a handler is registered under. */
export type AnyFactory = AbstractFactory<any> | TypeFactory<any, any>;
export type FactoryType<F> = F extends AbstractFactory<infer T> ? T : F extends TypeFactory<infer T, any> ? T : never;

function isOf(fqn: string) {
  return (value: unknown): boolean => {
    const c = (value as Typed | undefined)?.$class;
    return typeof c === 'string' && isA(c, fqn);
  };
}

export function abstractType<T extends Typed>(fqn: string): AbstractFactory<T> {
  return Object.freeze({ $class: fqn, abstract: true as const, is: isOf(fqn) as (v: unknown) => v is T });
}

export function conceptType<T extends Typed, O extends PropertyKey = never>(fqn: T['$class']): TypeFactory<T, O> {
  return Object.freeze({
    $class: fqn,
    abstract: false as const,
    create: (fields: CreateFields<T, O>) => {
      const { $timestamp: _stamp, ...rest } = fields as Record<string, unknown>;
      return { ...rest, $class: fqn } as unknown as T;
    },
    is: isOf(fqn) as (v: unknown) => v is T,
  });
}
