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

import { ModelManager } from '@accordproject/concerto-core';
import { TemplateMarkTransformer } from '@accordproject/markdown-template';
import { TemplateMarkInterpreter } from '../src';
import type { TemplateData } from '../src/TemplateMarkNodes';

const NS = 'test@1.0.0';

// The template's own note, other and item2 are optional. The note of an Item is required.
const MODEL = `namespace ${NS}
concept Item {
  o String note
}
@template
concept Data {
  o String note optional
  o String other optional
  o Item item
  o Item item2 optional
  o Item[] items
}`;

const item = { $class: `${NS}.Item`, note: 'inner' };
const DATA = { $class: `${NS}.Data`, item, item2: item, items: [item] };
const UNGUARDED = 'Optional properties used without guards: note';

type Node = { text?: string, value?: string, nodes?: Node[] };
const textOf = (node: Node): string => (node.text ?? node.value ?? '') + (node.nodes ?? []).map(textOf).join('');

async function draft(template: string, data: TemplateData = DATA): Promise<string> {
    const modelManager = new ModelManager();
    modelManager.addCTOModel(MODEL, 'model.cto');
    const templateMark = new TemplateMarkTransformer().fromMarkdownTemplate(
        { content: template }, modelManager, 'contract', { verbose: false });
    const agreement = await new TemplateMarkInterpreter(modelManager, {}).generate(templateMark, data);
    return textOf(agreement.toJSON());
}

// Optional properties must be guarded, but only where the name refers to one (#275).
describe('optional property guards', () => {
    test.each([
        ['with', '{{#with item}}{{note}}{{/with}}'],
        ['ulist', '{{#ulist items}}\n- {{note}}\n{{/ulist}}'],
        ['olist', '{{#olist items}}\n1. {{note}}\n{{/olist}}'],
        ['clause', '{{#clause item}}\n{{note}}\n{{/clause}}'],
        ['optional', '{{#optional item2}}{{note}}{{/optional}}'],
    ])('accepts a required property in #%s that shares its name with an optional one', async (_block, template) => {
        expect(await draft(template)).toBe('inner');
    });

    test.each([
        ['if in if', '{{#if note}}{{#if note}}a{{/if}}{{note}}{{/if}}'],
        ['optional in if', '{{#if note}}{{#optional note}}a{{/optional}}{{note}}{{/if}}'],
        ['another guard in if', '{{#if note}}{{#if other}}x{{else}}a{{/if}}{{note}}{{/if}}'],
    ])('accepts an optional property after a nested guard: %s', async (_case, template) => {
        expect(await draft(template, { ...DATA, note: 'b' })).toBe('ab');
    });

    test.each([
        ['no guard', '{{note}}'],
        ['after its guard', '{{#if note}}a{{/if}}{{note}}'],
        ['after a nested guard and its outer guard', '{{#if note}}{{#if note}}a{{/if}}{{/if}}{{note}}'],
        ['in a guard for another property', '{{#if other}}{{note}}{{/if}}'],
        ['after a block with a property of the same name', '{{#with item}}{{note}}{{/with}}{{note}}'],
        ['in the else of an optional object', '{{#optional item2}}a{{else}}{{note}}{{/optional}}'],
    ])('rejects an unguarded optional property: %s', async (_case, template) => {
        await expect(draft(template, { ...DATA, note: 'b' })).rejects.toThrow(UNGUARDED);
    });
});
