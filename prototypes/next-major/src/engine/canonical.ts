/**
 * Canonical JSON (RFC 8785, the JSON Canonicalization Scheme) and SHA-256:
 * the one form the engine uses for digests, hashes, vectors and lineage.
 *
 * RFC 8785 is defined by ECMAScript's own serialisation: object keys sorted
 * by UTF-16 code units (what Array.prototype.sort does), strings escaped as
 * JSON.stringify escapes them, and numbers written as Number.prototype
 * toString writes them. What JSON cannot hold (NaN, Infinity, BigInt,
 * functions, undefined in an array) is an error, not silently dropped.
 */
import { sha256 } from '@noble/hashes/sha2';

function canon(value: unknown, at: string): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'string':
      return JSON.stringify(value);
    case 'number':
      if (!Number.isFinite(value)) throw new TypeError(`Canonical JSON cannot hold ${value} (at ${at})`);
      return JSON.stringify(value);
    case 'object': {
      if (Array.isArray(value)) {
        return `[${value.map((v, i) => {
          if (v === undefined || typeof v === 'function' || typeof v === 'symbol') throw new TypeError(`Canonical JSON cannot hold ${typeof v} (at ${at}[${i}])`);
          return canon(v, `${at}[${i}]`);
        }).join(',')}]`;
      }
      const o = value as Record<string, unknown>;
      const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${canon(o[k], `${at}.${k}`)}`).join(',')}}`;
    }
    default:
      throw new TypeError(`Canonical JSON cannot hold a ${typeof value} (at ${at})`);
  }
}

/** RFC 8785 canonical JSON. */
export function canonicalJson(value: unknown): string {
  return canon(value, '$');
}

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

export function toHex(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += HEX[b];
  return s;
}

export function sha256Hex(data: string | Uint8Array): string {
  return toHex(sha256(typeof data === 'string' ? new TextEncoder().encode(data) : data));
}

/** Lowercase hex SHA-256 over the canonical JSON of a value: a digest. */
export const digestOf = (value: unknown): string => sha256Hex(canonicalJson(value));

/** A deep copy through canonical JSON's data model (drops undefined fields). */
export function plainCopy<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(canonicalJson(value)) as T);
}
