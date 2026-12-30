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

/* eslint-disable @typescript-eslint/no-explicit-any */

import { ModelManager } from '@accordproject/concerto-core';
import { readFileSync } from 'fs';
import * as PreciseAmount from '../../src/stdlib/PreciseAmount';
import { PreciseAmountError, ROUNDING_MODES } from '../../src/stdlib/PreciseAmount';

/*
 * Runner for the PreciseAmount primitive suite (docs/decimals.md). The suite is
 * engine-independent JSON: each case names an operation, its arguments and the
 * expected value or error code, so another engine can run it with its own runner.
 */

type Case = { id: string; op: string; args: any[]; expect: { value?: any; error?: string } };

const SUITE: { suite: string; semantics: string; cases: Case[] } =
    JSON.parse(readFileSync('test/primitives/precise-amount.json', 'utf-8'));

const OPS: Record<string, (...args: any[]) => unknown> = {
    add: PreciseAmount.add,
    subtract: PreciseAmount.subtract,
    negate: PreciseAmount.negate,
    abs: PreciseAmount.abs,
    compare: PreciseAmount.compare,
    multiply: PreciseAmount.multiply,
    divide: PreciseAmount.divide,
    ratio: PreciseAmount.ratio,
    rescale: PreciseAmount.rescale,
    allocate: PreciseAmount.allocate,
    fromDecimalString: PreciseAmount.fromDecimalString,
    toDecimalString: PreciseAmount.toDecimalString,
    canonicalize: PreciseAmount.canonicalize,
};

/**
 * Runs one case.
 * @param {Case} c the case
 * @returns {{ value?: unknown, error?: string }} what happened
 */
function run(c: Case): { value?: unknown; error?: string } {
    const op = OPS[c.op];
    if (!op) {
        throw new Error(`unknown op ${c.op}`);
    }
    try {
        return { value: op(...c.args) };
    } catch (error) {
        if (error instanceof PreciseAmountError) {
            return { error: error.code };
        }
        throw error;
    }
}

describe('PreciseAmount primitive suite', () => {
    test('has unique case ids and only known ops', () => {
        const ids = SUITE.cases.map(c => c.id);
        expect(new Set(ids).size).toBe(ids.length);
        SUITE.cases.forEach(c => expect(Object.keys(OPS)).toContain(c.op));
    });

    test('covers every rounding mode, on both sides of zero and on ties', () => {
        const rounding = SUITE.cases.filter(c => c.id.startsWith('rounding-'));
        ROUNDING_MODES.forEach(mode => {
            const inputs = rounding.filter(c => c.args[2] === mode).map(c => c.args[0].unscaledValue);
            expect(inputs).toEqual(expect.arrayContaining(['55', '25', '-25', '-55', '11', '-11']));
        });
    });

    test('covers every operation and every error code', () => {
        expect(new Set(SUITE.cases.map(c => c.op))).toEqual(new Set(Object.keys(OPS)));
        expect(new Set(SUITE.cases.map(c => c.expect.error).filter(Boolean)))
            .toEqual(new Set(['INVALID_AMOUNT', 'UNIT_MISMATCH', 'ROUNDING_NECESSARY', 'DIVISION_BY_ZERO']));
    });

    test.each(SUITE.cases.map(c => [c.id, c] as [string, Case]))('%s', (_, c) => {
        expect(run(c)).toEqual(c.expect);
    });
});

describe('PreciseAmount', () => {
    const usd = (unscaledValue: string) => ({ $class: 'org.accordproject.money@1.0.0.PreciseAmount', unscaledValue, unit: { code: 'USD', scale: 2 } });

    test('keeps the $class of the first amount, and shares nothing with the inputs', () => {
        const a = usd('100');
        const sum = PreciseAmount.add(a, usd('50'));
        expect(sum).toEqual(usd('150'));
        expect(sum.unit).not.toBe(a.unit);
        expect(a).toEqual(usd('100'));
    });

    test('allocation parts always add up to the amount', () => {
        const weights = [['1', '1', '1'], ['3', '7'], ['0.1', '0.2', '0.3', '0.4'], ['1', '0', '2', '5', '11']];
        for (const amount of ['0', '1', '-1', '99999', '-1000001', '9007199254740993']) {
            for (const w of weights) {
                const parts = PreciseAmount.allocate(usd(amount), w);
                const total = parts.reduce((sum, p) => sum + BigInt(p.unscaledValue), 0n);
                expect([amount, w, total.toString()]).toEqual([amount, w, amount]);
            }
        }
    });

    test('round-trips decimal strings', () => {
        for (const text of ['0.00', '1.50', '-0.05', '90071992547409.93', '-123456789012345678901234567890.12']) {
            const unit = { code: 'USD', scale: 2 };
            expect(PreciseAmount.toDecimalString(PreciseAmount.fromDecimalString(text, unit))).toBe(text);
        }
    });

    test('allocates across a very long list of weights', () => {
        const parts = PreciseAmount.allocate(usd('200001'), new Array(200000).fill('1'));
        expect(parts).toHaveLength(200000);
        expect(parts[0].unscaledValue).toBe('2');
        expect(parts[1].unscaledValue).toBe('1');
        expect(parts[199999].unscaledValue).toBe('1');
    });

    describe('Concerto round trip', () => {
        const NS = 'org.accordproject.money@1.0.0';
        // The declarations of PreciseAmount in https://models.accordproject.org/money@1.0.0.cto
        const modelManager = new ModelManager();
        modelManager.addCTOModel(`namespace ${NS}
concept Unit {
  o String code
  o String scheme default="iso4217"
  o String identifier optional
  o Integer scale range=[0,]
}
scalar BigInteger extends String regex=/^(0|-?[1-9][0-9]*)$/
concept PreciseAmount {
  o BigInteger unscaledValue
  o Unit unit
}`);
        const serializer = modelManager.getSerializer();
        const roundTrip = (amount: any) => serializer.toJSON(serializer.fromJSON(amount)) as PreciseAmount.PreciseAmount;
        const amount = (unit: object) => ({ $class: `${NS}.PreciseAmount`, unscaledValue: '150', unit: { $class: `${NS}.Unit`, scale: 2, ...unit } }) as PreciseAmount.PreciseAmount;

        test.each([
            ['no scheme', { code: 'USD' }],
            ['the default scheme', { code: 'USD', scheme: 'iso4217' }],
            ['another scheme and an identifier', { code: 'USDC', scheme: 'erc20', identifier: '0xa0b8' }],
        ])('canonicalize gives the same amount as Concerto for %s', (_, unit) => {
            const built = amount(unit);
            const validated = roundTrip(built);
            expect(PreciseAmount.canonicalize(built)).toEqual(validated);
            expect(PreciseAmount.canonicalize(validated)).toEqual(validated);
            expect(PreciseAmount.add(PreciseAmount.canonicalize(built), validated).unscaledValue).toBe('300');
        });

        test('arithmetic does not fill in the scheme itself', () => {
            const built = amount({ code: 'USD' });
            expect(() => PreciseAmount.add(built, roundTrip(built))).toThrow('UNIT_MISMATCH');
        });
    });

    test('names the units it cannot mix', () => {
        expect(() => PreciseAmount.add(usd('1'), { unscaledValue: '1', unit: { code: 'EUR', scale: 2 } }))
            .toThrow('UNIT_MISMATCH: cannot combine USD (scale 2) with EUR (scale 2)');
    });

    test('uses only BigInt, so it never depends on floating point', () => {
        // 0.1 + 0.2 is not 0.3 in floating point; here it is
        const unit = { code: 'XTS', scale: 1 };
        const sum = PreciseAmount.add(PreciseAmount.fromDecimalString('0.1', unit), PreciseAmount.fromDecimalString('0.2', unit));
        expect(PreciseAmount.toDecimalString(sum)).toBe('0.3');
    });
});
