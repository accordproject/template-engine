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
import { transform } from '@accordproject/markdown-transform';
import { TemplateMarkInterpreter } from '../src';

const NS = 'test.relationship@1.0.0';

const MODEL = `
namespace ${NS}

participant Company identified by name {
  o String name
}

concept Shipment {
  --> Company carrier
}

@template
concept TemplateData {
  --> Company buyer
  --> Company[] witnesses
  --> Company agent optional
  o Shipment shipment
  o Shipment[] shipments
  o Company owner
  o String note
}`;

const uri = (id: string) => `resource:${NS}.Company#${id}`;

const DATA = {
    $class: `${NS}.TemplateData`,
    buyer: uri('Steve'),
    witnesses: [uri('Ann'), uri('Acme%20Corp.')],
    agent: uri('Dan'),
    shipment: { $class: `${NS}.Shipment`, carrier: uri('Fast%20Freight') },
    shipments: [
        { $class: `${NS}.Shipment`, carrier: uri('Road') },
        { $class: `${NS}.Shipment`, carrier: uri('Rail') },
    ],
    owner: { $class: `${NS}.Company`, name: 'Olive' },
    note: uri('Steve'),
};

async function render(template: string, format: string, data: Record<string, unknown> & { $class: string } = DATA): Promise<string> {
    const modelManager = new ModelManager();
    modelManager.addCTOModel(MODEL);
    const templateMark = new TemplateMarkTransformer().fromMarkdownTemplate(
        { content: template }, modelManager, 'contract', { verbose: false });
    const agreementMark = await new TemplateMarkInterpreter(modelManager, {}).generate(templateMark, data, { locale: 'en' });
    return (await transform(agreementMark.toJSON(), 'ciceromark', ['ciceromark_unquoted', format])).trim();
}

describe('relationship drafting', () => {
    test.each([
        ['a variable', '{{buyer}} pays.', 'Steve pays.'],
        ['a variable in a block', '{{#with shipment}}{{carrier}}{{/with}} pays.', 'Fast Freight pays.'],
        ['a guarded optional', '{{#if agent}}{{agent}}{{/if}} pays.', 'Dan pays.'],
        ['a join', '{{#join witnesses}}{{/join}} pay.', 'Ann and Acme Corp. pay.'],
    ])('should write the identifier for %s', async (_name, template, expected) => {
        expect(await render(template, 'markdown')).toBe(expected);
        expect(await render(template, 'html')).not.toContain('resource:');
    });

    test.each([
        ['an encoded identifier', uri('A%23B%2050%25'), 'A#B 50%'],
        ['a URI without the scheme', `${NS}.Company#Bob`, 'Bob'],
        ['only an identifier', 'Bob', 'Bob'],
    ])('should accept %s', async (_name, buyer, expected) => {
        expect(await render('{{buyer}}', 'plaintext', { ...DATA, buyer })).toBe(expected);
    });

    test('should not change a string that looks like a relationship', async () => {
        expect(await render('{{note}}', 'markdown')).toBe(uri('Steve'));
    });

    test('should not change a resource that is not a relationship', async () => {
        expect(await render('{{owner}}', 'markdown')).toContain('"name":"Olive"');
    });

    test('should write the identifier for each list item', async () => {
        const text = await render('{{#ulist shipments}}\n{{carrier}}\n{{/ulist}}', 'markdown');
        expect(text).toContain('Road');
        expect(text).toContain('Rail');
        expect(text).not.toContain('resource:');
    });
});
