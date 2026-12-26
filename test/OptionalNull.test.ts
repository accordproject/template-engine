import { ModelManager } from '@accordproject/concerto-core';
import { TemplateMarkTransformer } from '@accordproject/markdown-template';
import { TemplateMarkInterpreter } from '../src';

const NS = 'test@1.0.0';

type Node = { $class: string, text?: string, value?: string, hasSome?: boolean, nodes?: Node[] };

const textOf = (node: Node): string => (node.text ?? node.value ?? '') + (node.nodes ?? []).map(textOf).join('');
const find = (node: Node, name: string): Node[] =>
    [...(node.$class.endsWith(`.${name}`) ? [node] : []), ...(node.nodes ?? []).flatMap(child => find(child, name))];

/** Drafts `{{#optional field}}` for a field of the given type. */
async function draft(type: string, some: string, values: object): Promise<{ text: string, hasSome?: boolean }> {
    const modelManager = new ModelManager();
    modelManager.addCTOModel(`namespace ${NS}
enum Colour { o RED }
concept Distance { o Double miles }
@template concept Data { o ${type} field optional }`, 'model.cto');
    const templateMark = new TemplateMarkTransformer().fromMarkdownTemplate(
        { content: `Value: {{#optional field}}${some}{{else}}none{{/optional}}.` }, modelManager, 'contract', { verbose: false });
    const agreement = (await new TemplateMarkInterpreter(modelManager, {})
        .generate(templateMark, { $class: `${NS}.Data`, ...values })).toJSON();
    return { text: textOf(agreement), hasSome: find(agreement, 'Optional')[0].hasSome };
}

describe('optional blocks over a null value', () => {
    describe.each([
        ['String', '{{this}}', 'abc', 'abc'],
        ['Double', '{{this}}', 0, '0.0'],
        ['Integer', '{{this}}', 0, '0'],
        ['Boolean', '{{this}}', false, 'false'],
        ['DateTime', '{{this}}', '2018-01-01T00:00:00.000Z', '01/01/2018'],
        ['Colour', '{{this}}', 'RED', 'RED'],
        ['Distance', '{{miles}} miles', { $class: `${NS}.Distance`, miles: 250 }, '250.0 miles'],
    ])('%s', (type, some, value, drafted) => {
        test('null drafts the else branch, as a missing value does', async () => {
            const missing = await draft(type, some, {});
            expect(missing).toEqual({ text: 'Value: none.', hasSome: false });
            expect(await draft(type, some, { field: null })).toEqual(missing);
        });

        test('a value drafts the optional text', async () => {
            expect(await draft(type, some, { field: value })).toEqual({ text: `Value: ${drafted}.`, hasSome: true });
        });
    });
});
