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

import monetaryAmountDrafter from '../src/drafting/MonetaryAmount';
import preciseAmountDrafter from '../src/drafting/PreciseAmount';
import { replaceCurrencyTokens } from '../src/drafting/MonetaryAmount/formatTokens';

describe('Monetary amount format tokens', () => {
    test('should replace K with the symbol and CCC with the code', () => {
        expect(replaceCurrencyTokens('K0,0.00 CCC', 'USD')).toBe('$0,0.00 USD');
        expect(replaceCurrencyTokens('K0,0.00 / K', 'EUR')).toBe('€0,0.00 / €');
    });

    test('should keep lowercase k and ccc in the rest of the format', () => {
        expect(replaceCurrencyTokens('0,0.00 K per kg', 'USD')).toBe('0,0.00 $ per kg');
        expect(replaceCurrencyTokens('0,0.00 CCC, accc', 'USD')).toBe('0,0.00 USD, accc');
    });

    test('should leave a format without tokens unchanged', () => {
        expect(replaceCurrencyTokens('', 'USD')).toBe('');
        expect(replaceCurrencyTokens('0,0.00 back', 'USD')).toBe('0,0.00 back');
    });

    test('should use the code when there is no symbol for it', () => {
        expect(replaceCurrencyTokens('K0,0', 'ETH')).toBe('ETH0,0');
    });

    test('should not replace again inside a symbol that contains K', () => {
        expect(replaceCurrencyTokens('0,0.00 K', 'CZK')).toBe('0,0.00 Kč');
    });

    test('should keep lowercase k in a MonetaryAmount format', () => {
        const amount = { doubleValue: 1234.5, currencyCode: 'EUR' };
        expect(monetaryAmountDrafter(amount, 'K0,0.00 (back)')).toBe('€1,234.50 (back)');
        expect(monetaryAmountDrafter(amount, '0,0.00 K per kg')).toBe('1,234.50 € per kg');
    });

    test('should keep lowercase k in a PreciseAmount format', () => {
        const amount = { unscaledValue: '123450', unit: { scale: 2, code: 'GBP' } };
        expect(preciseAmountDrafter(amount, '0,0.00 CCC per kWh')).toBe('1,234.50 GBP per kWh');
        expect(preciseAmountDrafter(amount, 'K0,0.00 per kWh')).toBe('£1,234.50 per kWh');
    });
});
