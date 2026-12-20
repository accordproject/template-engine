/**
 * Canonical JSON (RFC 8785) and SHA-256, as templates use them to state a
 * digest. Hashing to state a digest is not signature verification: that is
 * the host's trust layer (src/engine/trust.ts), never template code.
 *
 * The implementation is the engine's own (src/engine/canonical.ts), so a
 * digest a template states and one the host computes always agree.
 */
import { canonicalJson, sha256Hex } from '../engine/canonical.js';
import { sha256 } from '@noble/hashes/sha2';
import { utf8 } from './bytes.js';

export { canonicalJson, sha256Hex };

export const sha256Bytes = (data: string | Uint8Array): Uint8Array => sha256(typeof data === 'string' ? utf8(data) : data);

/** The hash of a JSON document (e.g. a PurchaseOrder, $class included); a string is hashed as its UTF-8 bytes. */
export const documentHash = (document: unknown): string => (typeof document === 'string' ? sha256Hex(document) : sha256Hex(canonicalJson(document)));

/** The first 12 hex digits, for display ("short hash"). */
export const shortHash = (hash: string): string => hash.slice(0, 12);
