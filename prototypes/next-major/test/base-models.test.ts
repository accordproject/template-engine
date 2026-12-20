/**
 * The base models the engine shares with every template: money (the
 * published org.accordproject.money@1.0.0), content hashes (the published
 * org.accordproject.crypto@1.0.0, SHA-256 as hex only) and parties.
 */
import { describe, expect, it } from 'vitest';
import {
  ArchiveError, contentHash, hexOf, Library, UNPINNED, instantiate, isCommitted, models, modelsFor, baseModelFiles, partyKey, partyName, sameHash, sameParty, sha256Hex, trigger,
} from '@accordproject/template-engine';
import { loadStoredArchive, readVectors } from '../scripts/conformance.js';
import { loadAgreement } from '../src/engine/agreement.js';
import { primitiveType } from '../src/engine/models.js';

const MONEY = 'org.accordproject.money@1.0.0';
const CRYPTO = 'org.accordproject.crypto@1.0.0';
const base = modelsFor(baseModelFiles());
const unit = { $class: `${MONEY}.Unit`, code: 'USD', scheme: 'iso4217', scale: 2 };
const amount = (unscaledValue: string, u: object = unit) => ({ $class: `${MONEY}.PreciseAmount`, unscaledValue, unit: u });

describe('money', () => {
  it('an unscaled value has one form: no leading zeros, and no signed zero', () => {
    for (const ok of ['0', '-1', '10050', '12345678901234567890']) expect(() => base.validate(amount(ok))).not.toThrow();
    for (const bad of ['-0', '007', '1.5', '', '+1']) expect(() => base.validate(amount(bad)), bad).toThrow(/invalid/);
  });

  it('a field with a default is written out, so a value has one hash', () => {
    const { scheme: _, ...noScheme } = unit;
    expect(() => base.validate(amount('1', noScheme))).toThrow(/Unit leaves out scheme; write its default, "iso4217", out/);
  });

  it('a scalar is the primitive it names, in types and bindings', () => {
    const p = base.propertyAt(`${MONEY}.PreciseAmount`, ['unscaledValue'])!;
    expect([p.isPrimitive(), primitiveType(p)]).toEqual([false, 'String']);
    expect(base.propertyAt(`${MONEY}.PreciseAmount`, ['unscaledValue', 'x'])).toBeUndefined();
    expect(base.declarations().map((d) => d.getName())).not.toContain('BigInteger');
    expect(base.withClasses(`${MONEY}.PreciseAmount`, { unscaledValue: '1', unit: { code: 'USD', scheme: 'iso4217', scale: 2 } })).toEqual(amount('1'));
  });
});

describe('content hashes', () => {
  const hex = sha256Hex('some text');

  it('a hash is a ContentHash, and gives back its hex', () => {
    const h = contentHash(hex);
    expect(() => models().validate(h, `${CRYPTO}.ContentHash`)).not.toThrow();
    expect([hexOf(h), hexOf(hex)]).toEqual([hex, hex]);
    expect([sameHash(h, hex), sameHash(h, contentHash(sha256Hex('other text')))]).toEqual([true, false]);
  });

  it('any other algorithm or encoding is refused, and never equal', () => {
    const h = contentHash(hex);
    const others = [{ ...h, algorithm: { type: 'SHA3_256' } }, { ...h, encoding: 'BASE64' }, { ...h, value: hex.toUpperCase() }, { ...h, value: hex.slice(2) }];
    for (const other of others) {
      expect(() => hexOf(other)).toThrow(/Only SHA_256 content hashes in lowercase HEX/);
      expect(sameHash(other, other)).toBe(false);
    }
  });

  it('a state whose hash is in another algorithm is a Fault', async () => {
    const v = readVectors().find((x) => x.vector.id === 'probe/hand-written-savepoint')!.vector;
    const agreement = loadAgreement({ ...v.agreement, archives: await Promise.all(v.archives.map((h) => loadStoredArchive(h))) });
    const made = instantiate(agreement, v.steps[0]!.inputs);
    if (!isCommitted(made)) throw new Error('not made');
    const state = structuredClone(made.body.state);
    state.agreementHash.algorithm.type = 'SHA_512';
    expect(trigger(agreement, state, v.steps[1]!.request!, v.steps[1]!.inputs).$class).toMatch(/\.Fault$/);
  });
});

describe('pinning a reference in agreement data', () => {
  const REFERENCE = 'org.accordproject.template@1.0.0.TemplateReference';
  const stored = async () => loadStoredArchive(readVectors()[0]!.vector.archives[0]!);

  it('pin writes a hash TemplateReference accepts', async () => {
    const a = await stored();
    const given = { wording: { $class: REFERENCE, hash: UNPINNED, name: a.name, version: a.version }, others: [{ hash: UNPINNED, name: a.name, version: a.version }] };
    const { wording, others } = new Library([a]).pin(given);
    expect([hexOf(wording.hash), hexOf(others[0]!.hash)]).toEqual([a.hash, a.hash]);
    expect(() => models().validate(wording, REFERENCE)).not.toThrow();
  });

  it('a pinned reference, and data with none, come back as they were', async () => {
    const a = await stored();
    const library = new Library([a]);
    const pinned = library.pin({ wording: { hash: UNPINNED, name: a.name, version: a.version }, count: 1, none: null });
    expect(library.pin(pinned)).toEqual(pinned);
    const bare = { hash: a.hash, name: a.name, version: a.version };
    expect(library.pin({ bare, list: ['x', 2] })).toEqual({ bare, list: ['x', 2] });
  });

  it('a name the library does not hold is refused', () => {
    expect(() => new Library().pin({ hash: UNPINNED, name: 'nobody', version: '1.0.0' })).toThrow(ArchiveError);
  });
});

describe('parties', () => {
  it('a party is its id within its scheme; the label only names it', () => {
    const ada = { id: 'ada', scheme: 'party', label: 'Ada' };
    expect(sameParty(ada, { id: 'ada', scheme: 'party', label: 'A. Lovelace' })).toBe(true);
    expect(sameParty(ada, { ...ada, scheme: 'email' })).toBe(false);
    expect(partyKey({ id: 'b:c', scheme: 'a' })).not.toBe(partyKey({ id: 'c', scheme: 'a:b' }));
    expect([partyName(ada), partyName({ id: 'ada', scheme: 'party' })]).toEqual(['Ada', 'ada']);
  });
});
