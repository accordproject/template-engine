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

/* eslint-disable @typescript-eslint/no-explicit-any */

import { Template } from '@accordproject/cicero-core';
import { ModelManager } from '@accordproject/concerto-core';
import { TemplateMarkTransformer } from '@accordproject/markdown-template';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import { TemplateArchiveProcessor, TemplateMarkInterpreter } from '../src';
import { DrafterRegistry } from '../src/drafting/DrafterRegistry';

const NS = 'test@1.0.0';
const ADDRESS = `${NS}.Address`;

const MODEL = `namespace ${NS}

concept Address {
    o String street
    o String city
    o String zip
}
concept UKAddress extends Address {
    o String county
}
abstract concept Party {
    o String name
}
concept Company extends Party {
    o String number
}
concept Individual extends Party {
}
scalar Phone extends String
enum Tier {
    o GOLD
    o SILVER
}
participant Person identified by id {
    o String id
}
concept Order {
    o Address destination
    o Address returnTo optional
}
map Directory {
    o String
    o String
}

@template
concept ShippingContract {
    o String recipient
    o Address shippingAddress
    o Address billingAddress optional
    o Address[] stops
    o Order order
    o Order previousOrder optional
    o Order[] orders
    o Party seller
    o Phone phone
    o Phone[] phones
    o Tier tier
    o Tier[] tiers
    --> Person owner
    --> Person[] witnesses
    o Directory directory
    o Boolean rush
}`;

const HOME = { $class: ADDRESS, street: '10 Downing St', city: 'London', zip: 'SW1A 2AA' };
const DEPOT = { $class: ADDRESS, street: '1 Dock Rd', city: 'Leeds', zip: 'LS1 1AA' };
const COTTAGE = { $class: `${NS}.UKAddress`, street: '2 Mill Ln', city: 'York', zip: 'YO1 1AA', county: 'North Yorkshire' };

const DATA = {
    $class: `${NS}.ShippingContract`,
    recipient: 'Alice',
    shippingAddress: HOME,
    billingAddress: DEPOT,
    stops: [HOME, DEPOT],
    order: { $class: `${NS}.Order`, destination: DEPOT },
    previousOrder: { $class: `${NS}.Order`, destination: HOME },
    orders: [{ $class: `${NS}.Order`, destination: HOME }, { $class: `${NS}.Order`, destination: DEPOT }],
    seller: { $class: `${NS}.Company`, name: 'Acme', number: '123' },
    phone: '02079250918',
    phones: ['111', '222'],
    tier: 'GOLD',
    tiers: ['GOLD', 'SILVER'],
    owner: `resource:${NS}.Person#p1`,
    witnesses: [`resource:${NS}.Person#p2`, `resource:${NS}.Person#p3`],
    directory: { $class: `${NS}.Directory`, sales: 'Bo' },
    rush: true,
};

const formatAddress = (address: any) => `${address.street}, ${address.city} (${address.zip})`;
const HOME_TEXT = '10 Downing St, London (SW1A 2AA)';
const DEPOT_TEXT = '1 Dock Rd, Leeds (LS1 1AA)';

function createEngine(model: string = MODEL) {
    const modelManager = new ModelManager();
    modelManager.addCTOModel(model);
    return { modelManager, engine: new TemplateMarkInterpreter(modelManager, {}) };
}

function parse(modelManager: ModelManager, markup: string): any {
    return new TemplateMarkTransformer().fromMarkdownTemplate({ content: markup }, modelManager, 'contract', { verbose: false });
}

function collectText(node: any, out: string[] = []): string[] {
    if (typeof node.text === 'string') out.push(node.text);
    if (typeof node.value === 'string') out.push(node.value);
    (node.nodes || []).forEach((child: any) => collectText(child, out));
    return out;
}

type Setup = ReturnType<typeof createEngine>;

async function render({ modelManager, engine }: Setup, markup: string, data: object = DATA, options: object = {}): Promise<string> {
    const ciceroMark = await engine.generate(parse(modelManager, markup), data as any, options);
    return collectText(ciceroMark.toJSON()).join('');
}

describe('DrafterRegistry', () => {
    test.each([
        ['an empty string', ''],
        ['an unqualified name', 'Address'],
        ['a primitive', 'String'],
        ['an unversioned name', 'test.Address'],
        ['undefined', undefined],
        ['a number', 42],
    ])('should reject %s as a type name', (_name, typeName) => {
        const registry = new DrafterRegistry();
        expect(() => registry.register(typeName as any, formatAddress)).toThrow('expected a fully-qualified type name');
        expect(registry.size).toBe(0);
    });

    test.each([
        ['undefined', undefined],
        ['null', null],
        ['a string', 'address'],
    ])('should reject %s as a drafter', (_name, drafter) => {
        const registry = new DrafterRegistry();
        expect(() => registry.register(ADDRESS, drafter as any)).toThrow(`Cannot register a drafter for '${ADDRESS}': the drafter must be a function.`);
        expect(registry.size).toBe(0);
    });

    test.each([
        'concerto@1.0.0.Concept',
        'concerto@1.0.0.Asset',
        'concerto@1.0.0.Event',
    ])('should reject concerto type %s, which enums and built-in types also extend', typeName => {
        const registry = new DrafterRegistry();
        expect(() => registry.register(typeName, formatAddress)).toThrow('concerto\'s own types cannot have a drafter');
        expect(registry.size).toBe(0);
    });

    test('should register the drafters it is given', () => {
        expect(new DrafterRegistry({ [ADDRESS]: formatAddress, [`${NS}.Phone`]: String }).size).toBe(2);
        expect(() => new DrafterRegistry({ Address: formatAddress })).toThrow('expected a fully-qualified type name');
    });

    test('should replace an earlier drafter for the same type', async () => {
        const setup = createEngine();
        setup.engine.registerDrafter(ADDRESS, () => 'first');
        setup.engine.registerDrafter(ADDRESS, () => 'second');
        expect(setup.engine.drafterRegistry.size).toBe(1);
        expect(await render(setup, '{{shippingAddress}}')).toBe('second');
    });
});

describe('custom drafters', () => {
    jest.setTimeout(30000);

    function withAddressDrafter() {
        const setup = createEngine();
        setup.engine.registerDrafter(ADDRESS, formatAddress);
        return setup;
    }

    test('should draft a concept variable (issue #208)', async () => {
        const markup = 'The goods will be delivered to {{recipient}} at {{shippingAddress}}.';
        expect(await render(withAddressDrafter(), markup))
            .toBe(`The goods will be delivered to Alice at ${HOME_TEXT}.`);
    });

    test('should leave output unchanged when no drafter applies', async () => {
        const markup = '{{shippingAddress}}';
        const setup = createEngine();
        setup.engine.registerDrafter(`${NS}.Order`, () => 'not used');
        expect(await render(setup, markup)).toBe(JSON.stringify(HOME));
    });

    test('should take drafters from the options object', async () => {
        const modelManager = new ModelManager();
        modelManager.addCTOModel(MODEL);
        const engine = new TemplateMarkInterpreter(modelManager, {}, { drafters: { [ADDRESS]: formatAddress } });
        expect(await render({ modelManager, engine }, '{{shippingAddress}}')).toBe(HOME_TEXT);
    });

    test('should copy the drafters it is given', async () => {
        const modelManager = new ModelManager();
        modelManager.addCTOModel(MODEL);
        const drafters = { [ADDRESS]: formatAddress };
        const engine = new TemplateMarkInterpreter(modelManager, {}, { drafters });
        engine.registerDrafter(ADDRESS, () => 'changed');
        expect(drafters[ADDRESS]).toBe(formatAddress);
        const other = new TemplateMarkInterpreter(modelManager, {}, { drafters });
        expect(await render({ modelManager, engine: other }, '{{shippingAddress}}')).toBe(HOME_TEXT);
        expect(await render({ modelManager, engine }, '{{shippingAddress}}')).toBe('changed');
    });

    test.each([null, undefined])('should accept %s as the third argument', async third => {
        const modelManager = new ModelManager();
        modelManager.addCTOModel(MODEL);
        const engine = new TemplateMarkInterpreter(modelManager, {}, third as any);
        expect(await render({ modelManager, engine }, '{{recipient}}')).toBe('Alice');
    });

    test('should still take the template concept as the third argument', () => {
        const modelManager = new ModelManager();
        modelManager.addCTOModel(MODEL);
        expect(() => new TemplateMarkInterpreter(modelManager, {}, `${NS}.Nope`)).toThrow();
        expect(() => new TemplateMarkInterpreter(modelManager, {}, { templateConceptFqn: `${NS}.Nope` })).toThrow();
    });

    test('should not share drafters between interpreters', async () => {
        withAddressDrafter();
        expect(await render(createEngine(), '{{shippingAddress}}')).toBe(JSON.stringify(HOME));
    });

    test('should pass the template format to the drafter', async () => {
        const setup = createEngine();
        setup.engine.registerDrafter(ADDRESS, (address, format) => format === 'short' ? address.city : formatAddress(address));
        expect(await render(setup, '{{shippingAddress as "short"}} / {{shippingAddress}}')).toBe(`London / ${HOME_TEXT}`);
    });

    test.each([
        ['with', '{{#with shippingAddress}}{{city}}{{/with}}', 'London'],
        ['a formula', '{{% return shippingAddress.city %}}', '"London"'],
    ])('should not apply to the fields read by %s', async (_name, markup, expected) => {
        expect(await render(withAddressDrafter(), markup)).toBe(expected);
    });

    test('should work alongside formulas evaluated in a child process', async () => {
        const markup = '{{% return 1 + 1 %}} {{shippingAddress}}';
        expect(await render(withAddressDrafter(), markup, DATA, { childProcessJavaScriptEvaluation: true }))
            .toBe(`2 ${HOME_TEXT}`);
    });

    describe('in blocks', () => {
        test.each([
            ['a with block', '{{#with order}}{{destination}}{{/with}}', DEPOT_TEXT],
            ['an if block', '{{#if rush}}{{shippingAddress}}{{/if}}', HOME_TEXT],
            ['a clause', '{{#clause order}}\n{{destination}}\n{{/clause}}', DEPOT_TEXT],
            ['an optional block', '{{#optional previousOrder}}{{destination}}{{/optional}}', HOME_TEXT],
            ['a ulist', '{{#ulist orders}}\n- {{destination}}\n{{/ulist}}', HOME_TEXT + DEPOT_TEXT],
            ['an olist', '{{#olist orders}}\n- {{destination}}\n{{/olist}}', HOME_TEXT + DEPOT_TEXT],
        ])('should draft a concept inside %s', async (_name, markup, expected) => {
            expect(await render(withAddressDrafter(), markup)).toBe(expected);
        });

        // the markdown-template parser rejects {{this}} over a concept or scalar,
        // so make the TemplateMark from a list it does accept
        test.each([
            ['concepts', 'stops', ADDRESS, [HOME_TEXT, DEPOT_TEXT]],
            ['scalars', 'phones', `${NS}.Phone`, ['tel. 111', 'tel. 222']],
        ])('should draft {{this}} when the list items are %s', async (_name, list, elementType, expected) => {
            const setup = withAddressDrafter();
            setup.engine.registerDrafter(`${NS}.Phone`, value => `tel. ${value}`);
            const templateMark = parse(setup.modelManager, '{{#ulist stops}}\n- {{street}}\n{{/ulist}}');
            const json = JSON.stringify(templateMark)
                .replace('"name":"stops"', `"name":"${list}"`)
                .replace('"name":"street","elementType":"String"', `"name":"this","elementType":"${elementType}"`);
            expect(json).toContain(`"name":"${list}"`);
            expect(json).toContain('"name":"this"');
            const ciceroMark = await setup.engine.generate(JSON.parse(json), DATA);
            expect(collectText(ciceroMark.toJSON())).toStrictEqual(expected);
        });
    });

    describe('join blocks', () => {
        test.each([
            ['en', `${HOME_TEXT} and ${DEPOT_TEXT}`],
            ['fr', `${HOME_TEXT} et ${DEPOT_TEXT}`],
            ['de', `${HOME_TEXT} und ${DEPOT_TEXT}`],
        ])('should draft each concept and join them in %s', async (locale, expected) => {
            expect(await render(withAddressDrafter(), '{{#join stops}}{{/join}}', DATA, { locale })).toBe(expected);
        });

        test('should draft each concept with a separator', async () => {
            expect(await render(withAddressDrafter(), '{{#join stops separator="; "}}{{/join}}'))
                .toBe(`${HOME_TEXT}; ${DEPOT_TEXT}`);
        });

        test('should draft an empty array without calling the drafter', async () => {
            const setup = createEngine();
            const drafter = jest.fn(formatAddress);
            setup.engine.registerDrafter(ADDRESS, drafter);
            expect(await render(setup, '{{#join stops}}{{/join}}', { ...DATA, stops: [] })).toBe('');
            expect(drafter).not.toHaveBeenCalled();
        });

        test('should choose a drafter for each item', async () => {
            const setup = withAddressDrafter();
            setup.engine.registerDrafter(`${NS}.UKAddress`, address => address.county);
            expect(await render(setup, '{{#join stops separator="; "}}{{/join}}', { ...DATA, stops: [HOME, COTTAGE] }))
                .toBe(`${HOME_TEXT}; North Yorkshire`);
        });
    });

    describe('subtypes', () => {
        test('should use the super type drafter for a subtype value', async () => {
            expect(await render(withAddressDrafter(), '{{shippingAddress}}', { ...DATA, shippingAddress: COTTAGE }))
                .toBe('2 Mill Ln, York (YO1 1AA)');
        });

        test('should prefer the drafter of the value type', async () => {
            const setup = withAddressDrafter();
            setup.engine.registerDrafter(`${NS}.UKAddress`, address => address.county);
            expect(await render(setup, '{{shippingAddress}}', { ...DATA, shippingAddress: COTTAGE })).toBe('North Yorkshire');
            expect(await render(setup, '{{shippingAddress}}')).toBe(HOME_TEXT);
        });

        test('should not use a subtype drafter for a super type value', async () => {
            const setup = createEngine();
            setup.engine.registerDrafter(`${NS}.UKAddress`, address => address.county);
            expect(await render(setup, '{{shippingAddress}}')).toBe(JSON.stringify(HOME));
        });

        test.each([
            [`${NS}.Company`, 'Acme (no. 123)'],
            [`${NS}.Party`, 'Acme'],
        ])('should draft a property of an abstract type with the drafter for %s', async (typeName, expected) => {
            const setup = createEngine();
            setup.engine.registerDrafter(typeName, party => party.number && typeName.endsWith('Company') ? `${party.name} (no. ${party.number})` : party.name);
            expect(await render(setup, '{{seller}}')).toBe(expected);
        });

        test('should use the element type when a nested value has no $class', async () => {
            const { $class, ...bare } = HOME;
            expect($class).toBe(ADDRESS);
            expect(await render(withAddressDrafter(), '{{shippingAddress}}', { ...DATA, shippingAddress: bare }))
                .toBe(HOME_TEXT);
        });
    });

    describe('type versions', () => {
        const model = `namespace test@1.2.0
concept Address { o String city }
@template concept T { o Address address }`;
        const data = { $class: 'test@1.2.0.T', address: { $class: 'test@1.2.0.Address', city: 'York' } };

        test.each([
            ['test@1.2.0.Address', 'York'],
            ['test@1.0.0.Address', 'York'],
            ['test@2.0.0.Address', JSON.stringify(data.address)],
            ['other@1.2.0.Address', JSON.stringify(data.address)],
        ])('should match %s on namespace, major version and name', async (typeName, expected) => {
            const setup = createEngine(model);
            setup.engine.registerDrafter(typeName, address => address.city);
            expect(await render(setup, '{{address}}', data)).toBe(expected);
        });
    });

    describe('scalars and enums', () => {
        const phone = (value: string) => `tel. ${value}`;
        const tier = (value: string) => value.toLowerCase();

        test.each([
            ['a scalar', '{{phone}}', 'tel. 02079250918'],
            ['an enum', '{{tier}}', 'gold'],
            ['a joined scalar', '{{#join phones}}{{/join}}', 'tel. 111 and tel. 222'],
            ['a joined enum', '{{#join tiers}}{{/join}}', 'gold and silver'],
        ])('should draft %s', async (_name, markup, expected) => {
            const setup = createEngine();
            setup.engine.registerDrafter(`${NS}.Phone`, phone);
            setup.engine.registerDrafter(`${NS}.Tier`, tier);
            expect(await render(setup, markup, DATA, { locale: 'en' })).toBe(expected);
        });
    });

    describe('values that keep their existing drafting', () => {
        test.each([
            ['an array variable', '{{stops}}', ADDRESS],
            ['a relationship', '{{owner}}', `${NS}.Person`],
            ['joined relationships', '{{#join witnesses}}{{/join}}', `${NS}.Person`],
        ])('should not call the drafter for %s', async (_name, markup, typeName) => {
            const setup = createEngine();
            const drafter = jest.fn(() => 'custom');
            setup.engine.registerDrafter(typeName, drafter);
            expect(await render(setup, markup)).toBe(await render(createEngine(), markup));
            expect(drafter).not.toHaveBeenCalled();
        });

        test('should not call the drafter for a null value', async () => {
            const markup = '{{#with order}}{{returnTo}}{{/with}}';
            const data = { ...DATA, order: { ...DATA.order, returnTo: null } };
            const setup = createEngine();
            const drafter = jest.fn(formatAddress);
            setup.engine.registerDrafter(ADDRESS, drafter);
            expect(await render(setup, markup, data)).toBe(await render(createEngine(), markup, data));
            expect(drafter).not.toHaveBeenCalled();
        });
    });

    describe('maps', () => {
        test('should draft a map with a drafter registered for it', async () => {
            const setup = createEngine();
            setup.engine.registerDrafter(`${NS}.Directory`, directory => `sales: ${directory.sales}`);
            expect(await render(setup, '{{directory}}')).toBe('sales: Bo');
        });

        test('should leave a map unchanged when only other drafters are registered', async () => {
            expect(await render(withAddressDrafter(), '{{directory}}')).toBe(JSON.stringify(DATA.directory));
        });
    });

    describe('built-in drafters', () => {
        const model = `namespace org.accordproject.time@0.3.0
enum TemporalUnit { o days }
concept Duration { o Long amount o TemporalUnit unit }
@template concept T { o Duration notice o Double rate }`;
        const data = {
            $class: 'org.accordproject.time@0.3.0.T',
            notice: { $class: 'org.accordproject.time@0.3.0.Duration', amount: 2, unit: 'days' },
            rate: 3,
        };

        test('should be overridden by a custom drafter for the same type only', async () => {
            const setup = createEngine(model);
            expect(await render(setup, '{{notice}} at {{rate}}', data)).toBe('2 days at 3.0');
            setup.engine.registerDrafter('org.accordproject.time@0.3.0.Duration', duration => `${duration.amount} (two) ${duration.unit}`);
            expect(await render(setup, '{{notice}} at {{rate}}', data)).toBe('2 (two) days at 3.0');
        });
    });

    describe('locale', () => {
        test.each([
            ['the generation locale', '{{shippingAddress}}', { locale: 'fr' }, 'fr'],
            ['no locale', '{{shippingAddress}}', {}, 'undefined'],
            ['the join locale over the generation locale', '{{#join stops locale="de" separator=" "}}{{/join}}', { locale: 'fr' }, 'de de'],
            ['the generation locale in a join', '{{#join stops separator=" "}}{{/join}}', { locale: 'zh' }, 'zh zh'],
            ['the generation locale in a list', '{{#ulist orders}}\n- {{destination}}\n{{/ulist}}', { locale: 'ar' }, 'arar'],
        ])('should give the drafter %s', async (_name, markup, options, expected) => {
            const setup = createEngine();
            setup.engine.registerDrafter(ADDRESS, (_address, _format, locale) => String(locale));
            expect(await render(setup, markup, DATA, options)).toBe(expected);
        });
    });

    describe('errors', () => {
        test('should name the type when a drafter throws, and keep the cause', async () => {
            const setup = createEngine();
            const cause = new Error('boom');
            setup.engine.registerDrafter(ADDRESS, () => { throw cause; });
            const error = await render(setup, '{{shippingAddress}}').then(() => undefined, e => e);
            expect(error.message).toBe(`Custom drafter for '${ADDRESS}' failed: boom`);
            expect(error.cause).toBe(cause);
        });

        test('should name the value type rather than the type registered', async () => {
            const setup = createEngine();
            setup.engine.registerDrafter(ADDRESS, () => { throw 'boom'; });
            await expect(render(setup, '{{shippingAddress}}', { ...DATA, shippingAddress: COTTAGE }))
                .rejects.toThrow(`Custom drafter for '${NS}.UKAddress' failed: boom`);
        });

        test.each([
            ['undefined', () => undefined, 'undefined'],
            ['null', () => null, 'null'],
            ['a number', () => 42, 'number'],
            ['an object', () => ({}), 'object'],
            ['a Promise', async () => 'late', 'a Promise'],
            ['a rejected Promise', async () => { throw new Error('late'); }, 'a Promise'],
        ])('should reject a drafter that returns %s', async (_name, drafter, actual) => {
            const setup = createEngine();
            setup.engine.registerDrafter(ADDRESS, drafter as any);
            const message = `Custom drafter for '${ADDRESS}' must return a string, but returned ${actual}.`;
            await expect(render(setup, '{{shippingAddress}}')).rejects.toThrow(message);
            // a join with a separator would otherwise silently write nothing, or "[object Object]"
            await expect(render(setup, '{{#join stops separator=", "}}{{/join}}')).rejects.toThrow(message);
        });

        test('should allow an empty string', async () => {
            const setup = createEngine();
            setup.engine.registerDrafter(ADDRESS, () => '');
            expect(await render(setup, '[{{shippingAddress}}]')).toBe('[]');
        });
    });
});

describe('TemplateArchiveProcessor custom drafters', () => {
    jest.setTimeout(30000);

    const data = {
        $class: `${NS}.Delivery`,
        note: '**A** [1]',
        address: HOME,
    };
    let directory: string;
    let template: Template;

    beforeAll(async () => {
        directory = mkdtempSync(path.join(tmpdir(), 'custom-drafter-'));
        const files: Record<string, string> = {
            'package.json': JSON.stringify({
                name: 'custom-drafter',
                version: '0.0.1',
                accordproject: { runtime: 'typescript', template: 'clause', cicero: '^3.0.0' }
            }),
            'README.md': 'Custom drafter test template',
            'model/model.cto': `namespace ${NS}
concept Address { o String street o String city o String zip }
@template concept Delivery { o String note o Address address }`,
            'text/grammar.tem.md': 'Deliver to {{address}} from {{% return address.city %}}. {{note}}',
        };
        for (const [name, content] of Object.entries(files)) {
            mkdirSync(path.dirname(path.join(directory, name)), { recursive: true });
            writeFileSync(path.join(directory, name), content);
        }
        template = await Template.fromDirectory(directory, { offline: true });
    });

    afterAll(() => rmSync(directory, { recursive: true, force: true }));

    test('should use registered drafters in every draft()', async () => {
        const processor = new TemplateArchiveProcessor(template);
        const before = await processor.draft(data, 'markdown', {});
        expect(before).toContain('10 Downing St');
        expect(before).toContain('$class');

        processor.registerDrafter(ADDRESS, formatAddress);
        for (let n = 0; n < 2; n++) {
            const result = await processor.draft(data, 'markdown', {});
            expect(result).toContain('Deliver to 10 Downing St, London');
            expect(result).not.toContain('$class');
        }
        expect(await new TemplateArchiveProcessor(template).draft(data, 'markdown', {})).toBe(before);
    });

    test('should treat drafter text like any other variable text', async () => {
        const processor = new TemplateArchiveProcessor(template);
        processor.registerDrafter(ADDRESS, () => data.note);
        const result: string = await processor.draft(data, 'markdown', {});
        const [, drafted, variable] = result.match(/^Deliver to (.*) from .*?\. (.*)$/s) as RegExpMatchArray;
        expect(drafted).toBe(variable);
    });

    test('should pass the locale option to drafters', async () => {
        const processor = new TemplateArchiveProcessor(template);
        processor.registerDrafter(ADDRESS, (_address, _format, locale) => `[${locale}]`);
        expect(await processor.draft(data, 'markdown', { locale: 'fr' })).toContain('Deliver to [fr] from');
        expect(await processor.draft(data, 'markdown', {})).toContain('Deliver to [undefined] from');
    });

    test('should apply the latest registration for a major version', async () => {
        const processor = new TemplateArchiveProcessor(template);
        processor.registerDrafter('test@1.0.0.Address', () => 'first');
        processor.registerDrafter('test@1.2.0.Address', () => 'second');
        processor.registerDrafter('test@1.0.0.Address', () => 'third');
        expect(await processor.draft(data, 'markdown', {})).toContain('Deliver to third from');
    });

    test('should reject a concerto type', () => {
        const processor = new TemplateArchiveProcessor(template);
        expect(() => processor.registerDrafter('concerto@1.0.0.Concept', formatAddress)).toThrow('concerto\'s own types');
    });

    test('should reject an invalid type name', () => {
        const processor = new TemplateArchiveProcessor(template);
        expect(() => processor.registerDrafter('Address', formatAddress)).toThrow('expected a fully-qualified type name');
    });
});
