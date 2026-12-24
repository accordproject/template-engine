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

import preciseAmountDrafter from '../src/drafting/PreciseAmount';

describe('PreciseAmount text format', () => {
    test('should format 1234.99 as words', () => {
        const amount = { unscaledValue: '123499', unit: { scale: 2, code: 'USD' } };
        expect(preciseAmountDrafter(amount, 'text')).toBe('One Thousand Two Hundred Thirty Four Point Ninety Nine');
    });

    test('should format 1234.00 as words without trailing decimal zeros', () => {
        const amount = { unscaledValue: '123400', unit: { scale: 2, code: 'USD' } };
        expect(preciseAmountDrafter(amount, 'text')).toBe('One Thousand Two Hundred Thirty Four');
    });

    test('should format 0.05 as words', () => {
        const amount = { unscaledValue: '5', unit: { scale: 2, code: 'USD' } };
        expect(preciseAmountDrafter(amount, 'text')).toBe('Zero Point Zero Five');
    });

    test('should format -12.5 as words', () => {
        const amount = { unscaledValue: '-125', unit: { scale: 1, code: 'USD' } };
        expect(preciseAmountDrafter(amount, 'text')).toBe('Minus Twelve Point Five');
    });

    test('should format -0.5 as words', () => {
        const amount = { unscaledValue: '-5', unit: { scale: 1, code: 'USD' } };
        expect(preciseAmountDrafter(amount, 'text')).toBe('Minus Zero Point Five');
    });

    test('should format 0 and -0.00 as Zero', () => {
        expect(preciseAmountDrafter({ unscaledValue: '0', unit: { scale: 0, code: 'USD' } }, 'text')).toBe('Zero');
        expect(preciseAmountDrafter({ unscaledValue: '-0', unit: { scale: 2, code: 'USD' } }, 'text')).toBe('Zero');
    });

    test('should format 007 with leading zeros normalised', () => {
        const amount = { unscaledValue: '007', unit: { scale: 0, code: 'USD' } };
        expect(preciseAmountDrafter(amount, 'text')).toBe('Seven');
    });

    test('should reject very large values', () => {
        const tooLarge = { unscaledValue: '99999999999999999999', unit: { scale: 0, code: 'USD' } };
        expect(() => preciseAmountDrafter(tooLarge, 'text')).toThrow();

        const justAboveSafeInt = { unscaledValue: '9007199254740992', unit: { scale: 0, code: 'USD' } };
        expect(() => preciseAmountDrafter(justAboveSafeInt, 'text')).toThrow();
    });

    test('should reject 1e-18 (scientific notation mismatch)', () => {
        const tiny = { unscaledValue: '1', unit: { scale: 18, code: 'ETH' } };
        expect(() => preciseAmountDrafter(tiny, 'text')).toThrow();
    });

    test('should reject 0.9198934998263065 (digits exceed safe integer)', () => {
        const highPrecision = { unscaledValue: '9198934998263065', unit: { scale: 16, code: 'ETH' } };
        expect(() => preciseAmountDrafter(highPrecision, 'text')).toThrow();
    });
});
