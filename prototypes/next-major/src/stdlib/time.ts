/**
 * Date arithmetic on ISO timestamps. These parse the timestamps they are
 * given; nothing here reads the clock. Logic takes "now" from self.now
 * (business time, which only the host sets), never from the request.
 */

const DAY_MS = 86_400_000;

/** 2027-01-31T23:59:00.000Z → 2027-01-31 */
export const dateOf = (iso: string): string => iso.slice(0, 10);

/** 2027-01-31T23:59:00.000Z → 2027-01 */
export const monthOf = (iso: string): string => iso.slice(0, 7);

export function addDays(iso: string, days: number): string {
  return new Date(Date.parse(iso) + days * DAY_MS).toISOString();
}

export function isLastDayOfMonth(iso: string): boolean {
  return monthOf(addDays(iso, 1)) !== monthOf(iso);
}

export const later = (a: string, b: string): string => (Date.parse(a) >= Date.parse(b) ? a : b);
export const isBefore = (a: string, b: string): boolean => Date.parse(a) < Date.parse(b);
