import { ModelManager } from '@accordproject/concerto-core';
import { TemplateMarkTransformer } from '@accordproject/markdown-template';
import { TemplateMarkInterpreter } from '../src';

const NS = 'test@1.0.0';

type Node = { text?: string, value?: string, nodes?: Node[] };

const textOf = (node: Node): string => (node.text ?? node.value ?? '') + (node.nodes ?? []).map(textOf).join('');

const PARTY = { $class: `${NS}.Party`, name: 'Ada' };

/** Drafts a template and returns its text. */
async function draft(content: string, values: object = {}): Promise<string> {
    const modelManager = new ModelManager();
    modelManager.addCTOModel(`namespace ${NS}
concept Party { o String name }
@template concept Data {
  o Boolean yes
  o Boolean no
  o String title
  o String note optional
  o String missing optional
  o Party party optional
  o Party missingParty optional
}`, 'model.cto');
    const templateMark = new TemplateMarkTransformer().fromMarkdownTemplate(
        { content }, modelManager, 'contract', { verbose: false });
    const agreement = await new TemplateMarkInterpreter(modelManager, {}).generate(templateMark,
        { $class: `${NS}.Data`, yes: true, no: false, title: 'T', note: 'N', party: PARTY, ...values });
    return textOf(agreement.toJSON());
}

const condition = (code: string) => `{{#if yes condition="${code}"}}YES{{else}}NO{{/if}}`;

describe('blocks and code inside a conditional or optional block (#311)', () => {
    describe.each([
        ['#if', (body: string) => `{{#if yes}}${body}{{else}}unused{{/if}}`],
        ['the else of #if', (body: string) => `{{#if no}}unused{{else}}${body}{{/if}}`],
        ['#optional on a String', (body: string) => `{{#optional note}}${body}{{else}}unused{{/optional}}`],
        ['the else of #optional on a String', (body: string) => `{{#optional missing}}unused{{else}}${body}{{/optional}}`],
        ['#if inside #optional', (body: string) => `{{#optional note}}{{#if yes}}${body}{{/if}}{{/optional}}`],
        ['the else of #optional inside #if', (body: string) => `{{#if yes}}{{#optional missing}}unused{{else}}${body}{{/optional}}{{/if}}`],
    ])('in %s', (_place, wrap) => {
        test('a condition decides which text is drafted', async () => {
            expect(await draft(wrap(condition("return title === 'T'")))).toBe('YES');
            expect(await draft(wrap(condition("return title === 'U'")))).toBe('NO');
        });

        test('a formula is drafted', async () => {
            expect(await draft(wrap('{{% return title.length + 41 %}}'))).toBe('42');
        });

        test('#with finds its properties', async () => {
            expect(await draft(wrap('{{#with party}}{{name}}{{/with}}'))).toBe('Ada');
        });

        test('#optional drafts a scalar, a concept and a missing value', async () => {
            expect(await draft(wrap('{{#optional note}}{{this}}{{else}}none{{/optional}}'))).toBe('N');
            expect(await draft(wrap('{{#optional party}}{{name}}{{else}}none{{/optional}}'))).toBe('Ada');
            expect(await draft(wrap('{{#optional missingParty}}{{name}}{{else}}none{{/optional}}'))).toBe('none');
        });
    });

    test('a formula in the else of #optional on a concept is drafted', async () => {
        expect(await draft('{{#optional missingParty}}unused{{else}}{{% return title.length %}}{{/optional}}')).toBe('1');
    });

    test('each block keeps its own result when several are nested side by side', async () => {
        const block = (n: number) => `{{#if yes}}{{% return ${n} %}}{{else}}{{% return -${n} %}}{{/if}}`;
        expect(await draft(`{{% return 0 %}}${block(1)}${block(2)}{{#if no}}x{{else}}${block(3)}{{/if}}`)).toBe('0123');
    });
});
