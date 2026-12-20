/**
 * Codegen support for decision 16: the type of `self.documents` for a
 * template, from its manifest's `documents` section, as codegen types
 * `self.facts` from `reads`. Shared by this repository's scripts/codegen.ts
 * and a template's own codegen in another repository (which loads this
 * file from an engine checkout), so both type a document handle alike:
 *
 *   - a reference to one template (`{"template": {"name", "version", …}}`):
 *     TextDocumentHandle<its data type> for a text template, else
 *     DocumentHandle<its data type, the APIs of the interfaces it implements>;
 *   - a reference to an interface (`{"interface": "<ns>@<version>"}`):
 *     DocumentHandle<ITemplateData, that interface's API>;
 *   - `| undefined` when optional.
 *
 * A trigger reaches a document only through an interface it implements
 * (the engine checks the request's namespace), so the API is the
 * interfaces', never the template's own requests.
 */
import { type DocumentDeclaration } from './archive.js';
import { T, type Models } from './models.js';

/** What codegen knows of a template a reference may name. */
export interface TemplateInfo {
  name: string;
  version: string;
  /** The namespaces its own model files declare. */
  namespaces: readonly string[];
  /** Whether it has logic (else a text template). */
  logic: boolean;
  /** Its manifest's `implements`: interface namespaces (name@version). */
  implements: readonly string[];
}

export interface DocumentsTypeOptions {
  /** The template whose manifest declares the documents. */
  owner: string;
  documents: Readonly<Record<string, DocumentDeclaration>>;
  models: Models;
  /** The templates a template reference may name, by name and version. */
  templates: readonly TemplateInfo[];
  /** How the generated file refers to a declared type's interface (I<Name>). */
  typeName: (fqn: string) => string;
  /** How it refers to a namespace's API type, or undefined if it has none. */
  apiName: (namespace: string) => string | undefined;
  /** How it refers to the engine's handle types. */
  handle?: { text: string; logic: string };
}

const pascal = (s: string) => s.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');

/** The name codegen gives a template's documents type: copyright-license-agreement-poc → CopyrightLicenseAgreementPocDocuments. */
export const documentsTypeName = (template: string): string => `${pascal(template)}Documents`;

/** The lines of `export type <Owner>Documents = { … };`, or [] when the template declares no documents. */
export function documentsType(o: DocumentsTypeOptions): string[] {
  const entries = Object.entries(o.documents);
  if (entries.length === 0) return [];
  const handle = o.handle ?? { text: 'TextDocumentHandle', logic: 'DocumentHandle' };
  const apis = (namespaces: readonly string[]) => {
    const names = namespaces.map(o.apiName).filter((x): x is string => x !== undefined);
    return names.length ? names.join(' | ') : 'never';
  };
  const out = [`/** The other documents ${o.owner} uses (its manifest's "documents"): self.documents.<name>. */`, `export type ${documentsTypeName(o.owner)} = {`];
  for (const [name, d] of entries) {
    let t: string;
    if (d.template) {
      const ref = d.template;
      if (!ref.name || !ref.version) throw new Error(`${o.owner}'s document ${name} names template ${ref.hash} without a name and version, so codegen cannot find its model`);
      const target = o.templates.find((x) => x.name === ref.name && x.version === ref.version);
      if (!target) throw new Error(`${o.owner}'s document ${name} names ${ref.name}@${ref.version}, which codegen was not given`);
      const data = target.namespaces.flatMap((ns) => o.models.namespaceDeclarations(ns))
        .filter((x) => x.isConcept() && !x.isAbstract() && o.models.isA(x.getFullyQualifiedName(), T.TemplateData));
      if (data.length !== 1) throw new Error(`${ref.name}@${ref.version} must declare one concrete TemplateData type; it declares ${data.length}`);
      const dataType = o.typeName(data[0]!.getFullyQualifiedName());
      t = target.logic
        ? `${handle.logic}<${dataType}, ${apis(target.implements)}>`
        : `${handle.text}<${dataType}>`;
    } else {
      if (!o.models.hasNamespace(d.interface!)) throw new Error(`${o.owner}'s document ${name} asks for ${d.interface}, which no loaded model declares`);
      t = `${handle.logic}<${o.typeName(T.TemplateData)}, ${apis([d.interface!])}>`;
    }
    out.push(`  readonly ${name}: ${t}${d.optional ? ' | undefined' : ''};`);
  }
  out.push('};', '');
  return out;
}
