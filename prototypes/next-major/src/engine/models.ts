/**
 * Concerto models: one ModelManager over a set of .cto files, for
 * validation, type lineage and typed walks of values.
 *
 * The base set is the shared models (models/, less models/retired/) and the
 * interface namespaces (interfaces/); an agreement adds each archive's own
 * model files. Codegen loads all of them, the templates' models included.
 *
 * Interface metadata is read from the metamodel, never from a sidecar: each
 * member (a non-abstract transaction extending Request) carries @Returns,
 * @Declines and @Emits, decorators the runtime namespace declares, and an
 * operator member extends OperatorRequest. Concerto validates each
 * decorator argument as a declared type assignable to the decorator's
 * property type (decoratorValidation.invalidDecorator), so what the engine
 * reads here is already type-checked. Every decorator a model uses must be
 * declared (decoratorValidation.missingDecorator), so a misspelt one is a
 * load error, not a silently ignored annotation.
 *
 * A fact type names its key field with the runtime's @FactKey (factKey).
 */
import { ModelManager, Factory, Serializer } from '@accordproject/concerto-core';
import { globSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256Hex } from './canonical.js';

export const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));

export function repoPath(...parts: string[]): string {
  return join(REPO_ROOT, ...parts);
}

export function repoRelative(p: string): string {
  return relative(REPO_ROOT, p);
}

/** Concerto's ClassDeclaration, typed as far as this engine uses it. */
export interface Declaration {
  getFullyQualifiedName(): string;
  getName(): string;
  getNamespace(): string;
  isAbstract(): boolean;
  isEnum(): boolean;
  isConcept(): boolean;
  isTransaction(): boolean;
  isEvent(): boolean;
  isMapDeclaration(): boolean;
  isScalarDeclaration?(): boolean;
  getSuperType(): string | null;
  getIdentifierFieldName(): string | null;
  getProperties(): Property[];
  getOwnProperties(): Property[];
  getKey(): { getType(): string };
  getValue(): { getType(): string };
  getModelFile(): { getFullyQualifiedTypeName(name: string): string };
  getDecorators(): { getName(): string; getArguments(): unknown[] }[];
}

export interface Property {
  getName(): string;
  getType(): string;
  getFullyQualifiedTypeName(): string;
  isPrimitive(): boolean;
  /** Concerto's Field only: the type is a declared scalar. */
  isTypeScalar?(): boolean;
  getScalarField?(): { getType(): string };
  getDefaultValue?(): unknown;
  isArray(): boolean;
  isOptional(): boolean;
  constructor: { name: string };
  getDecorator(name: string): { getArguments(): unknown[] } | null;
}

/** The primitive a property holds, directly or through a scalar (BigInteger is a String); undefined for any other type. */
export function primitiveType(p: Property): string | undefined {
  if (p.isPrimitive()) return p.getType();
  return p.isTypeScalar?.() ? p.getScalarField!().getType() : undefined;
}

const isScalar = (d: Declaration): boolean => d.isScalarDeclaration?.() === true;

export interface ModelFileSource {
  path: string;
  cto: string;
}

export class ModelValidationError extends Error {}

export const RUNTIME_NS = 'org.accordproject.runtime@1.0.0';
export const TEMPLATE_NS = 'org.accordproject.template@1.0.0';
export const TEMPLATEDATA_NS = 'org.accordproject.templatedata@1.0.0';
export const T = {
  Request: `${RUNTIME_NS}.Request`,
  Response: `${RUNTIME_NS}.Response`,
  Declined: `${RUNTIME_NS}.Declined`,
  Emitted: `${RUNTIME_NS}.Emitted`,
  Effect: `${RUNTIME_NS}.Effect`,
  Notification: `${RUNTIME_NS}.Notification`,
  EffectOutcome: `${RUNTIME_NS}.EffectOutcome`,
  TimerFiring: `${RUNTIME_NS}.TimerFiring`,
  SystemPrincipal: `${RUNTIME_NS}.SystemPrincipal`,
  ActorPrincipal: `${RUNTIME_NS}.ActorPrincipal`,
  Principal: `${RUNTIME_NS}.Principal`,
  TemplateReference: `${TEMPLATE_NS}.TemplateReference`,
  OperatorRequest: `${RUNTIME_NS}.OperatorRequest`,
  Fact: `${RUNTIME_NS}.Fact`,
  Returns: `${RUNTIME_NS}.Returns`,
  Declines: `${RUNTIME_NS}.Declines`,
  Emits: `${RUNTIME_NS}.Emits`,
  FactKey: `${RUNTIME_NS}.FactKey`,
  Decorator: 'concerto.decorator@1.0.0.Decorator',
  TemplateData: `${TEMPLATEDATA_NS}.TemplateData`,
  StateData: `${TEMPLATEDATA_NS}.StateData`,
  PartyRef: 'org.accordproject.party@1.0.0.PartyRef',
  Agreement: 'org.accordproject.agreement@1.0.0.Agreement',
  AgreementDocument: 'org.accordproject.agreement@1.0.0.AgreementDocument',
  Clause: 'org.accordproject.agreement@1.0.0.Clause',
} as const;

/** "org.example@1.2.0.Thing" → { namespace: "org.example@1.2.0", name: "Thing" } */
export function splitFqn(fqn: string): { namespace: string; name: string } {
  const i = fqn.lastIndexOf('.');
  return { namespace: fqn.slice(0, i), name: fqn.slice(i + 1) };
}

/** "org.example@1.2.0" → { name: "org.example", version: "1.2.0" } */
export function splitNamespace(ns: string): { name: string; version: string } {
  const i = ns.indexOf('@');
  return i < 0 ? { name: ns, version: '' } : { name: ns.slice(0, i), version: ns.slice(i + 1) };
}

export class Models {
  readonly manager: ModelManager;
  private readonly serializer: Serializer;
  private readonly superCache = new Map<string, string[]>();
  readonly files: readonly ModelFileSource[];

  constructor(files: readonly ModelFileSource[]) {
    this.files = files;
    // invalidDecorator: a declared decorator (@Returns, @Declines, @Emits) is checked, each argument a declared type
    // assignable to its property's type. missingDecorator: a decorator no model declares (or the file does not import)
    // is a load error, so @Parametr or a forgotten import fails here.
    this.manager = new ModelManager({ strict: true, decoratorValidation: { invalidDecorator: 'error', missingDecorator: 'error' } } as ConstructorParameters<typeof ModelManager>[0]);
    for (const f of files) this.manager.addCTOModel(f.cto, f.path, true);
    this.manager.validateModelFiles();
    this.serializer = new Serializer(new Factory(this.manager), this.manager);
  }

  has(fqn: string): boolean {
    try {
      return !!this.manager.getType(fqn);
    } catch {
      return false;
    }
  }

  declaration(fqn: string): Declaration {
    return this.manager.getType(fqn) as unknown as Declaration;
  }

  /** Every declared type, less scalars, which are only names for primitives. */
  declarations(): Declaration[] {
    return this.manager
      .getModelFiles()
      .filter((f) => !f.getNamespace().startsWith('concerto@') && !f.getNamespace().startsWith('concerto.'))
      .flatMap((f) => f.getAllDeclarations() as unknown as Declaration[])
      .filter((d) => !isScalar(d));
  }

  /** The types one namespace declares, less scalars. */
  namespaceDeclarations(ns: string): Declaration[] {
    const file = this.manager.getModelFile(ns);
    if (!file) throw new ModelValidationError(`No namespace ${ns} is loaded`);
    return (file.getAllDeclarations() as unknown as Declaration[]).filter((d) => !isScalar(d));
  }

  /** Every loaded namespace (name@version), the system ones excluded. */
  namespaces(): string[] {
    return this.manager.getModelFiles().map((f) => f.getNamespace()).filter((ns) => !ns.startsWith('concerto@') && !ns.startsWith('concerto.'));
  }

  hasNamespace(ns: string): boolean {
    return !!this.manager.getModelFile(ns);
  }

  /** The type and all its supertypes, nearest first. */
  lineage(fqn: string): string[] {
    let cached = this.superCache.get(fqn);
    if (!cached) {
      cached = [];
      let current: string | null = fqn;
      while (current) {
        cached.push(current);
        const decl: Declaration = this.declaration(current);
        current = decl.getSuperType();
      }
      this.superCache.set(fqn, cached);
    }
    return cached;
  }

  isA(fqn: string, superFqn: string): boolean {
    try {
      return this.lineage(fqn).includes(superFqn);
    } catch {
      return false;
    }
  }

  /** Validates a JSON value against its $class; optionally requires it to be a given type. */
  validate(value: unknown, expected?: string, what = 'value'): void {
    const v = value as { $class?: unknown };
    if (!v || typeof v !== 'object' || typeof v.$class !== 'string') {
      throw new ModelValidationError(`${what} has no $class`);
    }
    if (!this.has(v.$class)) throw new ModelValidationError(`${what} is a ${v.$class}, which no loaded model declares`);
    if (expected && !this.isA(v.$class, expected)) {
      throw new ModelValidationError(`${what} is a ${v.$class}, not a ${expected}`);
    }
    try {
      this.serializer.fromJSON(value as Record<string, unknown>);
    } catch (e) {
      throw new ModelValidationError(`${what} (${v.$class}) is invalid: ${(e as Error).message}`);
    }
    const missing = this.missingDefault(value);
    if (missing) throw new ModelValidationError(`${what} (${v.$class}) is invalid: ${missing}`);
  }

  /**
   * A field with a default must still be written out. Concerto accepts a
   * value that leaves it out, so without this one value would have two
   * canonical forms, and two hashes.
   */
  private missingDefault(value: unknown): string | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const o = value as Record<string, unknown>;
    if (typeof o.$class === 'string') {
      for (const p of this.declaration(o.$class).getProperties()) {
        const d = p.getDefaultValue?.();
        if (o[p.getName()] === undefined && !p.isOptional() && d !== undefined && d !== null) return `${o.$class} leaves out ${p.getName()}; write its default, ${JSON.stringify(d)}, out`;
      }
    }
    for (const x of Object.values(o)) {
      const found = this.missingDefault(x);
      if (found) return found;
    }
    return undefined;
  }

  /**
   * Fills in $class for every nested value whose field type is a concrete
   * concept, so JSON data files stay free of $class strings. A value of an
   * abstract type must carry its own.
   */
  withClasses<T>(fqn: string, plain: unknown): T {
    const decl = this.declaration(fqn);
    if (decl.isMapDeclaration()) {
      const valueType = decl.getModelFile().getFullyQualifiedTypeName(decl.getValue().getType());
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(plain as Record<string, unknown>)) out[k] = this.typedValue(valueType, v);
      return out as T;
    }
    const src = plain as Record<string, unknown>;
    const actual = typeof src.$class === 'string' ? src.$class : fqn;
    const actualDecl = this.declaration(actual);
    if (actualDecl.isAbstract()) throw new ModelValidationError(`${fqn} is abstract: the value must give its $class`);
    const out: Record<string, unknown> = { $class: actual };
    for (const [k, v] of Object.entries(src)) {
      if (k === '$class') continue;
      const prop = actualDecl.getProperties().find((p) => p.getName() === k);
      if (!prop || primitiveType(prop) !== undefined || prop.constructor.name.includes('Relationship')) {
        out[k] = v;
        continue;
      }
      const t = prop.getFullyQualifiedTypeName();
      out[k] = prop.isArray() ? (v as unknown[]).map((x) => this.typedValue(t, x)) : this.typedValue(t, v);
    }
    return out as T;
  }

  private typedValue(fqn: string, v: unknown): unknown {
    if (v === null || typeof v !== 'object') return v;
    const decl = this.declaration(fqn);
    if (decl.isEnum()) return v;
    return this.withClasses(fqn, v);
  }

  /**
   * Walks a value by its model, calling `onDateTime` for every DateTime
   * field and replacing it with what it returns. Used by drafting to write
   * date-times in the drafting offset.
   */
  mapDateTimes<T>(value: T, onDateTime: (iso: string) => string): T {
    const walk = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(walk);
      if (!v || typeof v !== 'object') return v;
      const o = v as Record<string, unknown>;
      const cls = typeof o.$class === 'string' && this.has(o.$class) ? this.declaration(o.$class) : undefined;
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(o)) {
        const prop = cls?.getProperties().find((p) => p.getName() === k);
        if (prop && primitiveType(prop) === 'DateTime') {
          out[k] = Array.isArray(x) ? x.map((s) => onDateTime(s as string)) : typeof x === 'string' ? onDateTime(x) : x;
        } else out[k] = walk(x);
      }
      return out;
    };
    return walk(value) as T;
  }

  /** Is this a decorator declaration (a concept extending concerto.decorator@1.0.0.Decorator)? Codegen skips them. */
  isDecorator(fqn: string): boolean {
    let current: string | null = fqn;
    for (let i = 0; current && i < 64; i++) {
      if (current === T.Decorator) return true;
      try {
        current = this.declaration(current).getSuperType();
      } catch {
        return false;
      }
    }
    return false;
  }

  /** Is this a fact type (a concept extending runtime Fact)? */
  isFact(fqn: string): boolean {
    return this.isA(fqn, T.Fact);
  }

  private readonly keyCache = new Map<string, string | null>();

  /**
   * The field a fact type names its record by (@FactKey, the runtime's), or
   * undefined if it is not keyed. At most one field carries it.
   */
  factKey(fqn: string): string | undefined {
    let key = this.keyCache.get(fqn);
    if (key === undefined) {
      const decl = this.declaration(fqn);
      const mf = decl.getModelFile();
      const keyed = decl.getProperties().filter((p) => {
        const d = (p as unknown as { getDecorators?(): { getName(): string }[] }).getDecorators?.() ?? [];
        return d.some((x) => {
          if (x.getName() !== 'FactKey') return false;
          // The fact type's own file resolves the decorator; an inherited property is declared in its supertype's file.
          const owner = (p as unknown as { getParent?(): Declaration }).getParent?.()?.getModelFile() ?? mf;
          let resolved: string | null = null;
          try {
            resolved = owner.getFullyQualifiedTypeName('FactKey');
          } catch {
            resolved = null;
          }
          if (resolved !== T.FactKey) throw new ModelValidationError(`${fqn}.${p.getName()} carries @FactKey, which is not ${T.FactKey}: import it from the runtime namespace`);
          return true;
        });
      });
      if (keyed.length > 1) throw new ModelValidationError(`${fqn} has ${keyed.length} @FactKey fields (${keyed.map((p) => p.getName()).join(', ')}); a fact names its record by one`);
      const k = keyed[0];
      if (k && !(['String', 'Integer', 'Long'].includes(primitiveType(k) ?? '') && !k.isArray() && !k.isOptional())) {
        throw new ModelValidationError(`${fqn}.${k.getName()} carries @FactKey but is not a required String, Integer or Long`);
      }
      key = k ? k.getName() : null;
      this.keyCache.set(fqn, key);
    }
    return key ?? undefined;
  }

  /** The concrete fact types a namespace declares (a fact interface has some). */
  factTypes(ns: string): Declaration[] {
    return this.namespaceDeclarations(ns).filter((d) => d.isConcept() && !d.isAbstract() && this.isFact(d.getFullyQualifiedName()));
  }

  /** The members of a namespace: its non-abstract transactions that extend Request. */
  members(ns: string): Declaration[] {
    return this.namespaceDeclarations(ns).filter((d) => d.isTransaction() && !d.isAbstract() && this.isA(d.getFullyQualifiedName(), T.Request));
  }

  private readonly memberCache = new Map<string, MemberSpec | null>();

  /**
   * What a request type says of itself through its decorators: what it
   * returns, declines and emits, and whether it is an operator request.
   * Undefined when it carries none of @Returns, @Declines or @Emits (a root
   * template's undecorated own request, or a timer firing). The decorators
   * must be the runtime's (imported from org.accordproject.runtime@1.0.0).
   */
  member(fqn: string): MemberSpec | undefined {
    let spec = this.memberCache.get(fqn);
    if (spec === undefined) {
      const decl = this.declaration(fqn);
      const mf = decl.getModelFile();
      const wanted: Record<string, keyof Pick<MemberSpec, 'returns' | 'declines' | 'emits'>> = { [T.Returns]: 'returns', [T.Declines]: 'declines', [T.Emits]: 'emits' };
      const found: Partial<Record<'returns' | 'declines' | 'emits', string>> = {};
      for (const d of decl.getDecorators?.() ?? []) {
        let dfqn: string | null = null;
        try {
          dfqn = mf.getFullyQualifiedTypeName(d.getName()) ?? null;
        } catch {
          dfqn = null;
        }
        if (!dfqn || !(dfqn in wanted)) {
          if (['Returns', 'Declines', 'Emits'].includes(d.getName())) {
            throw new ModelValidationError(`${fqn} carries @${d.getName()}, which is not ${RUNTIME_NS}.${d.getName()}: import it from the runtime namespace`);
          }
          continue;
        }
        const key = wanted[dfqn]!;
        if (found[key]) throw new ModelValidationError(`${fqn} carries @${d.getName()} twice`);
        const args = d.getArguments();
        const id = args[0] as { type?: string; name?: string; array?: boolean } | undefined;
        if (args.length !== 1 || id?.type !== 'Identifier' || typeof id.name !== 'string' || id.array) {
          throw new ModelValidationError(`@${d.getName()} on ${fqn} takes exactly one type name (an abstract type stands for several)`);
        }
        const t = mf.getFullyQualifiedTypeName(id.name);
        if (!t) throw new ModelValidationError(`@${d.getName()} on ${fqn} names ${id.name}, which is not declared or imported`);
        found[key] = t;
      }
      const decorated = Object.keys(found).length > 0;
      spec = decorated
        ? {
          request: fqn,
          ...(found.returns ? { returns: found.returns } : {}),
          ...(found.declines ? { declines: found.declines } : {}),
          ...(found.emits ? { emits: found.emits } : {}),
          operator: this.isA(fqn, T.OperatorRequest),
        }
        : null;
      this.memberCache.set(fqn, spec);
    }
    return spec ?? undefined;
  }

  /**
   * An interface namespace as one description: what each member's
   * decorators say, and
   * whether it is an operator member. Every member must carry @Returns.
   */
  interfaceSpec(ns: string): InterfaceSpec {
    const members: InterfaceSpec['members'] = {};
    for (const d of this.members(ns)) {
      const fqn = d.getFullyQualifiedName();
      const spec = this.member(fqn);
      if (!spec?.returns) throw new ModelValidationError(`${fqn} is a member of interface ${ns} but carries no @Returns`);
      const { request: _, ...says } = spec;
      members[d.getName()] = { ...says, returns: spec.returns };
    }
    const all = Object.values(members);
    return { namespace: ns, operator: all.length > 0 && all.every((m) => m.operator), members, facts: this.factTypes(ns).map((d) => d.getFullyQualifiedName()) };
  }

  /** The type of the property at a dotted path from a type, or undefined. */
  propertyAt(fqn: string, path: readonly string[]): Property | undefined {
    let decl: Declaration | undefined = this.has(fqn) ? this.declaration(fqn) : undefined;
    let prop: Property | undefined;
    for (const name of path) {
      if (!decl) return undefined;
      prop = decl.getProperties().find((p) => p.getName() === name);
      if (!prop) return undefined;
      decl = primitiveType(prop) !== undefined ? undefined : this.has(prop.getFullyQualifiedTypeName()) ? this.declaration(prop.getFullyQualifiedTypeName()) : undefined;
    }
    return prop;
  }
}

/** The shared model files: models/ (not models/retired/) and interfaces/. */
export function baseModelFiles(root = REPO_ROOT): ModelFileSource[] {
  const paths = [
    ...globSync('models/**/*.cto', { cwd: root }).filter((p) => !p.split(/[\\/]/).includes('retired')),
    ...globSync('interfaces/*.cto', { cwd: root }),
  ].sort();
  return paths.map((p) => ({ path: p, cto: readFileSync(join(root, p), 'utf8') }));
}

/** Every model file in the repository, the templates' own included (codegen). */
export function repoModelFiles(root = REPO_ROOT): ModelFileSource[] {
  const templates = globSync('templates/*/model/*.cto', { cwd: root }).sort();
  return [...baseModelFiles(root), ...templates.map((p) => ({ path: p, cto: readFileSync(join(root, p), 'utf8') }))];
}

/** What a request type's decorators say (Models.member). */
export interface MemberSpec {
  request: string;
  /** @Returns, as a fully qualified type; absent when the request carries @Declines or @Emits only. */
  returns?: string;
  /** @Declines (an abstract type stands for several); absent: never declines. */
  declines?: string;
  /** @Emits (an abstract type stands for several); absent: emits no notification. */
  emits?: string;
  /** Extends OperatorRequest: the host sends it on its own calendar. */
  operator: boolean;
}

/** An interface namespace, read from its decorators (Models.interfaceSpec). */
export interface InterfaceSpec {
  namespace: string;
  /** Every member is an operator request. */
  operator: boolean;
  /** By simple name: what each member's decorators say, as fully qualified types. */
  members: Record<string, Omit<MemberSpec, 'request' | 'returns'> & { returns: string }>;
  /** The fact types it declares (a fact interface has facts and no members). */
  facts: string[];
}

/** Every interface namespace under interfaces/, by exact namespace (name@version), read from the metamodel. */
export function interfaceSpecs(m: Models = models()): ReadonlyMap<string, InterfaceSpec> {
  const out = new Map<string, InterfaceSpec>();
  for (const f of m.files.filter((x) => x.path.startsWith('interfaces/'))) {
    const ns = /^\s*namespace\s+(\S+)/m.exec(f.cto)?.[1];
    if (ns) out.set(ns, m.interfaceSpec(ns));
  }
  return out;
}

const cache = new Map<string, Models>();

/** One Models per distinct set of files (by content), so agreements over the same archives share it. */
export function modelsFor(files: readonly ModelFileSource[]): Models {
  const byNs = new Map<string, ModelFileSource>();
  for (const f of files) byNs.set(f.cto, f);
  const unique = [...byNs.values()].sort((a, b) => a.path.localeCompare(b.path));
  const key = sha256Hex(unique.map((f) => sha256Hex(f.cto)).join(','));
  let m = cache.get(key);
  if (!m) {
    m = new Models(unique);
    cache.set(key, m);
  }
  return m;
}

/** Every model in the repository, loaded once. */
export function models(): Models {
  return modelsFor(repoModelFiles());
}
