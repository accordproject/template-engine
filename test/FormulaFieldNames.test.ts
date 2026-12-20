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

import * as ts from 'typescript';
import { ModelManager } from '@accordproject/concerto-core';
import { TemplateMarkTransformer } from '@accordproject/markdown-template';
import { TemplateMarkInterpreter } from '../src';
import type { GenerationOptions } from '../src/TypeScriptRuntime';

const NS = 'test@1.0.0';

// The names that the engine gives to formulas.
const ENGINE_NAMES = ['data', 'library', 'options', 'now', 'locale', 'dayjs', 'jp'];

// Every TypeScript keyword, whether or not it is reserved, except null: Concerto can't
// create an instance of a concept that has a field with that name.
const KEYWORDS: string[] = [];
for (let kind = ts.SyntaxKind.FirstKeyword; kind <= ts.SyntaxKind.LastKeyword; kind++) {
    const keyword = ts.tokenToString(kind)!;
    if (keyword !== 'null') {
        KEYWORDS.push(keyword);
    }
}

type Node = { text?: string, value?: string, nodes?: Node[] };
const textOf = (node: Node): string => (node.text ?? node.value ?? '') + (node.nodes ?? []).map(textOf).join('');

/** Drafts a template whose model has a price of 5, and a String field, set to 'x', for each name. */
async function draft(names: string[], template: string, options?: GenerationOptions): Promise<string> {
    const modelManager = new ModelManager();
    modelManager.addCTOModel(`namespace ${NS}
@template
concept Data {
  o Double price
  ${names.map(name => `o String ${name}`).join('\n  ')}
}`, 'model.cto');
    const templateMark = new TemplateMarkTransformer().fromMarkdownTemplate(
        { content: template }, modelManager, 'contract', { verbose: false });
    const data = { $class: `${NS}.Data`, price: 5, ...Object.fromEntries(names.map(name => [name, 'x'])) };
    const agreement = await new TemplateMarkInterpreter(modelManager, {}).generate(templateMark, data, options);
    return textOf(agreement.toJSON());
}

// A model can have fields whose names are already taken in a formula, or are reserved words (#274).
describe('field names in formulas', () => {
    test.each([...ENGINE_NAMES, 'class', 'default', 'eval', 'let'])('a formula can ignore or read a field named %s', async (name) => {
        expect(await draft([name], '{{% return price * 2 %}}')).toBe('10');
        expect(await draft([name], `{{% return data.${name}.length %}}`)).toBe('1');
    });

    test('a condition works with a field named options', async () => {
        expect(await draft(['options'], '{{#if price condition="return price > 1"}}yes{{else}}no{{/if}}')).toBe('yes');
    });

    test('no field name stops a formula from compiling', async () => {
        const names = [...ENGINE_NAMES, ...KEYWORDS];
        expect(await draft(names, '{{% return price * 2 %}}')).toBe('10');
    });

    test('no field name stops a formula from running in a child process, in strict mode', async () => {
        const names = [...ENGINE_NAMES, ...KEYWORDS];
        expect(await draft(names, '{{% return price * 2 %}}', { childProcessJavaScriptEvaluation: true })).toBe('10');
    });

    test('now and locale are still the generation options', async () => {
        const options = { now: '2026-03-05T12:00:00.000Z', locale: 'fr' };
        expect(await draft(['now', 'locale'], '{{% return now.year() + (locale === "fr" ? 1 : 0) %}}', options)).toBe('2027');
    });

    test('other fields are still constants', async () => {
        expect(await draft(['name', 'type', 'of'], '{{% return name.length + type.length + of.length %}}')).toBe('3');
    });
});
