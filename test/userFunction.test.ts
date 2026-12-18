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

import { createUserFunction } from '../src/userFunction';
import { JavaScriptEvaluator } from '../src/JavaScriptEvaluator';

describe('createUserFunction', () => {
    it('passes its arguments to the code by name', () => {
        const fun = createUserFunction(['data', 'library', 'options', '$x', '_y', 'déjà'], 'return [data, $x, _y, déjà].join(" ");');
        expect(fun('a', null, null, 'b', 'c', 'd')).toBe('a b c d');
    });

    it.each([
        ['a default value', 'a = globalThis.injected = 1'],
        ['a closing parenthesis', 'a) { globalThis.injected = 1; } (function ('],
        ['a destructuring pattern', '{ a }'],
        ['an empty name', ''],
        ['a leading digit', '1a'],
        ['a non-string', 42 as unknown as string],
    ])('rejects an argument name with %s', (_label, name) => {
        expect(() => createUserFunction(['data', name], 'return data;'))
            .toThrow(`Invalid argument name: ${JSON.stringify(name)}`);
        expect((globalThis as { injected?: unknown }).injected).toBeUndefined();
    });

    it('rejects an invalid argument name passed to the in-process evaluator', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const evaluator = new JavaScriptEvaluator();
        await expect(evaluator.evalDangerously({
            code: 'return 1;',
            argumentNames: ['a = globalThis.injected = 1'],
            arguments: [],
        })).rejects.toMatchObject({ message: 'Invalid argument name: "a = globalThis.injected = 1"' });
        expect((globalThis as { injected?: unknown }).injected).toBeUndefined();
    });
});
