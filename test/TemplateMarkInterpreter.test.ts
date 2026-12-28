import { ModelManager } from '@accordproject/concerto-core';
import { CommonMarkModel, CommonMarkTransformer } from '@accordproject/markdown-common';
import { transform } from '@accordproject/markdown-transform';
import { TemplateCompilationError, TemplateMarkInterpreter } from '../src';
import { TemplateMarkTransformer } from '@accordproject/markdown-template';
import { readFileSync, readdirSync } from 'fs';
import * as path from 'path';

const CLAUSE_LIBRARY = {
    'clauses': [
        {
            'category': 'reference',
            'author': 'Dan',
            'body': 'Dad jokes',
            'risk': 8.95
        },
        {
            'category': 'reference',
            'author': 'Dan',
            'body': 'Programming for fun and profit',
            'risk': 1.95
        },
        {
            'category': 'onboarding',
            'author': 'Peter',
            'body': 'Legal stuff',
            'risk': 2.95
        },
        {
            'category': 'offboarding',
            'author': 'Matt',
            'body': 'All goodness',
            'risk': 4.95
        }
    ]
};

const GOOD_TEMPLATES_ROOT = './test/templates/good';
const BAD_TEMPLATES_ROOT = './test/templates/bad';
const MONEY_MODEL_FILES = [
    '@models.accordproject.org.money@0.3.0.cto',
    '@models.accordproject.org.money@1.0.0.cto'
];

describe('templatemark interpreter', () => {
    jest.setTimeout(30000);
    const goodTemplates: Array<{ name: string, content: string }> = readdirSync(GOOD_TEMPLATES_ROOT).map(dir => {
        return {
            name: dir,
            content: readFileSync(path.join(GOOD_TEMPLATES_ROOT, dir, 'template.md'), 'utf-8')
        };
    });

    goodTemplates.forEach(function (template) {
        if(template.name === 'foreach') return; // currently broken!!

        test(`should generate ${template.name}`, async () => {
            const templateName = path.parse(template.name).name;

            /**
             * Define the data model for the template. The model must have a concept with
             * the @template decorator. The types of properties allow the template to be
             * type-checked.
            */
            const model = readFileSync(`${GOOD_TEMPLATES_ROOT}/${templateName}/model.cto`, 'utf-8');

            /**
             * Load the template, rich-text with variables, conditional sections etc
             */
            const templateMarkup = readFileSync(`${GOOD_TEMPLATES_ROOT}/${templateName}/template.md`, 'utf-8');

            /**
             * Define the data we will merge with the template - an instance of the template model
             */
            const data = JSON.parse(readFileSync(`${GOOD_TEMPLATES_ROOT}/${templateName}/data.json`, 'utf-8'));

            const modelManager = new ModelManager();
            MONEY_MODEL_FILES.forEach(file => {
                modelManager.addCTOModel(readFileSync(path.join(__dirname, 'models', file), 'utf-8'), file);
            });
            modelManager.addCTOModel(model);
            const engine = new TemplateMarkInterpreter(modelManager, CLAUSE_LIBRARY);

            const templateMarkTransformer = new TemplateMarkTransformer();

            const templateMarkDom = templateMarkTransformer.fromMarkdownTemplate({ content: templateMarkup }, modelManager, 'contract', { verbose: false });
            // console.log(JSON.stringify(templateMarkDom, null, 2));

            // execute without sandbox
            const now = '2023-03-17T00:00:00.000Z';
            const ciceroMark = await engine.generate(templateMarkDom, data, {now, locale: 'en'});
            expect(ciceroMark.getFullyQualifiedType()).toBe(`${CommonMarkModel.NAMESPACE}.Document`);
            expect(ciceroMark.toJSON()).toMatchSnapshot();

            // check we get the same result when we execute with sandbox
            const ciceroMarkSandbox = await engine.generate(templateMarkDom, data, {now, locale: 'en', childProcessJavaScriptEvaluation: true});
            expect(ciceroMarkSandbox.toJSON()).toStrictEqual(ciceroMark.toJSON());
        });
    });

    const badTemplates: Array<{ name: string, content: string }> = readdirSync(BAD_TEMPLATES_ROOT).map(dir => {
        return {
            name: dir,
            content: readFileSync(path.join(BAD_TEMPLATES_ROOT, dir, 'template.md'), 'utf-8')
        };
    });

    badTemplates.forEach(function (template) {
        test(`should fail to generate ${template.name}`, async () => {
            const templateName = path.parse(template.name).name;
            const model = readFileSync(`${BAD_TEMPLATES_ROOT}/${templateName}/model.cto`, 'utf-8');
            const templateMarkup = readFileSync(`${BAD_TEMPLATES_ROOT}/${templateName}/template.md`, 'utf-8');
            const data = JSON.parse(readFileSync(`${BAD_TEMPLATES_ROOT}/${templateName}/data.json`, 'utf-8'));
            const modelManager = new ModelManager();
            modelManager.addCTOModel(model);
            const engine = new TemplateMarkInterpreter(modelManager, CLAUSE_LIBRARY);

            const f = async () => {
                const templateMarkTransformer = new TemplateMarkTransformer();
                const templateMarkDom = templateMarkTransformer.fromMarkdownTemplate({ content: templateMarkup }, modelManager, 'contract', { verbose: false });
                const now = '2023-03-17T00:00:00.000Z';
                return engine.generate(templateMarkDom, data, {now});
            };
            const err = await f().then(() => undefined, e => e);
            expect(err).toBeInstanceOf(Error);
            expect(err).toMatchSnapshot();
            if (err instanceof TemplateCompilationError) {
                expect(err.errors).toMatchSnapshot('compilation errors');
            }
        });
    });

    // Regression for https://github.com/accordproject/template-engine/issues/145.
    // When a {{#ulist}} / {{#olist}} body contains direct variable references with no
    // leading list marker, the markdown parser produces a Paragraph (not a List/Item
    // wrapping) under the ListBlockDefinition. The recursion must still descend into the
    // per-iteration template and resolve those variables against each array element.
    /* eslint-disable @typescript-eslint/no-explicit-any */
    describe('issue #145: direct variable references inside ulist/olist', () => {
        const MODEL = `namespace volumediscount@1.0.0
concept VolumeDiscount {
    o Double volumeAbove
    o Double rate
}
@template
concept TemplateData {
    o VolumeDiscount[] volumeDiscounts
}`;
        const DATA = {
            $class: 'volumediscount@1.0.0.TemplateData',
            volumeDiscounts: [
                { $class: 'volumediscount@1.0.0.VolumeDiscount', volumeAbove: 100, rate: 5 },
                { $class: 'volumediscount@1.0.0.VolumeDiscount', volumeAbove: 500, rate: 10 },
            ]
        };
        const LIST_CASES: Array<['ulist' | 'olist', 'bullet' | 'ordered']> = [
            ['ulist', 'bullet'],
            ['olist', 'ordered'],
        ];

        async function renderList(content: string): Promise<any> {
            const modelManager = new ModelManager();
            modelManager.addCTOModel(MODEL);
            const engine = new TemplateMarkInterpreter(modelManager, {});
            const templateMarkTransformer = new TemplateMarkTransformer();
            const templateMarkDom = templateMarkTransformer.fromMarkdownTemplate(
                { content }, modelManager, 'clause', { verbose: false });
            const ciceroMark = await engine.generate(templateMarkDom, DATA, { now: '2023-03-17T00:00:00.000Z' });
            const json: any = ciceroMark.toJSON();
            const found: any[] = [];
            (function walk(n: any) {
                if (!n) return;
                if (n.$class === `${CommonMarkModel.NAMESPACE}.List`) found.push(n);
                if (Array.isArray(n.nodes)) n.nodes.forEach(walk);
            })(json);
            return found[0];
        }

        // Asserts the rendered List has one Item per array element, each containing the
        // variable's drafted value. Both ulist and olist hit the same code path.
        async function expectVariablesResolved(content: string, listType: 'bullet' | 'ordered') {
            const list = await renderList(content);
            expect(list).toBeDefined();
            expect(list.type).toBe(listType);
            expect(list.nodes).toHaveLength(2);
            const collectVariables = (item: any): Array<{ name: string, value: string }> => {
                const out: Array<{ name: string, value: string }> = [];
                (function walk(n: any) {
                    if (!n) return;
                    if (n.$class === 'org.accordproject.ciceromark@0.6.0.Variable') {
                        out.push({ name: n.name, value: n.value });
                    }
                    if (Array.isArray(n.nodes)) n.nodes.forEach(walk);
                })(item);
                return out;
            };
            expect(collectVariables(list.nodes[0])).toEqual([
                { name: 'volumeAbove', value: '100.0' },
                { name: 'rate', value: '5.0' },
            ]);
            expect(collectVariables(list.nodes[1])).toEqual([
                { name: 'volumeAbove', value: '500.0' },
                { name: 'rate', value: '10.0' },
            ]);
        }

        // Failure mode A: a VariableDefinition is the very first inline node, which
        // triggered `getJsonPath` to throw `Paths must be supplied`.
        test.each(LIST_CASES)('%s body starting with a variable does not throw and resolves values', async (templateListType, renderedListType) => {
            await expectVariablesResolved(
                `{{#${templateListType} volumeDiscounts}}\n{{volumeAbove}} units at {{rate}}%\n{{/${templateListType}}}\n`,
                renderedListType
            );
        });

        // Failure mode B: leading text means no throw, but Items were silently empty.
        test.each(LIST_CASES)('%s body with leading text yields populated items', async (templateListType, renderedListType) => {
            await expectVariablesResolved(
                `{{#${templateListType} volumeDiscounts}}\nAbove {{volumeAbove}} units: {{rate}}% off\n{{/${templateListType}}}\n`,
                renderedListType
            );
        });
    });

    describe('multi-block list bodies', () => {
        const MODEL = `namespace listbody@1.0.0
concept Entry {
    o String first
    o String second
}
@template
concept TemplateData {
    o Entry[] entries
    o String[] names
}`;
        const DATA = {
            $class: 'listbody@1.0.0.TemplateData',
            entries: [
                { $class: 'listbody@1.0.0.Entry', first: 'alpha', second: 'A2' },
                { $class: 'listbody@1.0.0.Entry', first: 'beta', second: 'B2' },
            ],
            names: ['alpha', 'beta'],
        };
        const LIST_CASES: Array<['ulist' | 'olist', 'bullet' | 'ordered']> = [
            ['ulist', 'bullet'],
            ['olist', 'ordered'],
        ];
        const cm = (type: string) => `${CommonMarkModel.NAMESPACE}.${type}`;
        const text = (node: any): string => node.value ?? node.text ?? (node.nodes ?? []).map(text).join('');
        const itemBodies = (list: any) => list.nodes.map((item: any) => ({
            $class: item.$class,
            blocks: item.nodes.map((block: any) => ({ $class: block.$class, text: text(block) })),
        }));

        async function renderBody(kind: 'ulist' | 'olist', body: string, wrapped = false, data = DATA, field = 'entries') {
            const modelManager = new ModelManager();
            modelManager.addCTOModel(MODEL);
            const marker = kind === 'ulist' ? '- ' : '1. ';
            const content = wrapped
                ? body.split('\n').map((line, index) => index === 0 ? marker + line : line ? '   ' + line : '').join('\n')
                : body;
            const templateMark = new TemplateMarkTransformer().fromMarkdownTemplate(
                { content: `{{#${kind} ${field}}}\n${content}\n{{/${kind}}}` }, modelManager, 'contract');
            const agreement = await new TemplateMarkInterpreter(modelManager, {}).generate(templateMark, data);
            const json = agreement.toJSON();
            const list = json.nodes[0].nodes[0];
            const markdown = await transform(json, 'ciceromark', ['ciceromark_unquoted', 'markdown'], null, {});
            const rendered = new CommonMarkTransformer().fromMarkdown(markdown);
            expect(list.$class).toBe(cm('List'));
            return { list, markdown, rendered };
        }

        test.each(LIST_CASES)('%s preserves formatted paragraphs and per-element values', async (kind, listType) => {
            const body = '**First: {{first}}**\n\nSecond: [{{second}}](https://example.test) with *emphasis* and `code`';
            const result = await renderBody(kind, body);
            const wrapped = await renderBody(kind, body, true);
            const expectedItems = DATA.entries.map(entry => ({
                $class: cm('Item'),
                blocks: [
                    { $class: cm('Paragraph'), text: `First: ${entry.first}` },
                    { $class: cm('Paragraph'), text: `Second: ${entry.second} with emphasis and code` },
                ],
            }));
            expect({ agreement: itemBodies(result.list), markdown: itemBodies(result.rendered.nodes[0]) })
                .toEqual({ agreement: expectedItems, markdown: expectedItems });
            expect(result.list.type).toBe(listType);
            result.list.nodes.forEach((item: any) => {
                expect(item.nodes[0].nodes[0].$class).toBe(cm('Strong'));
                expect(item.nodes[1].nodes.map((node: any) => node.$class))
                    .toEqual(['Text', 'Link', 'Text', 'Emph', 'Text', 'Code'].map(cm));
            });
            expect(result.list).toEqual(wrapped.list);
            expect(result.markdown).toBe(wrapped.markdown);
        });

        test.each(LIST_CASES)('%s preserves static nested blocks after the first paragraph', async (kind) => {
            for (const [suffix, blockType] of [
                ['> Quote: {{second}}', 'BlockQuote'],
                ['- Child: {{second}}', 'List'],
            ]) {
                const body = `First: {{first}}\n\n${suffix}`;
                const result = await renderBody(kind, body);
                const wrapped = await renderBody(kind, body, true);
                for (const list of [result.list, result.rendered.nodes[0]]) {
                    expect(list.nodes).toHaveLength(DATA.entries.length);
                    list.nodes.forEach((item: any, index: number) => {
                        expect(item.$class).toBe(cm('Item'));
                        expect(item.nodes.map((node: any) => node.$class)).toEqual([cm('Paragraph'), cm(blockType)]);
                        expect(text(item.nodes[0])).toBe(`First: ${DATA.entries[index].first}`);
                        expect(text(item.nodes[1])).toBe(`${blockType === 'List' ? 'Child' : 'Quote'}: ${DATA.entries[index].second}`);
                        expect(item.nodes[1].nodes[0].$class).toBe(cm(blockType === 'List' ? 'Item' : 'Paragraph'));
                    });
                }
                expect(result.list).toEqual(wrapped.list);
                expect(result.markdown).toBe(wrapped.markdown);
            }
        });

        test.each(LIST_CASES)('%s preserves multiple paragraphs for primitive array elements', async (kind) => {
            const result = await renderBody(kind, 'First: {{this}}\n\nSecond: {{this}}', false, DATA, 'names');
            const expectedItems = DATA.names.map(name => ({
                $class: cm('Item'),
                blocks: [
                    { $class: cm('Paragraph'), text: `First: ${name}` },
                    { $class: cm('Paragraph'), text: `Second: ${name}` },
                ],
            }));
            expect({ agreement: itemBodies(result.list), markdown: itemBodies(result.rendered.nodes[0]) })
                .toEqual({ agreement: expectedItems, markdown: expectedItems });
        });

        test.each(LIST_CASES)('%s emits no items for an empty array', async (kind) => {
            const body = 'First: {{first}}\n\nSecond: {{second}}';
            for (const wrapped of [false, true]) {
                const result = await renderBody(kind, body, wrapped, { ...DATA, entries: [] });
                expect(result.list.nodes).toEqual([]);
                expect(result.markdown).toBe('');
                expect(result.rendered).toEqual(new CommonMarkTransformer().fromMarkdown(''));
            }
        });
    });

    // Variables typed by a scalar declaration are drafted as the primitive it extends.
    describe('scalar declarations', () => {
        const NS = 'test@1.0.0';
        const MODEL = `namespace ${NS}
scalar Name extends String
scalar Age extends Integer
scalar Units extends Long
scalar Rate extends Double
scalar Signed extends DateTime
scalar Active extends Boolean
@template
concept TemplateData {
    o String name
    o Name partner
    o Age age
    o Units units
    o Rate rate
    o Signed signed
    o Active active
    o Name[] partners
    o Age[] ages
    o Signed[] dates
    o Name nickname optional
}`;
        const DATA = {
            $class: `${NS}.TemplateData`,
            name: 'Bob',
            partner: 'Ann',
            age: 42,
            units: 1234567,
            rate: 2,
            signed: '2024-03-05T00:00:00.000Z',
            active: true,
            partners: ['Ann', 'Ben'],
            ages: [1, 2],
            dates: ['2024-03-05T00:00:00.000Z'],
            nickname: 'Annie'
        };

        function createEngine(): { modelManager: ModelManager, engine: TemplateMarkInterpreter } {
            const modelManager = new ModelManager();
            modelManager.addCTOModel(MODEL);
            return { modelManager, engine: new TemplateMarkInterpreter(modelManager, {}) };
        }

        function collectText(node: any, out: string[] = []): string[] {
            if (typeof node.text === 'string') out.push(node.text);
            if (typeof node.value === 'string') out.push(node.value);
            (node.nodes || []).forEach((child: any) => collectText(child, out));
            return out;
        }

        async function render(markup: string): Promise<string> {
            const { modelManager, engine } = createEngine();
            const templateMarkDom = new TemplateMarkTransformer().fromMarkdownTemplate({ content: markup }, modelManager, 'contract', { verbose: false });
            const ciceroMark = await engine.generate(templateMarkDom, DATA, { now: '2023-03-17T00:00:00.000Z', locale: 'en' });
            return collectText(ciceroMark.toJSON()).join('');
        }

        test.each([
            ['a String', '{{partner}}', 'Ann'],
            ['an Integer', '{{age}}', '42'],
            ['a Double', '{{rate}}', '2.0'],
            ['a DateTime', '{{signed}}', '03/05/2024'],
            ['a Boolean', '{{active}}', 'true'],
            ['a formatted Long', '{{units as "0,0"}}', '1,234,567'],
            ['a formatted Double', '{{rate as "0,0.00"}}', '2.00'],
            ['a formatted DateTime', '{{signed as "MMMM DD, YYYY"}}', 'March 05, 2024'],
        ])('should draft a scalar extending %s', async (_name, markup, expected) => {
            expect(await render(markup)).toBe(expected);
        });

        test.each([
            ['String', '{{#join partners}}{{/join}}', 'Ann and Ben'],
            ['Integer', '{{#join ages}}{{/join}}', '1 and 2'],
            ['DateTime', '{{#join dates}}{{/join}}', '03/05/2024'],
        ])('should join an array of scalars extending %s', async (_name, markup, expected) => {
            expect(await render(markup)).toBe(expected);
        });

        test('should resolve named variables inside an optional scalar from the parent data', async () => {
            const { engine } = createEngine();
            const TM = 'org.accordproject.templatemark@0.5.0';
            const templateMark = {
                $class: `${CommonMarkModel.NAMESPACE}.Document`,
                xmlns: 'http://commonmark.org/xml/1.0',
                nodes: [{
                    $class: `${TM}.ClauseDefinition`,
                    name: 'top',
                    elementType: `${NS}.TemplateData`,
                    nodes: [{
                        $class: `${CommonMarkModel.NAMESPACE}.Paragraph`,
                        nodes: [{
                            $class: `${TM}.OptionalDefinition`,
                            name: 'nickname',
                            elementType: `${NS}.Name`,
                            whenSome: [{ $class: `${TM}.VariableDefinition`, name: 'name', elementType: 'String' }],
                            whenNone: []
                        }]
                    }]
                }]
            };
            const ciceroMark = await engine.generate(templateMark, DATA, { now: '2023-03-17T00:00:00.000Z' });
            expect(collectText(ciceroMark.toJSON()).join('')).toBe('Bob');
        });
    });

    // Optional blocks guarding scalar values (primitives and enums) have no property
    // scope to navigate into: named variables inside them resolve from the parent data
    // context, while {{this}} refers to the optional value itself. The TemplateMark is
    // built by hand because the parser does not yet accept named variables (or enum
    // {{this}}) inside scalar optionals.
    describe('scalar optional blocks', () => {
        const NS = 'test@1.0.0';
        const MODEL = `namespace ${NS}
enum Color {
    o RED
    o GREEN
}
concept Person {
    o String name
    o Integer age optional
}
@template
concept TemplateData {
    o String name
    o Integer age optional
    o Color favoriteColor optional
    o Person person optional
}`;
        const DATA = {
            $class: `${NS}.TemplateData`,
            name: 'Bob',
            age: 30,
            favoriteColor: 'GREEN',
            person: { $class: `${NS}.Person`, name: 'Alice', age: 25 }
        };
        const TM = 'org.accordproject.templatemark@0.5.0';
        const text = (t: string) => ({ $class: `${CommonMarkModel.NAMESPACE}.Text`, text: t });
        const variable = (name: string, elementType: string) => ({ $class: `${TM}.VariableDefinition`, name, elementType });
        const enumVariable = (name: string) => ({ $class: `${TM}.EnumVariableDefinition`, name, elementType: `${NS}.Color`, enumValues: ['RED', 'GREEN'] });
        const optional = (name: string, elementType: string, whenSome: any[]) => ({
            $class: `${TM}.OptionalDefinition`, name, elementType, whenSome, whenNone: [text('none')]
        });

        async function render(nodes: any[]): Promise<string> {
            const modelManager = new ModelManager();
            modelManager.addCTOModel(MODEL);
            const engine = new TemplateMarkInterpreter(modelManager, {});
            const templateMark = {
                $class: `${CommonMarkModel.NAMESPACE}.Document`,
                xmlns: 'http://commonmark.org/xml/1.0',
                nodes: [{
                    $class: `${TM}.ClauseDefinition`,
                    name: 'top',
                    elementType: `${NS}.TemplateData`,
                    nodes: [{ $class: `${CommonMarkModel.NAMESPACE}.Paragraph`, nodes }]
                }]
            };
            const ciceroMark = await engine.generate(templateMark, DATA, { now: '2023-03-17T00:00:00.000Z' });
            const out: string[] = [];
            (function walk(n: any) {
                if (!n) return;
                if (typeof n.text === 'string') out.push(n.text);
                if (typeof n.value === 'string') out.push(n.value);
                if (Array.isArray(n.nodes)) n.nodes.forEach(walk);
            })(ciceroMark.toJSON());
            return out.join('');
        }

        test('named variables resolve from the parent context inside a primitive optional', async () => {
            expect(await render([optional('age', 'Integer', [variable('name', 'String'), text(' is '), variable('age', 'Integer')])]))
                .toBe('Bob is 30');
        });

        test('{{this}} still refers to the value of a primitive optional', async () => {
            expect(await render([optional('age', 'Integer', [text('Age '), variable('this', 'Integer')])]))
                .toBe('Age 30');
        });

        test('named variables and {{this}} resolve inside an enum optional', async () => {
            expect(await render([optional('favoriteColor', `${NS}.Color`, [enumVariable('favoriteColor'), text(' / '), enumVariable('this')])]))
                .toBe('GREEN / GREEN');
        });

        test('primitive optionals nested in an object optional resolve against the object', async () => {
            expect(await render([optional('person', `${NS}.Person`, [
                variable('name', 'String'),
                optional('age', 'Integer', [text(' '), variable('age', 'Integer'), text(' '), variable('this', 'Integer')])
            ])])).toBe('Alice 25 25');
        });
    });

    // Regression for https://github.com/accordproject/template-engine/issues/314.
    describe('with blocks stay in the surrounding text', () => {
        const NS = 'test@1.0.0';
        const MODEL = `namespace ${NS}
concept Address {
    o String street
    o String city
}
concept Company {
    o String name
    o Address address
}
@template
concept TemplateData {
    o Address address
    o Company company
    o Company buyer optional
    o Company[] sellers
}`;
        const address = (street: string, city: string) => ({ $class: `${NS}.Address`, street, city });
        const company = (name: string, city: string) => ({ $class: `${NS}.Company`, name, address: address('1 High St', city) });
        const DATA = {
            $class: `${NS}.TemplateData`,
            address: address('5 Rue A', 'Paris'),
            company: company('Acme', 'Rome'),
            buyer: company('Bolt', 'Oslo'),
            sellers: [company('Coil', 'Lima'), company('Dyno', 'Cairo')]
        };

        async function draft(content: string): Promise<any> {
            const modelManager = new ModelManager();
            modelManager.addCTOModel(MODEL);
            const templateMark = new TemplateMarkTransformer().fromMarkdownTemplate({ content }, modelManager, 'contract');
            return (await new TemplateMarkInterpreter(modelManager, {}).generate(templateMark, DATA)).toJSON();
        }

        test.each<[string, string, string]>([
            ['in a sentence', 'We ship to {{#with address}}{{street}}, {{city}}{{/with}} today.', 'We ship to 5 Rue A, Paris today.'],
            ['in a heading', '# Ship to {{#with address}}{{city}}{{/with}} today', 'Ship to Paris today\n===='],
            ['in another with block', 'Sold by {{#with company}}{{name}} ({{#with address}}{{city}}{{/with}}){{/with}} today.', 'Sold by Acme (Rome) today.'],
            ['in an optional block', 'Sold {{#optional buyer}}to {{#with address}}{{city}}{{/with}} only{{else}}{{/optional}} today.', 'Sold to Oslo only today.'],
            ['in a list item', '{{#ulist sellers}}\n- From {{#with address}}{{city}}{{/with}} today\n{{/ulist}}', '-  From Lima today\n-  From Cairo today'],
            ['when empty', 'A {{#with address}}{{/with}} b.', 'A  b.'],
            ['on consecutive lines', '{{#with address}}{{city}}{{/with}}\n{{#with company}}{{name}}{{/with}}', 'Paris\nAcme'],
        ])('%s', async (_, content, expected) => {
            expect(await transform(await draft(content), 'ciceromark', ['markdown'], {}, {})).toBe(expected);
        });

        test('leaves no with block or extra paragraph in the agreement', async () => {
            const agreement = await draft('We ship to {{#with address}}{{city}}{{/with}} today.');
            const sentence = agreement.nodes[0].nodes[0];
            expect(sentence.$class).toBe(`${CommonMarkModel.NAMESPACE}.Paragraph`);
            expect(sentence.nodes.map((node: any) => node.text ?? node.value)).toEqual(['We ship to ', 'Paris', ' today.']);
        });

        // the model allows a block without nodes; the markdown parser always adds an empty array
        test('drafts nothing for a with block that has no nodes', async () => {
            const modelManager = new ModelManager();
            modelManager.addCTOModel(MODEL);
            const templateMark = new TemplateMarkTransformer().fromMarkdownTemplate({ content: 'A {{#with address}}{{/with}} b.' }, modelManager, 'contract');
            delete templateMark.nodes[0].nodes[0].nodes[1].nodes;
            const agreement = (await new TemplateMarkInterpreter(modelManager, {}).generate(templateMark, DATA)).toJSON();
            expect(agreement.nodes[0].nodes[0].nodes.map((node: any) => node.text)).toEqual(['A ', ' b.']);
        });
    });

    // Regression for https://github.com/accordproject/template-engine/issues/233.
    // checkTypes() validates the input TemplateMark, so its error must not use the
    // "Generated invalid agreement" wording that belongs to validateCiceroMark().
    test('checkTypes reports an invalid input TemplateMark, not an invalid agreement', () => {
        const NS = 'test@1.0.0';
        const modelManager = new ModelManager();
        modelManager.addCTOModel(`namespace ${NS}
@template
concept TemplateData {
    o String name
}`);
        const engine = new TemplateMarkInterpreter(modelManager, {});
        const templateMark = {
            $class: `${CommonMarkModel.NAMESPACE}.Document`,
            xmlns: 'http://commonmark.org/xml/1.0',
            nodes: [{ $class: 'org.accordproject.templatemark@0.5.0.NotARealNode' }]
        };
        let err: any;
        try {
            engine.checkTypes(templateMark);
        } catch (e) {
            err = e;
        }
        expect(err).toBeInstanceOf(Error);
        expect(err.message).toContain('Invalid TemplateMark');
        expect(err.message).not.toContain('Generated invalid agreement');
    });
});
