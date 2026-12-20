/**
 * The host's trust layer (src/engine/trust.ts): it verifies passkey
 * assertions and signed statements, refuses what a relying party refuses,
 * and attests only what verified. Templates compare digests; they never
 * verify a signature.
 */
import { describe, expect, it } from 'vitest';
import { canonicalJson, challengeFor, contentHash, PROFILES, sha256Hex, TestIssuer, TestPasskey, TrustLayer, verifyAssertion } from '@accordproject/template-engine';
import { originAllowed } from '../src/engine/trust.js';
import { fromBase64Url, toBase64Url } from '../src/stdlib/bytes.js';
import { documentHash } from '../src/stdlib/hash.js';
import { Attestation, PartyRef, PasskeyApproval } from '../src/generated/types.js';

const ada = PartyRef.create({ id: 'person:ada', scheme: 'party', label: 'Ada' });
const ben = PartyRef.create({ id: 'person:ben', scheme: 'party', label: 'Ben' });
const digest = sha256Hex('an approval');
const challenge = challengeFor(digest);
const assertionOf = (key: TestPasskey, origin?: string) => {
  const s = key.approve(digest, origin);
  if (s.kind !== 'passkey') throw new Error('a passkey signs passkey assertions');
  return s;
};

describe('passkey (WebAuthn, ES256) verification', () => {
  it('accepts an assertion over the digest; the challenge is its bytes, base64url', () => {
    const key = new TestPasskey(ada);
    expect(fromBase64Url(challenge)).toEqual(Uint8Array.from(digest.match(/../g)!, (h) => parseInt(h, 16)));
    expect(verifyAssertion({ assertion: assertionOf(key).assertion, credential: key.credential, challenge })).toEqual({ ok: true, signCount: 1 });
  });

  it('refuses another key, another challenge, a spent counter, a tampered signature and a foreign origin', () => {
    const key = new TestPasskey(ada);
    const { assertion } = assertionOf(key);
    const verify = (o: Partial<Parameters<typeof verifyAssertion>[0]>) => verifyAssertion({ assertion, credential: key.credential, challenge, ...o });
    expect(verify({ credential: { ...new TestPasskey(ben).credential, credentialId: assertion.credentialId } })).toMatchObject({ ok: false, reason: expect.stringMatching(/does not verify/) });
    expect(verify({ challenge: toBase64Url(new Uint8Array(32)) })).toMatchObject({ ok: false, reason: expect.stringMatching(/different challenge/) });
    expect(verify({ lastSignCount: 1 })).toMatchObject({ ok: false, reason: expect.stringMatching(/counter/) });
    const signature = fromBase64Url(assertion.signature);
    signature[signature.length - 1]! ^= 1;
    expect(verify({ assertion: { ...assertion, signature: toBase64Url(signature) } })).toMatchObject({ ok: false });
    expect(verify({ assertion: assertionOf(key, 'https://evil.example').assertion })).toMatchObject({ ok: false, reason: expect.stringMatching(/Origin/) });
    expect(originAllowed('http://localhost:4317', 'localhost')).toBe(true);
    expect(originAllowed('http://localhost.evil.example', 'localhost')).toBe(false);
    expect(originAllowed('https://host.example', 'host.example')).toBe(true);
    expect(originAllowed('http://host.example', 'host.example')).toBe(false);
  });
});

describe('what the trust layer attests', () => {
  it('a test passkey signs a digest given as a ContentHash, as a state holds it, or as its hex', () => {
    const trust = new TrustLayer();
    const key = new TestPasskey(ada);
    trust.registerPasskey(ada, key.credential);
    const other = { ...contentHash(digest), algorithm: { type: 'SHA_512' } };
    expect(() => key.approve(other)).toThrow(TypeError);
    const signed = key.approve(contentHash(digest));
    expect(signed).toEqual(new TestPasskey(ada).approve(digest));
    expect(signed).toMatchObject({ kind: 'passkey', digest });
    expect(trust.attest({ actor: ada, signed: [signed] }).assurances).toHaveLength(1);
  });

  it('a verified assertion becomes a PasskeyApproval naming its profile; the host keeps the signature and counts it', () => {
    const trust = new TrustLayer();
    const key = new TestPasskey(ada);
    trust.registerPasskey(ada, key.credential);
    const signed = key.approve(digest);
    const principal = trust.attest({ actor: ada, signed: [signed] });
    expect(principal.assurances).toHaveLength(1);
    const a = principal.assurances[0]!;
    expect(PasskeyApproval.is(a) && a).toMatchObject({ by: ada, digest: contentHash(digest), profile: { id: PROFILES.passkey.id, version: '1.0.0' } });
    expect(trust.evidence).toEqual([expect.objectContaining({ signed })]);
    // The same assertion again: its counter is spent, so no assurance.
    expect(trust.attest({ actor: ada, signed: [signed] }).assurances).toEqual([]);
    expect(trust.refused.at(-1)!.reason).toMatch(/counter 1 is not above 1/);
  });

  it('no approval for a party with no registered passkey, or for one signed by another key', () => {
    const trust = new TrustLayer();
    trust.registerPasskey(ada, new TestPasskey(ada).credential);
    expect(trust.attest({ actor: ben, signed: [new TestPasskey(ben).approve(digest)] }).assurances).toEqual([]);
    expect(trust.refused.at(-1)!.reason).toMatch(/Ben has no registered passkey/);
    const other = assertionOf(new TestPasskey(ada, 'host.example', 'someone else'));
    const forged = { ...other, assertion: { ...other.assertion, credentialId: new TestPasskey(ada).credential.credentialId } };
    expect(trust.attest({ actor: ada, signed: [forged] }).assurances).toEqual([]);
    expect(trust.refused.at(-1)!.reason).toMatch(/does not verify/);
  });

  it("an issuer's signed statement becomes an Attestation of its digest; a changed statement or an unregistered issuer does not", () => {
    const trust = new TrustLayer();
    const registry = PartyRef.create({ id: 'org:registry', scheme: 'party', label: 'Registry' });
    const issuer = new TestIssuer(registry);
    const statement = { workId: 'work-1', unitsSold: 40 };
    const signed = issuer.attest(statement);
    expect(trust.attest({ actor: ada, signed: [signed] }).assurances).toEqual([]);
    expect(trust.refused.at(-1)!.reason).toMatch(/no registered key/);
    trust.registerIssuerKey(registry, issuer.key);
    const a = trust.attest({ actor: ada, signed: [signed] }).assurances[0]!;
    expect(Attestation.is(a) && a).toMatchObject({ issuer: registry, digest: contentHash(sha256Hex(canonicalJson(statement))) });
    expect(trust.attest({ actor: ada, signed: [{ ...signed, statement: { ...statement, unitsSold: 41 } } as never] }).assurances).toEqual([]);
    expect(trust.refused.at(-1)!.reason).toMatch(/not the statement as sent/);
  });
});

describe('document hashing', () => {
  it('canonical JSON sorts keys at every level; the hash is SHA-256 hex', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { f: 1, e: 2 }], c: 2 } })).toBe('{"a":{"c":2,"d":[3,{"e":2,"f":1}]},"b":1}');
    expect(documentHash({ y: 1, x: 2 })).toBe(documentHash({ x: 2, y: 1 }));
  });
});
