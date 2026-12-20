/**
 * Exact money on PreciseAmount: an integer unscaledValue at the unit's scale.
 * All arithmetic is BigInt; a float never touches an amount.
 */
import { PreciseAmount, Unit, type IPreciseAmount, type IUnit } from '../generated/types.js';

export const GBP: IUnit = Unit.create({ code: 'GBP', scheme: 'iso4217', scale: 2 });

export function amount(unscaled: bigint, unit: IUnit = GBP): IPreciseAmount {
  return PreciseAmount.create({ unscaledValue: unscaled.toString(), unit: { ...unit } });
}

/** gbp('1234.56') is £1,234.56 at scale 2. Accepts an optional sign and up to 2 decimals. */
export function gbp(text: string): IPreciseAmount {
  return parse(text, GBP);
}

export function parse(text: string, unit: IUnit): IPreciseAmount {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text.replace(/,/g, ''));
  if (!m) throw new Error(`Not an amount: ${text}`);
  const [, sign, whole, frac = ''] = m;
  if (frac.length > unit.scale) throw new Error(`${text} has more than ${unit.scale} decimal places`);
  const unscaled = BigInt(whole! + frac.padEnd(unit.scale, '0'));
  return amount(sign ? -unscaled : unscaled, unit);
}

export function units(a: IPreciseAmount): bigint {
  return BigInt(a.unscaledValue);
}

export const zero = (unit: IUnit = GBP) => amount(0n, unit);

/** The same unit: equal code, scheme, identifier and scale. */
export const sameUnit = (a: IUnit, b: IUnit): boolean =>
  a.code === b.code && a.scheme === b.scheme && a.identifier === b.identifier && a.scale === b.scale;

const describe = (u: IUnit): string => `${u.scheme}:${u.code}${u.identifier !== undefined ? ` (${u.identifier})` : ''}@${u.scale}`;

function same(a: IPreciseAmount, b: IPreciseAmount): void {
  if (!sameUnit(a.unit, b.unit)) {
    throw new Error(`Cannot combine ${describe(a.unit)} with ${describe(b.unit)}`);
  }
}

export function add(a: IPreciseAmount, b: IPreciseAmount): IPreciseAmount {
  same(a, b);
  return amount(units(a) + units(b), a.unit);
}

export function sub(a: IPreciseAmount, b: IPreciseAmount): IPreciseAmount {
  same(a, b);
  return amount(units(a) - units(b), a.unit);
}

export function compare(a: IPreciseAmount, b: IPreciseAmount): -1 | 0 | 1 {
  same(a, b);
  const d = units(a) - units(b);
  return d < 0n ? -1 : d > 0n ? 1 : 0;
}

export const gt = (a: IPreciseAmount, b: IPreciseAmount) => compare(a, b) > 0;
export const gte = (a: IPreciseAmount, b: IPreciseAmount) => compare(a, b) >= 0;
export const lt = (a: IPreciseAmount, b: IPreciseAmount) => compare(a, b) < 0;
export const isZero = (a: IPreciseAmount) => units(a) === 0n;
export const isPositive = (a: IPreciseAmount) => units(a) > 0n;

export function multiply(a: IPreciseAmount, n: bigint): IPreciseAmount {
  return amount(units(a) * n, a.unit);
}

/** n / d rounded to the nearest integer, exact halves to the even neighbour. */
export function divideHalfEven(n: bigint, d: bigint): bigint {
  if (d === 0n) throw new Error('Division by zero');
  if (d < 0n) return divideHalfEven(-n, -d);
  const q = n / d; // truncates toward zero
  const r = n - q * d;
  const twice = 2n * (r < 0n ? -r : r);
  if (twice < d) return q;
  const away = n < 0n ? q - 1n : q + 1n;
  if (twice > d) return away;
  return q % 2n === 0n ? q : away;
}

/** The same amount at another scale; scaling down rounds half-even. */
export function rescale(a: IPreciseAmount, scale: number): IPreciseAmount {
  const unit = { ...a.unit, scale };
  const diff = scale - a.unit.scale;
  if (diff >= 0) return amount(units(a) * 10n ** BigInt(diff), unit);
  return amount(divideHalfEven(units(a), 10n ** BigInt(-diff)), unit);
}

export function sum(items: IPreciseAmount[], unit: IUnit = GBP): IPreciseAmount {
  return items.reduce((acc, x) => add(acc, x), zero(unit));
}

export const min = (a: IPreciseAmount, b: IPreciseAmount) => (lt(a, b) ? a : b);
export const max = (a: IPreciseAmount, b: IPreciseAmount) => (gt(a, b) ? a : b);

/** "1234.56": the exact decimal string of an amount, for reports. */
export function decimal(a: IPreciseAmount): string {
  const raw = units(a);
  const neg = raw < 0n;
  const digits = (neg ? -raw : raw).toString().padStart(a.unit.scale + 1, '0');
  const cut = digits.length - a.unit.scale;
  return `${neg ? '-' : ''}${digits.slice(0, cut)}${a.unit.scale ? '.' + digits.slice(cut) : ''}`;
}
