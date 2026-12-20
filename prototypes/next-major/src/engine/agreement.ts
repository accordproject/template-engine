/**
 * Loading an agreement: a container of documents (decision 16), each the
 * root of its own tree of template instances, one of them primary, checked
 * when it is made.
 *
 *   - every archive matches its hash; every document id is unique; the
 *     primary is one of the documents and its template has logic (a text
 *     template may be any other document);
 *   - each document's references fill the document references its
 *     templates declare (manifest "documents"): a required one is filled; a
 *     template reference by a document of that template, an interface
 *     reference by one implementing that exact interface version; no
 *     reference names a document no template declares; references form no
 *     cycle; and every document with logic is reachable from the primary;
 *   - each instance's data is complete and valid against its template's
 *     data type (the one concrete TemplateData subtype its model declares),
 *     and its drafting offset is fixed (its data's utcOffset, else its
 *     template's default: nothing reaches a clause from its parent except
 *     through a binding, utcOffset included);
 *   - every slot is filled as its parent declares it: a required slot is
 *     not empty; an interface slot holds a clause implementing that
 *     exact interface version; a fixed slot holds the template its
 *     TemplateReference names; a repeated slot is keyed by a value in each
 *     clause's data;
 *   - every member of every interface a template implements, and every
 *     effect type its model declares, has a handler; every fact type of
 *     every fact interface it implements has a provider; every member
 *     carries @Returns;
 *   - a text template (no logic) fills only a slot that names one template,
 *     never an interface slot, or is a document other than the primary;
 *   - each slot's bindings resolve: the parent's value at the path is
 *     assignable to the clause's field, and the clause's own data does not
 *     set a bound field; bound values are written into the clause's data
 *     before it is validated;
 *   - each fact a template reads resolves to the nearest ancestor that
 *     implements that exact interface version (which provides it), or
 *     else to the host; a read gives a key exactly when its fact type names
 *     a key field (@FactKey), and the key's value is in the reader's data.
 *
 * Host facts are keyed by the reading instance and the read's name, so two
 * templates' reads never collide.
 *
 * The terms version of an instance (self.termsHash) is SHA-256 over
 * canonical {textHash, data}: the hash of the instance's drafted text (its
 * clauses drafted in place) and its data. A re-pin keeps both, so it keeps
 * approvals bound to it; an amendment changes the data and voids them. It
 * is drafted when first read (drafting is deterministic).
 *
 * A document's terms version is its root's termsHash. The agreement's
 * (self.agreementTermsHash) is SHA-256 over canonical {documentId:
 * termsHash} for every document, drafted when first read.
 *
 * An instance id is its slot path: the document's id, then each slot name
 * in kebab-case, then (for a repeated slot) the clause's key. A document's
 * root has the document's id.
 *
 * The agreement's hash covers its id, every instance's id, template hash
 * and data (the primary document first, then the others in the order given,
 * each in tree order), and the documents' references and the parties when
 * there are any: so an agreement of one document with no parties keeps the
 * hash it had before documents existed. A document's hash covers its id,
 * its instances and its references.
 */
import { ArchiveError, verifyArchive, type Archive, type DocumentDeclaration, type ReadDeclaration, type SlotDeclaration, type TemplateRef } from './archive.js';
import { contentHash, hexOf, type ContentHashValue, type HashInput } from './content-hash.js';
import type { PartyRefSpec } from './party.js';
import { canonicalJson, digestOf, plainCopy } from './canonical.js';
import { registerSupertypes, type Typed } from './factories.js';
import { bindGrammar } from './draft.js';
import { baseModelFiles, modelsFor, primitiveType, splitFqn, T, type Declaration, type Models, type Property } from './models.js';
import { deepFreeze } from './self.js';
import { draftInstance } from './trigger.js';

export class AgreementError extends Error {}

/** The hex of a hash an agreement gives; one of an unsupported algorithm or encoding is an error in the agreement. */
const givenHash = (hash: HashInput): string => {
  try {
    return hexOf(hash);
  } catch (e) {
    throw new AgreementError((e as Error).message);
  }
};

/**
 * What a host gives loadAgreement: org.accordproject.agreement@1.0.0's
 * Agreement (models/accordproject/agreement.cto), and the archives. A
 * `$class` on any of these values is allowed and ignored.
 */

/** A template an agreement names: a TemplateRef whose hash may be a ContentHash. (A manifest's references give the hex.) */
export type AgreementTemplateRef = Omit<TemplateRef, 'hash'> & { hash: HashInput };

/** A clause (agreement@1.0.0 Clause). */
export interface ClauseSpec {
  /** The clause's template. Absent for a slot fixed to one template (the parent names it). */
  template?: AgreementTemplateRef;
  data: unknown;
}

/** A document (agreement@1.0.0 AgreementDocument): the root of its own clause tree. */
export interface AgreementDocumentSpec {
  documentId: string;
  /** Computed by the engine; a value given must match. */
  documentHash?: HashInput;
  template: AgreementTemplateRef;
  data: unknown;
  /** By slot path inside the document: "late-payment", "schedule/m-delivery" in a repeated slot. */
  clauses?: Readonly<Record<string, ClauseSpec>>;
  /** Reference name (a template's manifest "documents") → the documentId that fills it. */
  references?: Readonly<Record<string, string>>;
}

export interface AgreementSpec {
  agreementId: string;
  /** Computed by the engine; a value given must match. */
  agreementHash?: HashInput;
  /** The documentId of the primary document, where a caller's request enters. */
  primary: string;
  documents: readonly AgreementDocumentSpec[];
  parties?: readonly PartyRefSpec[];
  /** Every archive the agreement runs or drafts, resolved by the host. */
  archives: readonly Archive[];
}

/** The agreement as given, less its archives (what a vector or a host keeps), with the hashes the engine computed. */
export type AgreementRecord = Omit<AgreementSpec, 'archives' | 'agreementHash' | 'documents'> & {
  agreementHash: ContentHashValue;
  documents: (AgreementDocumentSpec & { documentHash: ContentHashValue })[];
};

export interface SlotInstances {
  readonly declaration: SlotDeclaration;
  /** Instance ids in the slot: one at most for a single slot; by key, in key order, for a repeated one. */
  readonly ids: readonly string[];
  readonly keys: readonly string[];
}

/** A fact an instance reads, resolved when the agreement is made. */
export interface ResolvedRead {
  readonly name: string;
  /** The fact type, fully qualified at the version that supplies it. */
  readonly factType: string;
  readonly optional: boolean;
  /** The ancestor that provides it; absent: the host supplies it in the inputs. */
  readonly provider?: string;
  /** The value at the read's key path in the reader's data: the record to read. */
  readonly key?: string;
  /** The fact type's key field (@FactKey), which must equal `key`. */
  readonly keyField?: string;
}

/** A fact the host supplies with every request (Inputs.facts), by reading instance and read name. */
export interface HostRead {
  /** The instance that reads it. */
  readonly instance: string;
  readonly name: string;
  readonly factType: string;
  readonly optional: boolean;
  readonly key?: string;
  readonly keyField?: string;
}

/** The key a host fact is filed under: reading instance and read name. */
export const hostFactKey = (instance: string, name: string): string => `${instance}\u0000${name}`;

export interface Instance {
  readonly id: string;
  /** The document whose tree it is in. */
  readonly document: string;
  readonly parent?: string;
  readonly slot?: string;
  readonly key?: string;
  readonly archive: Archive;
  readonly data: Readonly<Typed & Record<string, unknown>>;
  readonly dataType: string;
  /** Undefined for a text template, which has no state. */
  readonly stateType?: string;
  /** A text template: drafted in place, never triggered, no state entry. */
  readonly text: boolean;
  /** SHA-256 over canonical {textHash, data}: the terms version (self.termsHash), drafted when first read. */
  readonly termsHash: string;
  readonly utcOffset: string;
  readonly slots: ReadonlyMap<string, SlotInstances>;
  readonly reads: ReadonlyMap<string, ResolvedRead>;
}

/** A document reference, resolved when the agreement is made. */
export interface DocumentReference {
  readonly name: string;
  /** Every declaration of the name by a template in the document (each one checked). */
  readonly declarations: readonly DocumentDeclaration[];
  /** The document that fills it; absent for an optional reference the agreement leaves empty. */
  readonly documentId?: string;
}

export interface AgreementDocument {
  readonly documentId: string;
  /** SHA-256 over the canonical document: its id, its instances' ids, template hashes and data, and its references when it has any. */
  readonly documentHash: string;
  /** Its instances in tree order: the root (whose id is the document's) first. */
  readonly order: readonly string[];
  /** Its template has no logic: drafted, never triggered, no state. */
  readonly text: boolean;
  /** By reference name: every name its templates declare. */
  readonly references: ReadonlyMap<string, DocumentReference>;
  /** Its terms version: its root's termsHash (drafted when first read). */
  readonly termsHash: string;
}

export interface Agreement {
  readonly agreementId: string;
  /** SHA-256 over the canonical agreement (see the header). */
  readonly hash: string;
  /** The primary document's id, which is its root instance's id: a caller's request enters there. */
  readonly primary: string;
  /** By id: the primary first, then the others in the order given. */
  readonly documents: ReadonlyMap<string, AgreementDocument>;
  readonly parties: readonly PartyRefSpec[];
  /** SHA-256 over canonical {documentId: termsHash} for every document (self.agreementTermsHash), drafted when first read. */
  readonly agreementTermsHash: string;
  /** The agreement as given, with its computed hashes. */
  readonly record: AgreementRecord;
  /** Document by document, the primary first; in each, tree order: a parent before its clauses (text templates included). */
  readonly order: readonly string[];
  /** The facts the host supplies with every request: each read in the tree no ancestor provides, by instance and read name. */
  readonly hostReads: readonly HostRead[];
  readonly instances: ReadonlyMap<string, Instance>;
  readonly archives: ReadonlyMap<string, Archive>;
  readonly models: Models;
}

export const kebab = (s: string): string => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/_/g, '-').toLowerCase();

const DEFAULT_OFFSET = '+00:00';

/** The namespaces an archive's own model files declare. */
export function ownNamespaces(models: Models, archive: Archive): string[] {
  return archive.files.filter((f) => f.path.endsWith('.cto')).map((f) => {
    const m = /^\s*namespace\s+(\S+)/m.exec(f.text);
    if (!m) throw new ArchiveError(`${archive.name}: ${f.path} declares no namespace`);
    return m[1]!;
  }).filter((ns) => models.hasNamespace(ns));
}

function concreteSubtypes(models: Models, namespaces: readonly string[], base: string): Declaration[] {
  return namespaces.flatMap((ns) => models.namespaceDeclarations(ns)).filter((d) => !d.isAbstract() && !d.isEnum() && !d.isMapDeclaration() && models.isA(d.getFullyQualifiedName(), base));
}

export interface ArchiveTypes {
  /** Undefined for a template whose data type is in another namespace (it is drafted from values that carry their $class). */
  dataType?: string;
  /** Undefined for a text template. */
  stateType?: string;
}

/** A template's data and state types, found by their parent types in its own model. */
export function archiveTypes(models: Models, archive: Archive): ArchiveTypes {
  const own = ownNamespaces(models, archive);
  const data = concreteSubtypes(models, own, T.TemplateData).filter((d) => d.isConcept());
  const state = concreteSubtypes(models, own, T.StateData).filter((d) => d.isConcept());
  // A template's model may use another template's data type in a field (in a request that replaces its data), so only its own namespace's types count.
  if (data.length > 1) throw new ArchiveError(`${archive.name}'s model declares ${data.length} concrete TemplateData types (${data.map((d) => d.getName()).join(', ')}); it must declare one`);
  if (!archive.logic) {
    // A text template: drafted, never triggered. It keeps no state, so it declares none.
    if (state.length > 0) throw new ArchiveError(`${archive.name} has no logic (a text template, which has no state) but its model declares ${state.map((d) => d.getName()).join(', ')}`);
    return data[0] ? { dataType: data[0].getFullyQualifiedName() } : {};
  }
  if (state.length !== 1) throw new ArchiveError(`${archive.name}'s model must declare exactly one concrete StateData type (every instance with logic has state); it declares ${state.length}`);
  return { ...(data[0] ? { dataType: data[0].getFullyQualifiedName() } : {}), stateType: state[0]!.getFullyQualifiedName() };
}

/** The interface namespaces (name@version) an archive implements, checked to exist. */
function implemented(models: Models, archive: Archive): string[] {
  for (const ns of archive.manifest.implements) {
    if (!models.hasNamespace(ns)) throw new AgreementError(`${archive.name} implements ${ns}, which no loaded model declares`);
  }
  return archive.manifest.implements;
}

/** Does this archive implement this interface (name@version), at exactly this version? */
export const implementsInterface = (archive: Archive, ns: string): boolean => archive.manifest.implements.includes(ns);

/**
 * Every interface member, every effect type the model declares and every
 * fact type of an implemented fact interface has a handler or provider;
 * every member describes itself with @Returns. A text template implements
 * nothing and reads nothing.
 */
function checkCoverage(models: Models, archive: Archive): void {
  const logic = archive.logic;
  if (!logic) {
    if (archive.manifest.implements.length > 0) throw new AgreementError(`${archive.name}@${archive.version} has no logic (a text template) but implements ${archive.manifest.implements.join(', ')}`);
    if (Object.keys(archive.manifest.reads).length > 0) throw new AgreementError(`${archive.name}@${archive.version} has no logic (a text template) but reads facts`);
    if (Object.keys(archive.manifest.documents).length > 0) throw new AgreementError(`${archive.name}@${archive.version} has no logic (a text template) but uses other documents (manifest "documents"): only logic reads self.documents`);
    return;
  }
  const missing: string[] = [];
  for (const ns of implemented(models, archive)) {
    try {
      models.interfaceSpec(ns);
    } catch (e) {
      throw new AgreementError(`${archive.name} implements ${ns}: ${(e as Error).message}`);
    }
    for (const d of models.members(ns)) {
      if (!logic.handlers.has(d.getFullyQualifiedName())) missing.push(`.on(${d.getName()})`);
    }
    for (const d of models.factTypes(ns)) {
      if (!logic.providers.has(d.getFullyQualifiedName())) missing.push(`.provide(${d.getName()})`);
    }
  }
  for (const d of concreteSubtypes(models, ownNamespaces(models, archive), T.Effect)) {
    if (!logic.outcomes.has(d.getFullyQualifiedName())) missing.push(`.onOutcome(${d.getName()})`);
  }
  if (!logic.initFn) missing.push('.init()');
  if (missing.length) throw new AgreementError(`${archive.name}@${archive.version} has no handler for ${missing.join(', ')}`);
  for (const fqn of logic.providers.keys()) {
    if (!models.has(fqn) || !models.isFact(fqn)) throw new AgreementError(`${archive.name} provides ${fqn}, which is not a fact type`);
    const { namespace } = splitFqn(fqn);
    if (!implementsInterface(archive, namespace)) throw new AgreementError(`${archive.name} provides ${fqn} but does not list ${namespace} in implements`);
  }
}

/** Can a value of the source property be stored in the target field? Same primitive (or a subtype), same arity, never optional into required. */
function bindingFits(source: Property, target: Property): string | undefined {
  if (source.isArray() !== target.isArray()) return `one is a list and the other is not`;
  if (source.isOptional() && !target.isOptional()) return `${source.getName()} is optional in the parent's data but the clause's ${target.getName()} is required`;
  const [from, to] = [primitiveType(source), primitiveType(target)];
  if (from !== undefined || to !== undefined) {
    if (from === undefined || to === undefined) return `${source.getType()} is not ${target.getType()}`;
    const widen: Record<string, string[]> = { Integer: ['Integer', 'Long'], Long: ['Long'], Double: ['Double'], String: ['String'], Boolean: ['Boolean'], DateTime: ['DateTime'] };
    return (widen[from] ?? [from]).includes(to) ? undefined : `${source.getType()} is not assignable to ${target.getType()}`;
  }
  return undefined; // class types: checked by lineage by the caller (it has the models)
}

function checkBinding(models: Models, parentType: string, path: string, clauseType: string, field: string, what: string): void {
  const source = models.propertyAt(parentType, path.split('.'));
  if (!source) throw new AgreementError(`${what}: the parent's data type ${parentType} has no ${path}`);
  const target = models.propertyAt(clauseType, [field]);
  if (!target) throw new AgreementError(`${what}: the clause's data type ${clauseType} has no field ${field}`);
  const why = bindingFits(source, target);
  if (why) throw new AgreementError(`${what}: ${parentType}.${path} is not assignable to ${clauseType}.${field}: ${why}`);
  if (primitiveType(source) === undefined) {
    const s = source.getFullyQualifiedTypeName();
    const t = target.getFullyQualifiedTypeName();
    if (!models.isA(s, t)) throw new AgreementError(`${what}: ${parentType}.${path} is a ${s}, not assignable to ${clauseType}.${field} (${t})`);
  }
}

function valueAt(data: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), data);
}

/** Loads and checks an agreement. Throws AgreementError (or ArchiveError) if it cannot be made. */
export function loadAgreement(spec: AgreementSpec): Agreement {
  const archives = new Map<string, Archive>();
  for (const a of spec.archives) {
    verifyArchive(a);
    archives.set(a.hash, a);
  }
  const models = modelsFor([...baseModelFiles(), ...[...archives.values()].flatMap((a) => a.files.filter((f) => f.path.endsWith('.cto')).map((f) => ({ path: `${a.name}/${f.path}`, cto: f.text })))]);
  const table: Record<string, string | null> = {};
  for (const d of models.declarations()) if (!d.isEnum() && !d.isMapDeclaration()) table[d.getFullyQualifiedName()] = d.getSuperType();
  registerSupertypes(table);

  const types = new Map<string, ArchiveTypes>();
  for (const a of archives.values()) {
    if (a.manifest.semantics !== '1.0.0-draft') throw new AgreementError(`${a.name} declares semantics ${a.manifest.semantics}`);
    const t = archiveTypes(models, a);
    types.set(a.hash, t);
    checkCoverage(models, a);
    // Every variable and block in the text binds to the data type: an unknown property is refused now, not at drafting.
    const grammar = a.files.find((f) => f.path === 'text/grammar.md')?.text;
    if (grammar !== undefined && t.dataType) {
      try {
        bindGrammar(models, grammar, t.dataType, `${a.name}@${a.version}`, Object.keys(a.manifest.slots));
      } catch (e) {
        throw new ArchiveError(`${a.name}@${a.version}'s text does not fit its data type: ${(e as Error).message}`);
      }
    }
  }

  const archive = (hash: string | undefined, what: string): Archive => {
    const a = hash === undefined ? undefined : archives.get(hash);
    if (!a) throw new AgreementError(`${what} names template ${hash}, which is not among the agreement's archives`);
    return a;
  };

  const instances = new Map<string, Instance>();
  const order: string[] = [];
  /** Each instance's data as the agreement gives it (before bindings), for the record. */
  const given = new Map<string, unknown>();
  let built: Agreement | undefined;

  interface ParentInfo { id: string; slot: string; key?: string; data: Record<string, unknown> & Typed; bind?: Record<string, string> }
  /** Builds one document's tree: `unused` holds its clauses by instance id, and each one a slot takes is removed. */
  const make = (document: string, unused: Map<string, ClauseSpec & { slotPath: string }>, id: string, a: Archive, rawData: unknown, parent: ParentInfo | undefined): void => {
    if (instances.has(id)) throw new AgreementError(`Two instances have the id ${id}`);
    const t = types.get(a.hash)!;
    const given_ = (rawData ?? {}) as Record<string, unknown>;
    const dataType = typeof given_.$class === 'string' ? given_.$class : t.dataType;
    if (!dataType) throw new AgreementError(`${id}: ${a.name} declares no data type of its own, so its data must give its $class`);
    let data = models.withClasses<Record<string, unknown> & Typed>(dataType, plainCopy(given_));
    given.set(id, plainCopy(given_));
    // Bindings: values from the parent that do not change, written in before the clause's data is validated.
    if (parent?.bind) {
      for (const [field, path] of Object.entries(parent.bind)) {
        const what = `Slot ${parent.slot} of ${parent.id} binds ${id}'s ${field} to ${path}`;
        if (given_[field] !== undefined) throw new AgreementError(`${what}, so the agreement's data for ${id} may not set ${field}`);
        checkBinding(models, parent.data.$class, path, data.$class, field, what);
        const value = valueAt(parent.data, path);
        if (value !== undefined) data = { ...data, [field]: plainCopy(value) };
      }
    }
    try {
      models.validate(data, T.TemplateData, `${id}'s data`);
      if (t.dataType && !models.isA(data.$class, t.dataType)) throw new AgreementError(`${id}'s data is a ${data.$class}, not ${a.name}'s ${t.dataType}`);
    } catch (e) {
      throw new AgreementError(`The agreement's data is incomplete or invalid: ${(e as Error).message}`);
    }
    const utcOffset = (data.utcOffset as string | undefined) ?? a.manifest.utcOffset ?? DEFAULT_OFFSET;

    const slots = new Map<string, SlotInstances>();
    const children: { id: string; archive: Archive; data: unknown; slot: string; key?: string }[] = [];
    for (const [slot, decl] of Object.entries(a.manifest.slots)) {
      const base = `${id}/${kebab(slot)}`;
      const filled = [...unused.values()].filter((c) => (decl.many ? c.slotPath.startsWith(`${base}/`) : c.slotPath === base));
      for (const c of filled) unused.delete(c.slotPath);
      if (!decl.many && filled.length > 1) throw new AgreementError(`Slot ${base} holds ${filled.length} clauses; it is not a repeated slot`);
      if (filled.length === 0 && !decl.optional) throw new AgreementError(`Required slot ${base} is empty`);
      if (decl.many && !decl.key) throw new AgreementError(`${a.name}: repeated slot ${slot} names no key`);
      const ids: string[] = [];
      const keys: string[] = [];
      for (const c of filled) {
        let clause: Archive;
        if (decl.template) {
          if (c.template && givenHash(c.template.hash) !== decl.template.hash) throw new AgreementError(`Slot ${base} is fixed to template ${decl.template.hash}; the agreement names ${c.template.hash}`);
          clause = archive(decl.template.hash, `${a.name}'s slot ${slot}`);
        } else if (decl.interface) {
          if (!c.template) throw new AgreementError(`Slot ${base} names no template`);
          clause = archive(givenHash(c.template.hash), `Slot ${base}`);
          if (!clause.logic) throw new AgreementError(`Slot ${base} asks for ${decl.interface}; ${clause.name}@${clause.version} is a text template (no logic), which cannot fill an interface slot`);
          if (!implementsInterface(clause, decl.interface)) {
            throw new AgreementError(`Slot ${base} asks for ${decl.interface}; ${clause.name}@${clause.version} implements ${clause.manifest.implements.join(', ') || 'nothing'}`);
          }
        } else throw new AgreementError(`${a.name}: slot ${slot} names neither an interface nor a template`);
        let key: string | undefined;
        let cid = base;
        if (decl.many) {
          const k = valueAt(c.data, decl.key!);
          if (typeof k !== 'string' || !/^[A-Za-z0-9._-]+$/.test(k)) throw new AgreementError(`${c.slotPath}: the clause's ${decl.key} must be a key of letters, digits, '.', '_' or '-'`);
          key = k;
          cid = `${base}/${k}`;
          if (c.slotPath !== cid) throw new AgreementError(`A clause keyed ${k} in slot ${base} must have the slot path ${cid}, not ${c.slotPath}`);
          keys.push(k);
        }
        ids.push(cid);
        children.push({ id: cid, archive: clause, data: c.data, slot, ...(key !== undefined ? { key } : {}) });
      }
      const sorted = decl.many ? ids.map((x, i) => [x, keys[i]!] as const).sort((p, q) => (p[1] < q[1] ? -1 : 1)) : ids.map((x) => [x, ''] as const);
      slots.set(slot, { declaration: decl, ids: sorted.map((x) => x[0]), keys: decl.many ? sorted.map((x) => x[1]) : [] });
    }

    const frozen = deepFreeze(data);
    let termsHash: string | undefined;
    const inst = {
      id, document, archive: a, data: frozen, dataType: data.$class, ...(t.stateType ? { stateType: t.stateType } : {}), text: !a.logic,
      utcOffset, slots, reads: new Map(),
      ...(parent ? { parent: parent.id, slot: parent.slot, ...(parent.key !== undefined ? { key: parent.key } : {}) } : {}),
    };
    // The terms version: the drafted text's hash and the data, not the template hash, so a re-pin keeps it.
    Object.defineProperty(inst, 'termsHash', {
      enumerable: true,
      get: () => (termsHash ??= digestOf({ textHash: a.files.some((f) => f.path === 'text/grammar.md') ? draftInstance(built!, id).hash : null, data: frozen })),
    });
    instances.set(id, Object.freeze(inst) as unknown as Instance);
    order.push(id);
    for (const ch of children) {
      const bind = a.manifest.slots[ch.slot]!.bind;
      make(document, unused, ch.id, ch.archive, ch.data, { id, slot: ch.slot, data: frozen, ...(bind ? { bind } : {}), ...(ch.key !== undefined ? { key: ch.key } : {}) });
    }
  };

  // Documents: the primary first, then the others in the order given; each one's tree in tree order (revision 0 inits in this order).
  const docSpecs = spec.documents ?? [];
  if (docSpecs.length === 0) throw new AgreementError(`Agreement ${spec.agreementId} holds no documents`);
  const seen = new Set<string>();
  for (const d of docSpecs) {
    if (!/^[A-Za-z0-9._-]+$/.test(d.documentId)) throw new AgreementError(`The document id ${d.documentId} must be letters, digits, '.', '_' or '-'`);
    if (seen.has(d.documentId)) throw new AgreementError(`Two documents have the id ${d.documentId}`);
    seen.add(d.documentId);
  }
  const primarySpec = docSpecs.find((d) => d.documentId === spec.primary);
  if (!primarySpec) throw new AgreementError(`The primary document ${spec.primary} is not among the agreement's documents (${docSpecs.map((d) => d.documentId).join(', ')})`);
  const ordered = [primarySpec, ...docSpecs.filter((d) => d !== primarySpec)];
  const docOrders = new Map<string, string[]>();
  for (const d of ordered) {
    const a = archive(d.template && givenHash(d.template.hash), `Document ${d.documentId}`);
    if (d === primarySpec && !a.logic) throw new AgreementError(`${a.name}@${a.version} is a text template (no logic): it is drafted, never made the primary document, where a caller's request enters (it may be another document of the agreement)`);
    const unused = new Map(Object.entries(d.clauses ?? {}).map(([path, c]) => [`${d.documentId}/${path}`, { ...c, slotPath: `${d.documentId}/${path}` }] as const));
    const from = order.length;
    make(d.documentId, unused, d.documentId, a, d.data, undefined);
    if (unused.size) throw new AgreementError(`No slot in document ${d.documentId} takes ${[...unused.keys()].join(', ')}`);
    docOrders.set(d.documentId, order.slice(from));
  }

  // Document references: each name a document's templates declare, filled by the document the agreement names.
  const documentRefs = new Map<string, Map<string, DocumentReference>>();
  const edges = new Map<string, Set<string>>();
  for (const d of ordered) {
    const declared = new Map<string, { declaration: DocumentDeclaration; by: string }[]>();
    for (const id of docOrders.get(d.documentId)!) {
      for (const [name, decl] of Object.entries(instances.get(id)!.archive.manifest.documents)) {
        declared.set(name, [...(declared.get(name) ?? []), { declaration: decl, by: id }]);
      }
    }
    const given_ = d.references ?? {};
    for (const name of Object.keys(given_)) {
      if (!declared.has(name)) throw new AgreementError(`Document ${d.documentId} fills the document reference ${name}, which none of its templates declares`);
    }
    const refs = new Map<string, DocumentReference>();
    const to = new Set<string>();
    for (const [name, decls] of declared) {
      const target = given_[name];
      if (target === undefined) {
        const required = decls.find((x) => !x.declaration.optional);
        if (required) throw new AgreementError(`Required document reference ${name} of ${required.by} (${instances.get(required.by)!.archive.name}) is not filled: document ${d.documentId} names no document for it`);
        refs.set(name, Object.freeze({ name, declarations: Object.freeze(decls.map((x) => x.declaration)) }));
        continue;
      }
      if (!seen.has(target)) throw new AgreementError(`Document ${d.documentId} fills the document reference ${name} with ${target}, which is not among the agreement's documents`);
      const ta = instances.get(target)!.archive;
      for (const { declaration, by } of decls) {
        const what = `${by} (${instances.get(by)!.archive.name}) uses document ${name}`;
        if (declaration.template) {
          if (ta.hash !== declaration.template.hash) throw new AgreementError(`${what}, fixed to template ${declaration.template.hash}; document ${target} is ${ta.name}@${ta.version} (${ta.hash})`);
        } else if (!implementsInterface(ta, declaration.interface!)) {
          throw new AgreementError(`${what}, which must implement ${declaration.interface}; document ${target} is ${ta.name}@${ta.version}${ta.logic ? `, which implements ${ta.manifest.implements.join(', ') || 'nothing'}` : ', a text template (no logic), which implements nothing'}`);
        }
      }
      refs.set(name, Object.freeze({ name, declarations: Object.freeze(decls.map((x) => x.declaration)), documentId: target }));
      to.add(target);
    }
    documentRefs.set(d.documentId, refs);
    edges.set(d.documentId, to);
  }
  // No cycle: a document never reaches itself through references (a call to it could re-enter it).
  const state = new Map<string, 'open' | 'done'>();
  const visit = (id: string, path: string[]): void => {
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'open') throw new AgreementError(`Document references form a cycle: ${[...path.slice(path.indexOf(id)), id].join(' → ')}`);
    state.set(id, 'open');
    for (const next of edges.get(id)!) visit(next, [...path, id]);
    state.set(id, 'done');
  };
  for (const d of ordered) visit(d.documentId, []);
  // Every document with logic is reachable from the primary: nothing else could ever send it a request.
  const reached = new Set<string>([spec.primary]);
  const queue = [spec.primary];
  while (queue.length) for (const next of edges.get(queue.shift()!)!) if (!reached.has(next)) (reached.add(next), queue.push(next));
  for (const d of ordered) {
    if (!reached.has(d.documentId) && !instances.get(d.documentId)!.text) {
      throw new AgreementError(`Document ${d.documentId} has logic but is not reachable from the primary document ${spec.primary} through document references: no request could ever reach it`);
    }
  }

  // Facts: each read resolves to the nearest ancestor that implements its interface, else to the host,
  // which supplies it filed under the reading instance and the read's name.
  const hostReads: HostRead[] = [];
  for (const id of order) {
    const inst = instances.get(id)!;
    const reads = inst.reads as Map<string, ResolvedRead>;
    for (const [name, d] of Object.entries(inst.archive.manifest.reads)) reads.set(name, resolveRead(models, instances, inst, name, d));
    for (const r of reads.values()) {
      if (r.provider) continue;
      hostReads.push({
        instance: id, name: r.name, factType: r.factType, optional: r.optional,
        ...(r.key !== undefined ? { key: r.key } : {}), ...(r.keyField !== undefined ? { keyField: r.keyField } : {}),
      });
    }
  }

  const instancesOf = (ids: readonly string[]) => ids.map((id) => ({ id, template: instances.get(id)!.archive.hash, data: instances.get(id)!.data }));
  const referencesOf = (d: AgreementDocumentSpec) => plainCopy(d.references ?? {});
  const parties = (spec.parties ?? []).map((p) => {
    const v = models.withClasses<Typed & PartyRefSpec>(T.PartyRef, plainCopy(p));
    try {
      models.validate(v, T.PartyRef, `party ${p.scheme}:${p.id}`);
    } catch (e) {
      throw new AgreementError(`The agreement's parties are invalid: ${(e as Error).message}`);
    }
    return v;
  });
  const documents = new Map<string, AgreementDocument>();
  for (const d of ordered) {
    const refs = referencesOf(d);
    const documentHash = digestOf({ documentId: d.documentId, instances: instancesOf(docOrders.get(d.documentId)!), ...(Object.keys(refs).length ? { references: refs } : {}) });
    if (d.documentHash !== undefined && givenHash(d.documentHash) !== documentHash) throw new AgreementError(`Document ${d.documentId} gives the hash ${givenHash(d.documentHash)}, but it hashes to ${documentHash}`);
    const doc = {
      documentId: d.documentId, documentHash, order: Object.freeze(docOrders.get(d.documentId)!), text: instances.get(d.documentId)!.text,
      references: documentRefs.get(d.documentId)!,
    };
    Object.defineProperty(doc, 'termsHash', { enumerable: true, get: () => instances.get(d.documentId)!.termsHash });
    documents.set(d.documentId, Object.freeze(doc) as unknown as AgreementDocument);
  }
  const allRefs = Object.fromEntries(ordered.filter((d) => Object.keys(d.references ?? {}).length).map((d) => [d.documentId, referencesOf(d)]));
  const hash = digestOf({
    agreementId: spec.agreementId,
    instances: instancesOf(order),
    ...(Object.keys(allRefs).length ? { references: allRefs } : {}),
    ...(parties.length ? { parties } : {}),
  });
  if (spec.agreementHash !== undefined && givenHash(spec.agreementHash) !== hash) throw new AgreementError(`Agreement ${spec.agreementId} gives the hash ${givenHash(spec.agreementHash)}, but it hashes to ${hash}`);

  // The agreement as given, with its hashes. It must be an org.accordproject.agreement@1.0.0 Agreement; validated with
  // each instance's data as bound (a clause's data as given may lack the fields its slot binds).
  const strip = <V>(v: V): V => JSON.parse(JSON.stringify(v, (k, x) => (k === '$class' ? undefined : x))) as V;
  const ref = (r: AgreementTemplateRef) => strip({ hash: contentHash(givenHash(r.hash)) as ContentHashValue, ...(r.name !== undefined ? { name: r.name } : {}), ...(r.version !== undefined ? { version: r.version } : {}), ...(r.location !== undefined ? { location: r.location } : {}) });
  const record: AgreementRecord = {
    agreementId: spec.agreementId, agreementHash: strip<ContentHashValue>(contentHash(hash)), primary: spec.primary,
    documents: ordered.map((d) => ({
      documentId: d.documentId, documentHash: strip<ContentHashValue>(contentHash(documents.get(d.documentId)!.documentHash)), template: ref(d.template), data: given.get(d.documentId),
      ...(d.clauses && Object.keys(d.clauses).length ? { clauses: Object.fromEntries(Object.entries(d.clauses).map(([k, c]) => [k, { ...(c.template ? { template: ref(c.template) } : {}), data: given.get(`${d.documentId}/${k}`) }])) } : {}),
      ...(d.references && Object.keys(d.references).length ? { references: referencesOf(d) } : {}),
    })),
    ...(spec.parties && spec.parties.length ? { parties: strip(plainCopy(spec.parties)) as PartyRefSpec[] } : {}),
  };
  const typedRef = (r: AgreementTemplateRef) => ({ $class: T.TemplateReference, ...ref(r), hash: contentHash(givenHash(r.hash)) });
  try {
    models.validate({
      $class: T.Agreement, agreementId: record.agreementId, agreementHash: contentHash(hash), primary: record.primary,
      documents: record.documents.map((d) => ({
        $class: T.AgreementDocument, documentId: d.documentId, documentHash: contentHash(givenHash(d.documentHash)), template: typedRef(d.template), data: instances.get(d.documentId)!.data,
        ...(d.clauses ? { clauses: Object.fromEntries(Object.entries(d.clauses).map(([k, c]) => [k, { $class: T.Clause, ...(c.template ? { template: typedRef(c.template) } : {}), data: instances.get(`${d.documentId}/${k}`)!.data }])) } : {}),
        ...(d.references ? { references: d.references } : {}),
      })),
      ...(parties.length ? { parties } : {}),
    }, T.Agreement, `agreement ${spec.agreementId}`);
  } catch (e) {
    throw new AgreementError(`The agreement is not an ${T.Agreement}: ${(e as Error).message}`);
  }

  let agreementTermsHash: string | undefined;
  const out = {
    agreementId: spec.agreementId, hash, primary: spec.primary, documents, parties: Object.freeze(parties), record: deepFreeze(record),
    order: Object.freeze(order), hostReads: Object.freeze(hostReads), instances, archives, models,
  };
  Object.defineProperty(out, 'agreementTermsHash', {
    enumerable: true,
    get: () => (agreementTermsHash ??= digestOf(Object.fromEntries([...documents.keys()].map((id) => [id, instances.get(id)!.termsHash])))),
  });
  built = Object.freeze(out) as unknown as Agreement;
  return built;
}

function resolveRead(models: Models, instances: ReadonlyMap<string, Instance>, inst: Instance, name: string, d: ReadDeclaration): ResolvedRead {
  const what = `${inst.id} (${inst.archive.name}) reads ${name}`;
  let key: string | undefined;
  if (d.key !== undefined) {
    const k = valueAt(inst.data, d.key);
    if (typeof k !== 'string' && typeof k !== 'number') throw new AgreementError(`${what} keyed by ${d.key}, which its data does not give as a string`);
    key = String(k);
  }
  if (!models.hasNamespace(d.interface)) throw new AgreementError(`${what} from ${d.interface}, which no loaded model declares`);
  const fqn = `${d.interface}.${d.fact}`;
  if (!models.has(fqn) || !models.isFact(fqn)) throw new AgreementError(`${what}: ${d.interface} declares no fact type ${d.fact}`);
  let keyField: string | undefined;
  try {
    keyField = models.factKey(fqn);
  } catch (e) {
    throw new AgreementError(`${what}: ${(e as Error).message}`);
  }
  // A keyed fact type is one record of many: the read must say which. An unkeyed one has one record: a key names nothing.
  if (keyField !== undefined && key === undefined) throw new AgreementError(`${what}: ${fqn} names its record by ${keyField} (@FactKey), so the read must give a key`);
  if (keyField === undefined && key !== undefined) throw new AgreementError(`${what} keyed by ${d.key}, but ${fqn} names no key field (@FactKey)`);
  const read = { name, optional: d.optional === true, ...(key !== undefined ? { key } : {}), factType: fqn, ...(keyField !== undefined ? { keyField } : {}) };
  for (let up = inst.parent; up !== undefined; up = instances.get(up)!.parent) {
    const anc = instances.get(up)!;
    if (implementsInterface(anc.archive, d.interface)) return { ...read, provider: anc.id };
  }
  return read;
}

/** Whether an instance's template implements the interface a request belongs to, at exactly that version. */
export const implementsNamespaceOf = (archive: Archive, requestFqn: string): boolean => implementsInterface(archive, splitFqn(requestFqn).namespace);

/**
 * Whether a request is an operator request (it extends OperatorRequest) of
 * an interface the instance's template implements, such as end of day or
 * month end. Only such a request, sent by the host as the system principal,
 * is an operator request; any other request from the system principal is
 * answered like a caller's.
 */
export function implementsOperatorInterfaceOf(models: Models, archive: Archive, requestFqn: string): boolean {
  return !!archive.logic && implementsNamespaceOf(archive, requestFqn) && models.has(requestFqn) && models.isA(requestFqn, T.OperatorRequest);
}

export const canonicalAgreement = (a: Agreement): string => canonicalJson({ agreementId: a.agreementId, hash: a.hash, order: a.order });
