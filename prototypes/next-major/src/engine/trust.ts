/**
 * The host's trust layer: all the cryptography, none of it in an agreement.
 *
 * The host verifies; the agreement decides. The trust layer authenticates
 * a caller (in this test host, the caller is taken as given), verifies what
 * they signed against the trust profiles it implements, and attests an
 * ActorPrincipal whose assurances name the profile each was verified under.
 * It keeps the raw signatures, with what they were verified against, as
 * evidence. It vouches for identity and for what was signed, never for
 * authority: whether an approver or issuer is one the terms accept, and
 * whether the digest is the one the agreement expects, is the agreement's
 * to decide.
 *
 * Profiles implemented:
 *
 *   org.example.approval.passkey 1.0.0     WebAuthn assertion (ES256) over challenge = base64url(digest bytes),
 *                                              from a passkey registered for the approver; attests PasskeyApproval {by, digest, profile}
 *   org.example.attestation.jws 1.0.0      JWS compact (alg ES256, kid) whose payload is the RFC 8785 canonical JSON
 *                                              of the statement, by a key registered for the issuer; attests Attestation {issuer, digest, profile}
 *
 * For tests, TestPasskey and TestIssuer make the signatures a real
 * authenticator or issuer would, from keys derived from a fixed seed.
 */
import { p256 } from '@noble/curves/p256';
import { sha256 } from '@noble/hashes/sha2';
import { canonicalJson, sha256Hex, toHex } from './canonical.js';
import { contentHash, hexOf, type HashInput } from './content-hash.js';
import { partyKey, partyName } from './party.js';
import { concatBytes, equalBytes, fromBase64Url, fromUtf8, toBase64Url, utf8 } from '../stdlib/bytes.js';
import type { IActorPrincipal, IAssurance, IPartyRef, ISystemPrincipal, ITrustProfile } from '../generated/types.js';

const RT = 'org.accordproject.runtime@1.0.0';

export const PROFILES = {
  passkey: { $class: `${RT}.TrustProfile`, id: 'org.example.approval.passkey', version: '1.0.0' },
  attestationJws: { $class: `${RT}.TrustProfile`, id: 'org.example.attestation.jws', version: '1.0.0' },
} as const satisfies Record<string, ITrustProfile>;

const party = (p: IPartyRef): IPartyRef => ({ $class: 'org.accordproject.party@1.0.0.PartyRef', id: p.id, scheme: p.scheme, ...(p.label !== undefined ? { label: p.label } : {}) } as IPartyRef);

export const systemPrincipal = (): ISystemPrincipal => ({ $class: `${RT}.SystemPrincipal` } as ISystemPrincipal);

// ── WebAuthn (ES256) ────────────────────────────────────────────────────

export interface PasskeyCredential {
  credentialId: string;
  /** Uncompressed SEC1 P-256 point, base64url. */
  publicKey: string;
  rpId: string;
}

export interface WebAuthnAssertion {
  credentialId: string;
  authenticatorData: string;
  clientDataJSON: string;
  signature: string;
}

/** Origins a passkey for rpId may sign from: https://<rpId>, or http://localhost[:port] for rpId "localhost". */
export function originAllowed(origin: string, rpId: string): boolean {
  if (origin === `https://${rpId}`) return true;
  return rpId === 'localhost' && /^http:\/\/localhost(:\d{1,5})?$/.test(origin);
}

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;

export type VerifyResult = { ok: true; signCount: number } | { ok: false; reason: string };

/**
 * Verifies a WebAuthn assertion as a relying party does (WebAuthn Level 3
 * §7.2, less the browser-session steps): the registered credential; client
 * data type, challenge, origin, not cross-origin; rpIdHash, user present and
 * verified; the signature counter; the DER ECDSA P-256 signature over
 * authenticatorData ‖ SHA-256(clientDataJSON).
 */
export function verifyAssertion(input: { assertion: WebAuthnAssertion; credential: PasskeyCredential; challenge: string; lastSignCount?: number }): VerifyResult {
  const { assertion, credential, challenge } = input;
  const fail = (reason: string): VerifyResult => ({ ok: false, reason });
  try {
    if (assertion.credentialId !== credential.credentialId) return fail('The passkey is not the one registered for this party');
    const clientDataBytes = fromBase64Url(assertion.clientDataJSON);
    let clientData: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };
    try {
      clientData = JSON.parse(fromUtf8(clientDataBytes)) as typeof clientData;
    } catch {
      return fail('clientDataJSON is not JSON');
    }
    if (clientData === null || typeof clientData !== 'object' || Array.isArray(clientData)) return fail('clientDataJSON is not a JSON object');
    if (clientData.type !== 'webauthn.get') return fail(`clientDataJSON.type is ${JSON.stringify(clientData.type)}, not "webauthn.get"`);
    if (clientData.challenge !== challenge) return fail('The signature is for a different challenge');
    if (typeof clientData.origin !== 'string' || !originAllowed(clientData.origin, credential.rpId)) return fail(`Origin ${JSON.stringify(clientData.origin)} is not allowed for ${credential.rpId}`);
    if (clientData.crossOrigin === true) return fail('Cross-origin assertions are not accepted');
    const authData = fromBase64Url(assertion.authenticatorData);
    if (authData.length < 37) return fail('authenticatorData is too short');
    if (!equalBytes(authData.slice(0, 32), sha256(utf8(credential.rpId)))) return fail(`authenticatorData is for another relying party, not ${credential.rpId}`);
    const flags = authData[32]!;
    if (!(flags & FLAG_UP)) return fail('The user was not present (UP flag not set)');
    if (!(flags & FLAG_UV)) return fail('The user was not verified (UV flag not set)');
    const signCount = ((authData[33]! << 24) | (authData[34]! << 16) | (authData[35]! << 8) | authData[36]!) >>> 0;
    const last = input.lastSignCount ?? 0;
    if ((signCount !== 0 || last !== 0) && signCount <= last) return fail(`Signature counter ${signCount} is not above ${last}: a replayed or cloned passkey`);
    const publicKey = fromBase64Url(credential.publicKey);
    if (publicKey.length !== 65 || publicKey[0] !== 0x04) return fail('The registered passkey is not an uncompressed P-256 public key');
    const message = sha256(concatBytes(authData, sha256(clientDataBytes)));
    const ok = p256.verify(fromBase64Url(assertion.signature), message, publicKey, { lowS: false, prehash: false, format: 'der' });
    return ok ? { ok: true, signCount } : fail('The signature does not verify with the registered passkey');
  } catch (e) {
    return fail(`Malformed assertion: ${(e as Error).message}`);
  }
}

const hexToBytes = (hex: string): Uint8Array => Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16));

/** The WebAuthn challenge for a digest: base64url of its 32 bytes. */
export const challengeFor = (digest: string): string => toBase64Url(hexToBytes(digest));

// ── JWS (ES256) over canonical JSON ─────────────────────────────────────

export interface IssuerKey {
  kid: string;
  /** Uncompressed SEC1 P-256 point, base64url. */
  publicKey: string;
}

/** Verifies a compact JWS whose payload must be the canonical JSON of `statement`. */
export function verifyJws(jws: string, statement: unknown, keys: readonly IssuerKey[]): { ok: true; kid: string } | { ok: false; reason: string } {
  const parts = jws.split('.');
  if (parts.length !== 3) return { ok: false, reason: 'Not a compact JWS' };
  try {
    const header = JSON.parse(fromUtf8(fromBase64Url(parts[0]!))) as { alg?: string; kid?: string };
    if (header.alg !== 'ES256') return { ok: false, reason: `Algorithm ${header.alg} is not accepted` };
    const key = keys.find((k) => k.kid === header.kid);
    if (!key) return { ok: false, reason: `Key ${header.kid} is not registered for this issuer` };
    if (fromUtf8(fromBase64Url(parts[1]!)) !== canonicalJson(statement)) return { ok: false, reason: 'The signed payload is not the statement as sent' };
    const ok = p256.verify(fromBase64Url(parts[2]!), sha256(utf8(`${parts[0]}.${parts[1]}`)), fromBase64Url(key.publicKey), { prehash: false, format: 'compact' });
    return ok ? { ok: true, kid: key.kid } : { ok: false, reason: 'The signature does not verify' };
  } catch (e) {
    return { ok: false, reason: `Malformed JWS: ${(e as Error).message}` };
  }
}

// ── The trust layer ─────────────────────────────────────────────────────

/** What a caller presents with a request, before the host verifies it. */
export type Signed =
  | { kind: 'passkey'; by: IPartyRef; digest: string; assertion: WebAuthnAssertion }
  | { kind: 'jws'; issuer: IPartyRef; statement: unknown; jws: string };

/** A verified signature, kept as evidence beside the assurance it produced. */
export interface Verified {
  assurance: IAssurance;
  signed: Signed;
  profile: ITrustProfile;
}

/** What the trust layer attested for one request: the principal, and the evidence behind its assurances. */
export interface Attested {
  principal: IActorPrincipal;
  verified: Verified[];
  refused: { signed: Signed; reason: string }[];
}

export interface Caller {
  actor: IPartyRef;
  onBehalfOf?: IPartyRef;
  signed?: readonly Signed[];
}

export class TrustLayer {
  private readonly passkeys = new Map<string, PasskeyCredential>();
  private readonly signCounts = new Map<string, number>();
  private readonly issuers = new Map<string, IssuerKey[]>();
  /** Every signature verified, in order: the evidence. */
  readonly evidence: Verified[] = [];
  /** Signatures refused, with why (the request still goes in, without the assurance). */
  readonly refused: { signed: Signed; reason: string }[] = [];

  /** The profiles this host implements. */
  readonly profiles: readonly ITrustProfile[] = [PROFILES.passkey, PROFILES.attestationJws];

  registerPasskey(owner: IPartyRef, credential: PasskeyCredential): void {
    this.passkeys.set(partyKey(owner), credential);
  }

  /** Registers (or rotates in) an issuer's key. The agreement names the issuer, never the key. */
  registerIssuerKey(issuer: IPartyRef, key: IssuerKey): void {
    this.issuers.set(partyKey(issuer), [...(this.issuers.get(partyKey(issuer)) ?? []).filter((k) => k.kid !== key.kid), key]);
  }

  private verify(s: Signed): IAssurance | string {
    if (s.kind === 'passkey') {
      const credential = this.passkeys.get(partyKey(s.by));
      if (!credential) return `${partyName(s.by)} has no registered passkey`;
      const r = verifyAssertion({ assertion: s.assertion, credential, challenge: challengeFor(s.digest), lastSignCount: this.signCounts.get(credential.credentialId) ?? 0 });
      if (!r.ok) return r.reason;
      this.signCounts.set(credential.credentialId, r.signCount);
      return { $class: 'org.example.assurance@1.0.0.PasskeyApproval', by: party(s.by), digest: contentHash(s.digest), profile: PROFILES.passkey } as unknown as IAssurance;
    }
    const keys = this.issuers.get(partyKey(s.issuer)) ?? [];
    if (keys.length === 0) return `${partyName(s.issuer)} has no registered key`;
    const r = verifyJws(s.jws, s.statement, keys);
    if (!r.ok) return r.reason;
    return { $class: 'org.example.assurance@1.0.0.Attestation', issuer: party(s.issuer), digest: contentHash(sha256Hex(canonicalJson(s.statement))), profile: PROFILES.attestationJws } as unknown as IAssurance;
  }

  /** Attests the principal for one request: the actor, who they act for, and an assurance for each signature that verifies. */
  attest(caller: Caller): IActorPrincipal {
    return this.attestWithEvidence(caller).principal;
  }

  /** As attest, also giving the evidence verified and the signatures refused for this request alone. */
  attestWithEvidence(caller: Caller): Attested {
    const assurances: IAssurance[] = [];
    const verified: Verified[] = [];
    const refused: { signed: Signed; reason: string }[] = [];
    for (const s of caller.signed ?? []) {
      const r = this.verify(s);
      if (typeof r === 'string') refused.push({ signed: s, reason: r });
      else {
        assurances.push(r);
        verified.push({ assurance: r, signed: s, profile: r.profile });
      }
    }
    this.evidence.push(...verified);
    this.refused.push(...refused);
    const principal = {
      $class: `${RT}.ActorPrincipal`, actor: party(caller.actor), ...(caller.onBehalfOf ? { onBehalfOf: party(caller.onBehalfOf) } : {}), assurances,
    } as IActorPrincipal;
    return { principal, verified, refused };
  }
}

// ── Test signers ────────────────────────────────────────────────────────

function seededKey(seed: string): Uint8Array {
  // SHA-256 of the seed, as a P-256 secret key (valid with overwhelming probability; fixed seeds are checked by use).
  return sha256(utf8(`test key:${seed}`));
}

/** A passkey that signs WebAuthn assertions as an authenticator would. For tests. */
export class TestPasskey {
  private readonly secret: Uint8Array;
  private counter = 0;
  readonly credential: PasskeyCredential;

  constructor(readonly owner: IPartyRef, readonly rpId = 'host.example', seed = partyKey(owner)) {
    this.secret = seededKey(`passkey:${seed}`);
    this.credential = { credentialId: toBase64Url(sha256(utf8(`credential:${seed}`)).slice(0, 16)), publicKey: toBase64Url(p256.getPublicKey(this.secret, false)), rpId };
  }

  /** Signs an assertion over the digest, a ContentHash or its hex (challenge = base64url of its bytes). */
  approve(over: HashInput, origin = `https://${this.rpId}`): Signed {
    const digest = hexOf(over);
    this.counter++;
    const clientDataJSON = utf8(JSON.stringify({ type: 'webauthn.get', challenge: challengeFor(digest), origin, crossOrigin: false }));
    const count = Uint8Array.of((this.counter >>> 24) & 255, (this.counter >>> 16) & 255, (this.counter >>> 8) & 255, this.counter & 255);
    const authenticatorData = concatBytes(sha256(utf8(this.rpId)), Uint8Array.of(FLAG_UP | FLAG_UV), count);
    const sig = p256.sign(sha256(concatBytes(authenticatorData, sha256(clientDataJSON))), this.secret, { prehash: false });
    return {
      kind: 'passkey', by: this.owner, digest,
      assertion: {
        credentialId: this.credential.credentialId, authenticatorData: toBase64Url(authenticatorData),
        clientDataJSON: toBase64Url(clientDataJSON), signature: toBase64Url(sig.toDERRawBytes()),
      },
    };
  }
}

/** An issuer (such as a registry) that signs statements as JWS over canonical JSON. For tests. */
export class TestIssuer {
  private readonly secret: Uint8Array;
  readonly key: IssuerKey;

  constructor(readonly issuer: IPartyRef, kid = `${issuer.scheme}:${issuer.id}/k1`, seed = kid) {
    this.secret = seededKey(`issuer:${seed}`);
    this.key = { kid, publicKey: toBase64Url(p256.getPublicKey(this.secret, false)) };
  }

  attest(statement: unknown): Signed {
    const header = toBase64Url(utf8(JSON.stringify({ alg: 'ES256', kid: this.key.kid })));
    const payload = toBase64Url(utf8(canonicalJson(statement)));
    const sig = p256.sign(sha256(utf8(`${header}.${payload}`)), this.secret, { prehash: false });
    return { kind: 'jws', issuer: this.issuer, statement, jws: `${header}.${payload}.${toBase64Url(sig.toCompactRawBytes())}` };
  }
}

export { toHex };
