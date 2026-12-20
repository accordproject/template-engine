/** Parties: a PartyRef names a party by its id within a scheme; its label never identifies anyone. */
import { canonicalJson } from './canonical.js';

export interface PartyRefSpec {
  id: string;
  scheme: string;
  label?: string;
}

/** A string equal for two references exactly when they name the same party. */
export const partyKey = (p: PartyRefSpec): string => canonicalJson([p.scheme, p.id]);

export const sameParty = (a: PartyRefSpec, b: PartyRefSpec): boolean => a.id === b.id && a.scheme === b.scheme;

/** What to call a party in a message: its label, else its id. */
export const partyName = (p: PartyRefSpec): string => p.label ?? p.id;
