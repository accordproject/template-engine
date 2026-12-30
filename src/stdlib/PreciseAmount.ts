/*
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/*
 * Exact arithmetic on org.accordproject.money@1.0.0.PreciseAmount (#228).
 *
 * A PreciseAmount is an integer `unscaledValue`, held as a string of digits,
 * and a unit with a `scale`: the value is unscaledValue × 10^-scale. Every
 * operation here works on BigInt, so values beyond 2^53 never lose precision,
 * and none of them reads the clock, the locale or anything else from the host.
 *
 * Rounding is never silent. An operation whose exact result does not fit the
 * result's scale needs a rounding mode, and `UNNECESSARY` (the default where a
 * mode is optional) throws instead of rounding. Amounts in different units
 * never mix. See docs/decimals.md.
 */

/** The unit of a PreciseAmount: a currency or other asset, and its scale. */
export type PreciseAmountUnit = {
    $class?: string;
    /** For example `USD`, `JPY` or `ETH`. */
    code: string;
    /**
     * The namespace of the code. The model's default is `iso4217`: Concerto fills
     * it in on validation and `canonicalize` does too, but arithmetic does not.
     */
    scheme?: string;
    /** For example a token contract address. */
    identifier?: string;
    /** Digits after the decimal point: 2 for USD cents, 0 for JPY. */
    scale: number;
};

/** An org.accordproject.money@1.0.0.PreciseAmount, as JSON. */
export type PreciseAmount = {
    $class?: string;
    /** An integer, as a string of digits with an optional `-`. */
    unscaledValue: string;
    unit: PreciseAmountUnit;
};

/**
 * How to round a result that does not fit its scale. These are the modes of
 * Java's BigDecimal, which most languages also provide.
 * - `UP`, `DOWN`: away from, or towards, zero.
 * - `CEILING`, `FLOOR`: towards positive, or negative, infinity.
 * - `HALF_UP`, `HALF_DOWN`, `HALF_EVEN`: to the nearest; a tie goes away from
 *   zero, towards zero, or to the even neighbour.
 * - `UNNECESSARY`: the result must be exact, or the operation throws.
 */
export type RoundingMode = 'UP' | 'DOWN' | 'CEILING' | 'FLOOR' | 'HALF_UP' | 'HALF_DOWN' | 'HALF_EVEN' | 'UNNECESSARY';

export const ROUNDING_MODES: readonly RoundingMode[] = ['UP', 'DOWN', 'CEILING', 'FLOOR', 'HALF_UP', 'HALF_DOWN', 'HALF_EVEN', 'UNNECESSARY'];

/**
 * Why an operation failed.
 * - `INVALID_AMOUNT`: an amount, unit, decimal or rounding mode is malformed.
 * - `UNIT_MISMATCH`: the operation mixes amounts in different units.
 * - `ROUNDING_NECESSARY`: the exact result does not fit and the mode is `UNNECESSARY`.
 * - `DIVISION_BY_ZERO`: a divisor, or the sum of allocation weights, is zero.
 */
export type PreciseAmountErrorCode = 'INVALID_AMOUNT' | 'UNIT_MISMATCH' | 'ROUNDING_NECESSARY' | 'DIVISION_BY_ZERO';

/** The error every operation here throws. */
export class PreciseAmountError extends Error {
    readonly code: PreciseAmountErrorCode;

    /**
     * @param {PreciseAmountErrorCode} code - why the operation failed
     * @param {string} message - what happened, for people
     */
    constructor(code: PreciseAmountErrorCode, message: string) {
        super(`${code}: ${message}`);
        this.name = 'PreciseAmountError';
        this.code = code;
    }
}

const INTEGER = /^(0|-?[1-9][0-9]*)$/;
const DECIMAL = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/;
const MAX_SCALE = 1000;
/** The default of `Unit.scheme` in org.accordproject.money@1.0.0. */
const DEFAULT_SCHEME = 'iso4217';

/**
 * 10 to the power `n`.
 * @param {number} n - the exponent, a non-negative integer
 * @returns {bigint} 10^n
 */
function pow10(n: number): bigint {
    return 10n ** BigInt(n);
}

/**
 * Checks a scale.
 * @param {unknown} scale - the scale
 * @param {string} what - what the scale belongs to, for the error
 * @returns {number} the scale
 */
function checkScale(scale: unknown, what: string): number {
    if (typeof scale !== 'number' || !Number.isInteger(scale) || scale < 0 || scale > MAX_SCALE) {
        throw new PreciseAmountError('INVALID_AMOUNT', `${what} must be an integer from 0 to ${MAX_SCALE}, not ${JSON.stringify(scale)}`);
    }
    return scale;
}

/**
 * Checks a rounding mode.
 * @param {unknown} mode - the mode
 * @returns {RoundingMode} the mode
 */
function checkMode(mode: unknown): RoundingMode {
    if (!ROUNDING_MODES.includes(mode as RoundingMode)) {
        throw new PreciseAmountError('INVALID_AMOUNT', `unknown rounding mode ${JSON.stringify(mode)}; use one of ${ROUNDING_MODES.join(', ')}`);
    }
    return mode as RoundingMode;
}

/**
 * Reads an amount's unscaled value and checks its unit.
 * @param {PreciseAmount} amount - the amount
 * @returns {bigint} the unscaled value
 */
function unscaled(amount: PreciseAmount): bigint {
    if (!amount || typeof amount !== 'object' || !amount.unit || typeof amount.unit !== 'object') {
        throw new PreciseAmountError('INVALID_AMOUNT', 'a PreciseAmount needs an unscaledValue and a unit');
    }
    if (typeof amount.unscaledValue !== 'string' || !INTEGER.test(amount.unscaledValue)) {
        throw new PreciseAmountError('INVALID_AMOUNT', `unscaledValue must be an integer as a string of digits, not ${JSON.stringify(amount.unscaledValue)}`);
    }
    if (typeof amount.unit.code !== 'string' || amount.unit.code.length === 0) {
        throw new PreciseAmountError('INVALID_AMOUNT', 'the unit needs a code');
    }
    checkScale(amount.unit.scale, 'the unit\'s scale');
    return BigInt(amount.unscaledValue);
}

/**
 * Reads a decimal string as an unscaled value and a scale.
 * @param {string} text - a decimal such as `-12.50`
 * @returns {{ value: bigint, scale: number }} the decimal
 */
function parseDecimal(text: string): { value: bigint; scale: number } {
    if (typeof text !== 'string' || !DECIMAL.test(text)) {
        throw new PreciseAmountError('INVALID_AMOUNT', `${JSON.stringify(text)} is not a decimal such as 12.5 or -0.25`);
    }
    const [whole, fraction = ''] = text.split('.');
    const scale = checkScale(fraction.length, 'the number of digits after the decimal point');
    return { value: BigInt(whole + fraction), scale };
}

/**
 * Whether two units are the same: same code, scheme, identifier and scale.
 * @param {PreciseAmountUnit} a - a unit
 * @param {PreciseAmountUnit} b - another unit
 * @returns {boolean} true if they are the same
 */
function sameUnit(a: PreciseAmountUnit, b: PreciseAmountUnit): boolean {
    return a.code === b.code && a.scheme === b.scheme && a.identifier === b.identifier && a.scale === b.scale;
}

/**
 * Throws unless two amounts have the same unit.
 * @param {PreciseAmount} a - an amount
 * @param {PreciseAmount} b - another amount
 */
function checkSameUnit(a: PreciseAmount, b: PreciseAmount): void {
    if (!sameUnit(a.unit, b.unit)) {
        throw new PreciseAmountError('UNIT_MISMATCH', `cannot combine ${describeUnit(a.unit)} with ${describeUnit(b.unit)}`);
    }
}

/**
 * A unit, for error messages.
 * @param {PreciseAmountUnit} unit - the unit
 * @returns {string} for example `USD (scale 2)`
 */
function describeUnit(unit: PreciseAmountUnit): string {
    const qualifiers = [unit.scheme, unit.identifier].filter(Boolean).join(' ');
    return `${unit.code}${qualifiers ? ` [${qualifiers}]` : ''} (scale ${unit.scale})`;
}

/**
 * An amount with the given unit and unscaled value. The unit is copied, so
 * the result shares nothing with the inputs.
 * @param {bigint} value - the unscaled value
 * @param {PreciseAmountUnit} unit - the unit
 * @param {string} [$class] - the amount's $class, if it has one
 * @returns {PreciseAmount} the amount
 */
function make(value: bigint, unit: PreciseAmountUnit, $class?: string): PreciseAmount {
    const amount: PreciseAmount = { unscaledValue: value.toString(), unit: { ...unit } };
    return $class === undefined ? amount : { $class, ...amount };
}

/**
 * Divides two integers and rounds the quotient.
 * @param {bigint} numerator - the dividend
 * @param {bigint} denominator - the divisor, not zero
 * @param {RoundingMode} mode - how to round an inexact quotient
 * @returns {bigint} the rounded quotient
 */
export function divideAndRound(numerator: bigint, denominator: bigint, mode: RoundingMode): bigint {
    if (denominator === 0n) {
        throw new PreciseAmountError('DIVISION_BY_ZERO', 'division by zero');
    }
    if (denominator < 0n) {
        numerator = -numerator;
        denominator = -denominator;
    }
    const quotient = numerator / denominator; // truncates towards zero
    const remainder = numerator % denominator; // has the sign of the numerator
    if (remainder === 0n) {
        return quotient;
    }
    const away = numerator < 0n ? quotient - 1n : quotient + 1n;
    const twiceRemainder = (remainder < 0n ? -remainder : remainder) * 2n;
    switch (mode) {
    case 'UP': return away;
    case 'DOWN': return quotient;
    case 'CEILING': return numerator > 0n ? away : quotient;
    case 'FLOOR': return numerator < 0n ? away : quotient;
    case 'HALF_UP': return twiceRemainder >= denominator ? away : quotient;
    case 'HALF_DOWN': return twiceRemainder > denominator ? away : quotient;
    case 'HALF_EVEN':
        if (twiceRemainder !== denominator) {
            return twiceRemainder > denominator ? away : quotient;
        }
        return quotient % 2n === 0n ? quotient : away;
    case 'UNNECESSARY':
        throw new PreciseAmountError('ROUNDING_NECESSARY', 'the exact result does not fit the scale; name a rounding mode');
    default:
        return checkMode(mode) as never;
    }
}

/**
 * Builds an amount from a decimal string, such as `"1234.5"` for USD 1234.50.
 * @param {string} text - the decimal
 * @param {PreciseAmountUnit} unit - the unit, which sets the scale
 * @param {RoundingMode} [mode] - how to round a decimal with more digits than the scale
 * @param {string} [$class] - the $class to give the amount
 * @returns {PreciseAmount} the amount
 */
export function fromDecimalString(text: string, unit: PreciseAmountUnit, mode: RoundingMode = 'UNNECESSARY', $class?: string): PreciseAmount {
    const decimal = parseDecimal(text);
    const scale = checkScale(unit?.scale, 'the unit\'s scale');
    const value = decimal.scale <= scale
        ? decimal.value * pow10(scale - decimal.scale)
        : divideAndRound(decimal.value, pow10(decimal.scale - scale), checkMode(mode));
    const amount = make(value, unit, $class);
    unscaled(amount);
    return amount;
}

/**
 * The amount as a decimal string with exactly `scale` digits after the
 * point, such as `"1234.50"` for 123450 at scale 2.
 * @param {PreciseAmount} amount - the amount
 * @returns {string} the decimal
 */
export function toDecimalString(amount: PreciseAmount): string {
    const value = unscaled(amount);
    const scale = amount.unit.scale;
    const negative = value < 0n;
    const digits = (negative ? -value : value).toString().padStart(scale + 1, '0');
    const whole = digits.slice(0, digits.length - scale);
    const fraction = digits.slice(digits.length - scale);
    return `${negative ? '-' : ''}${whole}${scale > 0 ? `.${fraction}` : ''}`;
}

/**
 * Checks an amount and returns it in canonical form: the same value and
 * unit, with `unscaledValue` in its one valid spelling and no other fields.
 * A missing scheme becomes the model's default, `iso4217`, as it does when
 * Concerto validates the amount. This is the only operation that fills it in:
 * call it on an amount that Concerto has not validated before combining it
 * with one that it has.
 * Amounts keep their unit's scale, so trailing zeros are significant:
 * USD 1.50 is `{ unscaledValue: "150", unit: { scale: 2 } }`.
 * @param {PreciseAmount} amount - the amount
 * @returns {PreciseAmount} the canonical amount
 */
export function canonicalize(amount: PreciseAmount): PreciseAmount {
    const value = unscaled(amount);
    const unit: PreciseAmountUnit = { code: amount.unit.code, scheme: amount.unit.scheme ?? DEFAULT_SCHEME, scale: amount.unit.scale };
    if (amount.unit.$class !== undefined) unit.$class = amount.unit.$class;
    if (amount.unit.identifier !== undefined) unit.identifier = amount.unit.identifier;
    return make(value, unit, amount.$class);
}

/**
 * a + b. Both amounts must have the same unit.
 * @param {PreciseAmount} a - an amount
 * @param {PreciseAmount} b - another amount in the same unit
 * @returns {PreciseAmount} the sum
 */
export function add(a: PreciseAmount, b: PreciseAmount): PreciseAmount {
    const sum = unscaled(a) + unscaled(b);
    checkSameUnit(a, b);
    return make(sum, a.unit, a.$class);
}

/**
 * a - b. Both amounts must have the same unit.
 * @param {PreciseAmount} a - an amount
 * @param {PreciseAmount} b - another amount in the same unit
 * @returns {PreciseAmount} the difference
 */
export function subtract(a: PreciseAmount, b: PreciseAmount): PreciseAmount {
    const difference = unscaled(a) - unscaled(b);
    checkSameUnit(a, b);
    return make(difference, a.unit, a.$class);
}

/**
 * -a.
 * @param {PreciseAmount} a - an amount
 * @returns {PreciseAmount} the negated amount
 */
export function negate(a: PreciseAmount): PreciseAmount {
    return make(-unscaled(a), a.unit, a.$class);
}

/**
 * |a|.
 * @param {PreciseAmount} a - an amount
 * @returns {PreciseAmount} the absolute amount
 */
export function abs(a: PreciseAmount): PreciseAmount {
    const value = unscaled(a);
    return make(value < 0n ? -value : value, a.unit, a.$class);
}

/**
 * Compares two amounts in the same unit.
 * @param {PreciseAmount} a - an amount
 * @param {PreciseAmount} b - another amount in the same unit
 * @returns {-1 | 0 | 1} -1 if a < b, 0 if they are equal, 1 if a > b
 */
export function compare(a: PreciseAmount, b: PreciseAmount): -1 | 0 | 1 {
    const x = unscaled(a);
    const y = unscaled(b);
    checkSameUnit(a, b);
    return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * a × factor, at a's scale.
 * @param {PreciseAmount} a - an amount
 * @param {string} factor - a decimal, such as `"1.05"` or `"3"`
 * @param {RoundingMode} [mode] - how to round a product that does not fit a's scale
 * @returns {PreciseAmount} the product
 */
export function multiply(a: PreciseAmount, factor: string, mode: RoundingMode = 'UNNECESSARY'): PreciseAmount {
    const value = unscaled(a);
    const f = parseDecimal(factor);
    return make(divideAndRound(value * f.value, pow10(f.scale), checkMode(mode)), a.unit, a.$class);
}

/**
 * a ÷ divisor, at a's scale. Division is rarely exact, so the mode is required.
 * @param {PreciseAmount} a - an amount
 * @param {string} divisor - a decimal, not zero
 * @param {RoundingMode} mode - how to round the quotient
 * @returns {PreciseAmount} the quotient
 */
export function divide(a: PreciseAmount, divisor: string, mode: RoundingMode): PreciseAmount {
    const value = unscaled(a);
    const d = parseDecimal(divisor);
    return make(divideAndRound(value * pow10(d.scale), d.value, checkMode(mode)), a.unit, a.$class);
}

/**
 * a ÷ b for two amounts in the same unit, such as a share or a percentage,
 * as a decimal string with `scale` digits after the point.
 * @param {PreciseAmount} a - an amount
 * @param {PreciseAmount} b - another amount in the same unit, not zero
 * @param {number} scale - digits after the point in the result
 * @param {RoundingMode} mode - how to round the result
 * @returns {string} the ratio
 */
export function ratio(a: PreciseAmount, b: PreciseAmount, scale: number, mode: RoundingMode): string {
    const x = unscaled(a);
    const y = unscaled(b);
    checkSameUnit(a, b);
    const value = divideAndRound(x * pow10(checkScale(scale, 'the ratio\'s scale')), y, checkMode(mode));
    return toDecimalString({ unscaledValue: value.toString(), unit: { code: 'ratio', scale } });
}

/**
 * The same amount at another scale, for a unit whose precision changes.
 * Going to a larger scale is exact; going to a smaller one rounds.
 * @param {PreciseAmount} a - an amount
 * @param {number} scale - the new scale
 * @param {RoundingMode} [mode] - how to round when the scale shrinks
 * @returns {PreciseAmount} the amount at the new scale
 */
export function rescale(a: PreciseAmount, scale: number, mode: RoundingMode = 'UNNECESSARY'): PreciseAmount {
    const value = unscaled(a);
    const from = a.unit.scale;
    const to = checkScale(scale, 'the new scale');
    const result = to >= from
        ? value * pow10(to - from)
        : divideAndRound(value, pow10(from - to), checkMode(mode));
    return make(result, { ...a.unit, scale: to }, a.$class);
}

/**
 * Splits an amount into parts in proportion to `weights`, such that the
 * parts add up to the amount exactly. Each part is rounded towards zero, and
 * the units left over go one each to the parts with the largest remainders;
 * a tie goes to the earlier part. Splitting USD 100.00 by ["1", "1", "1"]
 * gives 33.34, 33.33 and 33.33.
 * @param {PreciseAmount} a - the amount
 * @param {string[]} weights - non-negative decimals, not all zero
 * @returns {PreciseAmount[]} one part per weight
 */
export function allocate(a: PreciseAmount, weights: string[]): PreciseAmount[] {
    const value = unscaled(a);
    if (!Array.isArray(weights) || weights.length === 0) {
        throw new PreciseAmountError('INVALID_AMOUNT', 'allocate needs at least one weight');
    }
    const parsed = weights.map(parseDecimal);
    if (parsed.some(w => w.value < 0n)) {
        throw new PreciseAmountError('INVALID_AMOUNT', 'allocation weights must not be negative');
    }
    // not Math.max(...): spreading a very long list overflows the stack
    const scale = parsed.reduce((max, w) => Math.max(max, w.scale), 0);
    const scaled = parsed.map(w => w.value * pow10(scale - w.scale));
    const total = scaled.reduce((sum, w) => sum + w, 0n);
    if (total === 0n) {
        throw new PreciseAmountError('DIVISION_BY_ZERO', 'allocation weights add up to zero');
    }
    const magnitude = value < 0n ? -value : value;
    const shares = scaled.map(w => ({ part: (magnitude * w) / total, remainder: (magnitude * w) % total }));
    let left = magnitude - shares.reduce((sum, s) => sum + s.part, 0n);
    const order = shares
        .map((s, index) => ({ index, remainder: s.remainder }))
        .sort((x, y) => (x.remainder === y.remainder ? x.index - y.index : x.remainder > y.remainder ? -1 : 1));
    for (const { index } of order) {
        if (left === 0n) break;
        shares[index].part += 1n;
        left -= 1n;
    }
    return shares.map(s => make(value < 0n ? -s.part : s.part, a.unit, a.$class));
}
