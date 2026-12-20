/**
 * Content hashes at the model boundary. Inside the engine a hash is its
 * lowercase hex string (it keys archives and is compared); in a modelled
 * value it is an org.accordproject.crypto@1.0.0 ContentHash, which says how
 * it was made. One kind is supported for now: SHA-256, written as hex.
 */
import type { IContentHash } from '../generated/types.js';

const CRYPTO = 'org.accordproject.crypto@1.0.0';

/** A ContentHash as JSON; $class may be left out, as in an agreement record. */
export interface ContentHashValue {
  $class?: string;
  algorithm: { $class?: string; type: string };
  value: string;
  encoding: string;
}

/** Where a host gives a hash to the engine: a ContentHash, or its SHA-256 hex. */
export type HashInput = string | ContentHashValue;

export function contentHash(hex: string): IContentHash {
  return { $class: `${CRYPTO}.ContentHash`, algorithm: { $class: `${CRYPTO}.HashAlgorithm`, type: 'SHA_256' }, value: hex, encoding: 'HEX' };
}

/** The hex of a hash. Throws for a ContentHash of any other algorithm or encoding. */
export function hexOf(hash: HashInput): string {
  if (typeof hash === 'string') return hash;
  const { algorithm, value, encoding } = hash;
  if (algorithm?.type !== 'SHA_256' || encoding !== 'HEX' || !/^[0-9a-f]{64}$/.test(value)) {
    throw new TypeError(`Only SHA_256 content hashes in lowercase HEX are supported, not ${algorithm?.type} in ${encoding} (${value})`);
  }
  return value;
}

/** True if both are supported hashes and equal. False, never a throw, for any other algorithm or encoding: for logic checking a hash it was sent. */
export function sameHash(a: HashInput, b: HashInput): boolean {
  try {
    return hexOf(a) === hexOf(b);
  } catch {
    return false;
  }
}
