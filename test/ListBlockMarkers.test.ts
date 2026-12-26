import { ModelManager } from '@accordproject/concerto-core';
import { TemplateMarkTransformer } from '@accordproject/markdown-template';
import { TemplateMarkInterpreter } from '../src';

const NS = 'test@1.0.0';

type Node = { $class: string, text?: string, value?: string, type?: string, nodes?: Node[] };

const textOf = (node: Node): string => (node.text ?? node.value ?? '') + (node.nodes ?? []).map(textOf).join('');

const MODEL = `concept Item { o String name o Double price }
@template concept Data { o Item[] items o String[] words }`;
const ITEMS = [
    { $class: `${NS}.Item`, name: 'A', price: 1 },
    { $class: `${NS}.Item`, name: 'B', price: 2 }
];

/** Drafts a template that holds one list block and returns the drafted list. */
async function draftList(template: string, values: object = {}): Promise<Node> {
    const modelManager = new ModelManager();
    modelManager.addCTOModel(`namespace ${NS}\n${MODEL}`, 'model.cto');
    const templateMark = new TemplateMarkTransformer().fromMarkdownTemplate(
        { content: template }, modelManager, 'contract', { verbose: false });
    const agreement = await new TemplateMarkInterpreter(modelManager, {})
        .generate(templateMark, { $class: `${NS}.Data`, items: ITEMS, words: ['x', 'y'], ...values });
    // Document > top level clause > list
    const list = agreement.toJSON().nodes[0].nodes[0];
    expect(list.$class).toBe('org.accordproject.commonmark@0.5.0.List');
    return list;
}

/** The text of each entry, checking that every entry is an Item without an Item directly inside it. */
function entries(list: Node): string[] {
    return (list.nodes ?? []).map(item => {
        expect(item.$class).toBe('org.accordproject.commonmark@0.5.0.Item');
        expect((item.nodes ?? []).map(child => child.$class)).not.toContain('org.accordproject.commonmark@0.5.0.Item');
        return textOf(item);
    });
}

describe('list blocks whose body has list markers (#273)', () => {
    test.each([
        ['ulist', 'bullet', '{{#ulist items}}\n- Name: {{name}}\n- Price: {{price}}\n{{/ulist}}'],
        ['olist', 'ordered', '{{#olist items}}\n1. Name: {{name}}\n2. Price: {{price}}\n{{/olist}}'],
    ])('#%s drafts every marker for each item, in order', async (_block, type, template) => {
        const list = await draftList(template);
        expect(list.type).toBe(type);
        expect(entries(list)).toEqual(['Name: A', 'Price: 1.0', 'Name: B', 'Price: 2.0']);
    });

    test('drafts every marker for each primitive value', async () => {
        const list = await draftList('{{#ulist words}}\n- one {{this}}\n- two {{this}}\n{{/ulist}}');
        expect(entries(list)).toEqual(['one x', 'two x', 'one y', 'two y']);
    });

    test('drafts markers of a different kind, which Markdown parses as a second list', async () => {
        const list = await draftList('{{#ulist items}}\n- Name: {{name}}\n\n* Price: {{price}}\n{{/ulist}}');
        expect(entries(list)).toEqual(['Name: A', 'Price: 1.0', 'Name: B', 'Price: 2.0']);
    });

    test('keeps text after the markers in the entry before it', async () => {
        const list = await draftList('{{#ulist items}}\n- Name: {{name}}\n\nPrice: {{price}}\n{{/ulist}}');
        expect(entries(list)).toEqual(['Name: APrice: 1.0', 'Name: BPrice: 2.0']);
    });

    test('drafts one entry for each item when there is one marker', async () => {
        const list = await draftList('{{#ulist items}}\n- Name: {{name}}\n{{/ulist}}');
        expect(entries(list)).toEqual(['Name: A', 'Name: B']);
    });

    test('keeps a nested list inside its entry', async () => {
        const list = await draftList('{{#ulist items}}\n- Name: {{name}}\n  - Price: {{price}}\n{{/ulist}}');
        expect(entries(list)).toEqual(['Name: APrice: 1.0', 'Name: BPrice: 2.0']);
    });

    test('drafts no entries for an empty array', async () => {
        const list = await draftList('{{#ulist items}}\n- Name: {{name}}\n- Price: {{price}}\n{{/ulist}}', { items: [] });
        expect(entries(list)).toEqual([]);
    });
});
