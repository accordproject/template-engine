/**
 * An archive is self-contained: its models load from the base models, its
 * own files and the templates its manifest names by hash. loadLibrary
 * refuses one that is not, before any agreement uses it.
 */
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ArchiveError, loadLibrary, SEMANTICS, UNPINNED, type Manifest } from '@accordproject/template-engine';
import { repoPath } from '../src/engine/models.js';

const ROOT = repoPath('out', 'load-models');
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

/** Writes a text template whose data may hold a value of a type from another namespace ("org.test.b@1.0.0.BData"). */
function template(set: string, name: string, uses?: string, manifest: Partial<Manifest> = {}): string {
  const dir = join(ROOT, set, name);
  const [, ns, type] = /^(.+)\.(\w+)$/.exec(uses ?? '') ?? [];
  const model = [
    `namespace org.test.${name}@1.0.0`,
    'import org.accordproject.templatedata@1.0.0.{TemplateData}',
    ...(uses ? [`import ${ns}.{${type}}`] : []),
    `concept ${name.toUpperCase()}Data extends TemplateData {`, '  o String title', ...(uses ? [`  o ${type} other optional`] : []), '}', '',
  ].join('\n');
  const files = {
    'package.json': JSON.stringify({ name, version: '1.0.0', accordproject: { semantics: SEMANTICS, implements: [], slots: {}, ...manifest } }),
    'model/model.cto': model, 'text/grammar.md': '{{title}}\n',
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

const names = (name: string, hash: string = UNPINNED) => ({ template: { hash, name, version: '1.0.0' } });
const B = 'org.test.b@1.0.0.BData';

describe("an archive's models at load", () => {
  it('a model nobody supplies is refused, naming the template, the file and the type', async () => {
    const load = loadLibrary([template('missing', 'a', 'org.test.absent@1.0.0.Thing')]);
    await expect(load).rejects.toThrow(ArchiveError);
    await expect(load).rejects.toThrow(/a@1\.0\.0.*org\.test\.absent@1\.0\.0.*a@1\.0\.0\/model\/model\.cto/s);
  });

  it.each(['slots', 'documents'] as const)('a type from a template its %s name by hash loads, in either order given', async (field) => {
    const a = template(`named-${field}`, 'a', B, { [field]: { other: names('b') } });
    const b = template(`named-${field}`, 'b');
    for (const dirs of [[a, b], [b, a]]) expect((await loadLibrary(dirs)).archives()).toHaveLength(2);
  });

  it('a template named through two levels still finds its types', async () => {
    const dirs = [
      template('two', 'a', B, { slots: { other: names('b') } }),
      template('two', 'b', 'org.test.c@1.0.0.CData', { slots: { other: names('c') } }),
      template('two', 'c'),
    ];
    expect((await loadLibrary(dirs)).archives()).toHaveLength(3);
  });

  it('a type from a template that is loaded but not named by hash is refused: another could fill the slot', async () => {
    const dirs = [template('filled', 'a', B, { slots: { other: { interface: 'org.test.b@1.0.0' } } }), template('filled', 'b')];
    await expect(loadLibrary(dirs)).rejects.toThrow(/a@1\.0\.0.*org\.test\.b@1\.0\.0/s);
  });

  it('two versions of one template that declare a namespace differently are refused, each file named by its version', async () => {
    const one = template('versions', 'b');
    const two = template('versions-2', 'b', undefined);
    writeFileSync(join(two, 'package.json'), readFileSync(join(two, 'package.json'), 'utf8').replace('"version":"1.0.0"', '"version":"2.0.0"'));
    appendFileSync(join(two, 'model', 'model.cto'), '// reworded\n');
    const a = template('versions', 'a', undefined, { slots: { first: names('b'), second: { template: { hash: UNPINNED, name: 'b', version: '2.0.0' }, optional: true } } });
    await expect(loadLibrary([a, one, two])).rejects.toThrow(/(?=.*b@1\.0\.0\/model\/model\.cto)(?=.*b@2\.0\.0\/model\/model\.cto)/s);
  });

  it('a template already pinned by hash is looked up by it; if it was not loaded, loadAgreement checks the models', async () => {
    const b = template('pinned', 'b');
    const { hash } = (await loadLibrary([b])).named('b', '1.0.0');
    const a = template('pinned', 'a', B, { slots: { other: names('b', hash) } });
    expect((await loadLibrary([a, b])).archives()).toHaveLength(2);
    expect((await loadLibrary([a])).archives()).toHaveLength(1);
  });
});
