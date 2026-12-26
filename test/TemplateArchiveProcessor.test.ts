import { cpSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import {Template} from '@accordproject/cicero-core';
import { TemplateArchiveProcessor, InitResult, TriggerResult, resolveLogicEntryPoint } from '../src/TemplateArchiveProcessor';
// The public entry point: CompiledUserLogic has to be importable from it (#231).
import { TemplateMarkInterpreter } from '../src';
import type { CompiledUserLogic } from '../src';
import { TemplateMarkTransformer } from '@accordproject/markdown-template';
import { TypeScriptToJavaScriptCompiler } from '../src/TypeScriptToJavaScriptCompiler';

const TEMPLATE_DIR = 'test/archives/latedeliveryandpenalty-typescript';

async function loadTemplate(logicSource?: string): Promise<Template> {
    if (!logicSource) {
        return Template.fromDirectory(TEMPLATE_DIR, {offline: true});
    }

    const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'template-engine-logic-'));
    const tempDir = path.join(tempRoot, 'template');
    cpSync(TEMPLATE_DIR, tempDir, { recursive: true });
    writeFileSync(path.join(tempDir, 'logic', 'logic.ts'), logicSource);
    return Template.fromDirectory(tempDir, {offline: true});
}

async function loadTemplateWithLogicFile(logicFileName: string): Promise<Template> {
    const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'template-engine-logic-'));
    const tempDir = path.join(tempRoot, 'template');
    cpSync(TEMPLATE_DIR, tempDir, { recursive: true });
    renameSync(path.join(tempDir, 'logic', 'logic.ts'), path.join(tempDir, 'logic', logicFileName));
    return Template.fromDirectory(tempDir, {offline: true});
}

describe('template archive processor', () => {
    test('should draft a template', async () => {
        const template = await loadTemplate();
        const templateArchiveProcessor = new TemplateArchiveProcessor(template);
        const data = {
            "$class": "io.clause.latedeliveryandpenalty@0.1.0.TemplateModel",
            "forceMajeure": true,
            "penaltyDuration": {
                "$class": "org.accordproject.time@0.3.0.Duration",
                "amount": 2,
                "unit": "days"
            },
            "penaltyPercentage": 10.5,
            "capPercentage": 55,
            "termination": {
                "$class": "org.accordproject.time@0.3.0.Duration",
                "amount": 15,
                "unit": "days"
            },
            "fractionalPart": "days",
            "clauseId": "c88e5ed7-c3e0-4249-a99c-ce9278684ac8",
            "$identifier": "c88e5ed7-c3e0-4249-a99c-ce9278684ac8"
        };
        const options = {};
        const result = await templateArchiveProcessor.draft(data, 'markdown', options);
        expect(result).toMatchSnapshot();
    });

    test('should init a template', async () => {
        const template = await loadTemplate();
        const templateArchiveProcessor = new TemplateArchiveProcessor(template);
        const data = {
            "$class": "io.clause.latedeliveryandpenalty@0.1.0.TemplateModel",
            "forceMajeure": true,
            "penaltyDuration": {
                "$class": "org.accordproject.time@0.3.0.Duration",
                "amount": 2,
                "unit": "days"
            },
            "penaltyPercentage": 10.5,
            "capPercentage": 55,
            "termination": {
                "$class": "org.accordproject.time@0.3.0.Duration",
                "amount": 15,
                "unit": "days"
            },
            "fractionalPart": "days",
            "clauseId": "c88e5ed7-c3e0-4249-a99c-ce9278684ac8",
            "$identifier": "c88e5ed7-c3e0-4249-a99c-ce9278684ac8"
        };
        const response: InitResult = await templateArchiveProcessor.init(data);
        const payload = response.state as { count?: number };
        expect(payload.count).toBe(0);
    });

    test('should init a template that targets cicero ^2.0.0', async () => {
        const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'template-engine-cicero2-'));
        const tempDir = path.join(tempRoot, 'template');
        cpSync(TEMPLATE_DIR, tempDir, { recursive: true });
        const packageJsonPath = path.join(tempDir, 'package.json');
        const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
        packageJson.accordproject.cicero = '^2.0.0';
        writeFileSync(packageJsonPath, JSON.stringify(packageJson));

        const template = await Template.fromDirectory(tempDir, {offline: true});
        expect(template.getMetadata().getCiceroVersion()).toBe('^2.0.0');
        const templateArchiveProcessor = new TemplateArchiveProcessor(template);
        const response: InitResult = await templateArchiveProcessor.init({
            "$class": "io.clause.latedeliveryandpenalty@0.1.0.TemplateModel",
            "forceMajeure": true,
            "penaltyDuration": {
                "$class": "org.accordproject.time@0.3.0.Duration",
                "amount": 2,
                "unit": "days"
            },
            "penaltyPercentage": 10.5,
            "capPercentage": 55,
            "termination": {
                "$class": "org.accordproject.time@0.3.0.Duration",
                "amount": 15,
                "unit": "days"
            },
            "fractionalPart": "days",
            "clauseId": "c88e5ed7-c3e0-4249-a99c-ce9278684ac8",
            "$identifier": "c88e5ed7-c3e0-4249-a99c-ce9278684ac8"
        });
        expect((response.state as { count?: number }).count).toBe(0);
    });

    test('should draft a template whose formula calls a helper from logic/logic.ts (#147)', async () => {
        const template = await Template.fromDirectory('test/archives/formula-uses-logic-helper', {offline: true});
        const templateArchiveProcessor = new TemplateArchiveProcessor(template);
        const data = {
            "$class": "io.clause.latedeliveryandpenalty@0.1.0.TemplateModel",
            "forceMajeure": true,
            "penaltyDuration": {
                "$class": "org.accordproject.time@0.3.0.Duration",
                "amount": 2,
                "unit": "days"
            },
            "penaltyPercentage": 10.5,
            "capPercentage": 55,
            "termination": {
                "$class": "org.accordproject.time@0.3.0.Duration",
                "amount": 15,
                "unit": "days"
            },
            "fractionalPart": "days",
            "clauseId": "c88e5ed7-c3e0-4249-a99c-ce9278684ac8",
            "$identifier": "c88e5ed7-c3e0-4249-a99c-ce9278684ac8"
        };
        const result = await templateArchiveProcessor.draft(data, 'markdown', {});
        // calc(10.5) === 10.5 * 2.5 === 26.25
        expect(result).toContain('penalty multiplier of 26.25');
    });

    describe('compileUserLogicForDraft (#231)', () => {
        const data = {
            "$class": "io.clause.latedeliveryandpenalty@0.1.0.TemplateModel",
            "forceMajeure": true,
            "penaltyDuration": {
                "$class": "org.accordproject.time@0.3.0.Duration",
                "amount": 2,
                "unit": "days"
            },
            "penaltyPercentage": 10.5,
            "capPercentage": 55,
            "termination": {
                "$class": "org.accordproject.time@0.3.0.Duration",
                "amount": 15,
                "unit": "days"
            },
            "fractionalPart": "days",
            "clauseId": "c88e5ed7-c3e0-4249-a99c-ce9278684ac8",
            "$identifier": "c88e5ed7-c3e0-4249-a99c-ce9278684ac8"
        };

        test('should let a TemplateMarkInterpreter evaluate formulas that call a helper from logic/logic.ts', async () => {
            const template = await Template.fromDirectory('test/archives/formula-uses-logic-helper', {offline: true});
            const templateArchiveProcessor = new TemplateArchiveProcessor(template);
            const userLogic: CompiledUserLogic | undefined = await templateArchiveProcessor.compileUserLogicForDraft();
            expect(userLogic?.symbols).toContain('calc');

            // The result is plain data, so a consumer can send it to a worker.
            const received: CompiledUserLogic = JSON.parse(JSON.stringify(userLogic));
            expect(received).toEqual(userLogic);

            const modelManager = template.getModelManager();
            const templateKind = template.getMetadata().getTemplateType() !== 0 ? 'clause' : 'contract';
            const templateMark = new TemplateMarkTransformer().fromMarkdownTemplate(
                { content: template.getTemplate() }, modelManager, templateKind);
            const engine = new TemplateMarkInterpreter(modelManager, {}, undefined, received);
            const ciceroMark = await engine.generate(templateMark, data);
            // calc(10.5) === 10.5 * 2.5 === 26.25
            expect(JSON.stringify(ciceroMark.toJSON())).toContain('26.25');
        });

        test('should reuse the compiled logic cache', async () => {
            const template = await Template.fromDirectory('test/archives/formula-uses-logic-helper', {offline: true});
            const templateArchiveProcessor = new TemplateArchiveProcessor(template);
            const compiledCode = await templateArchiveProcessor.compileLogic(true);

            const compileSpy = jest.spyOn(TypeScriptToJavaScriptCompiler.prototype, 'compile');
            try {
                const userLogic = await templateArchiveProcessor.compileUserLogicForDraft();
                expect(compileSpy).not.toHaveBeenCalled();
                expect(userLogic?.compiledJs).toBe(compiledCode['logic/logic.ts'].code);
                expect(userLogic?.symbols).toContain('calc');
            } finally {
                compileSpy.mockRestore();
            }
        });

        test('should compile the logic when the cache is empty', async () => {
            const template = await Template.fromDirectory('test/archives/formula-uses-logic-helper', {offline: true});
            const templateArchiveProcessor = new TemplateArchiveProcessor(template);

            const compileSpy = jest.spyOn(TypeScriptToJavaScriptCompiler.prototype, 'compile');
            try {
                const userLogic = await templateArchiveProcessor.compileUserLogicForDraft();
                expect(compileSpy).toHaveBeenCalledTimes(1);
                expect(userLogic?.prelude).toContain('function calc(');
                expect(userLogic?.prelude).not.toMatch(/^\s*(import|export)\b/m);
            } finally {
                compileSpy.mockRestore();
            }
        });
    });

    test('should compile logic', async () => {
        const template = await loadTemplate();
        const templateArchiveProcessor = new TemplateArchiveProcessor(template);
        const compiledCode = await templateArchiveProcessor.compileLogic();
        expect(compiledCode['logic/logic.ts']).toBeDefined();
        expect(compiledCode['logic/logic.ts'].code).toContain('LateDeliveryAndPenalty');
    });

    test('should not revalidate cached logic', async () => {
        const template = await loadTemplate();
        const templateArchiveProcessor = new TemplateArchiveProcessor(template);
        const validationSpy = jest.spyOn(
            templateArchiveProcessor as unknown as { assertTemplateLogicSubclass: () => Promise<void> },
            'assertTemplateLogicSubclass'
        );

        await templateArchiveProcessor.compileLogic(true);
        await templateArchiveProcessor.compileLogic(true);

        expect(validationSpy).toHaveBeenCalledTimes(1);
    });

    test('should reject plain default-exported classes', async () => {
        const template = await loadTemplate(`
export default class PlainLogic {
    async init() {
        return { state: {} };
    }
}
`);
        const templateArchiveProcessor = new TemplateArchiveProcessor(template);
        await expect(templateArchiveProcessor.compileLogic()).rejects.toThrow(/class extending TemplateLogic/i);
    });

    test('should trigger a template', async () => {
        const template = await loadTemplate();
        const templateArchiveProcessor = new TemplateArchiveProcessor(template);
        const data = {
            "$class": "io.clause.latedeliveryandpenalty@0.1.0.TemplateModel",
            "forceMajeure": true,
            "penaltyDuration": {
                "$class": "org.accordproject.time@0.3.0.Duration",
                "amount": 2,
                "unit": "days"
            },
            "penaltyPercentage": 10.5,
            "capPercentage": 55,
            "termination": {
                "$class": "org.accordproject.time@0.3.0.Duration",
                "amount": 15,
                "unit": "days"
            },
            "fractionalPart": "days",
            "clauseId": "c88e5ed7-c3e0-4249-a99c-ce9278684ac8",
            "$identifier": "c88e5ed7-c3e0-4249-a99c-ce9278684ac8"
        };
        const request = {
            "$class": "io.clause.latedeliveryandpenalty@0.1.0.LateDeliveryAndPenaltyRequest",
            "forceMajeure": false,
            "agreedDelivery": "2017-10-07T16:38:01.412Z",
            "goodsValue": 100,
            "$timestamp": "2017-10-07T16:38:01.412Z"
        };

        // first we init the template
        const stateResponse = await templateArchiveProcessor.init(data);

        // then we trigger the template
        const response: TriggerResult = await templateArchiveProcessor.trigger(data, request, stateResponse.state);

        // we should have a result
        const resultPayload = response.result as { penalty?: number };
        expect(resultPayload.penalty).toBe(2625);

        // the state should have been updated
        const statePayload = response.state as { count?: number };
        expect(statePayload.count).toBe(1);

        // the events should have been emitted
        const eventPayload = response.events[0] as { penaltyCalculated?: boolean };
        expect(eventPayload.penaltyCalculated).toBe(true);
    });

    it('should throw a validation error on invalid init data', async () => {
        const template = await loadTemplate();
        const templateArchiveProcessor = new TemplateArchiveProcessor(template);
        const invalidData = {
            "$class": "io.clause.latedeliveryandpenalty@0.1.0.TemplateModel",
            // missing mandatory fields like forceMajeure
        };
        await expect(templateArchiveProcessor.init(invalidData)).rejects.toThrow(/Invalid or missing identifier for Type/i);
    });

    it('should throw a validation error on invalid trigger request', async () => {
        const template = await loadTemplate();
        const templateArchiveProcessor = new TemplateArchiveProcessor(template);
        const validData = {
            "$class": "io.clause.latedeliveryandpenalty@0.1.0.TemplateModel",
            "forceMajeure": true,
            "penaltyDuration": {
                "$class": "org.accordproject.time@0.3.0.Duration",
                "amount": 2,
                "unit": "days"
            },
            "penaltyPercentage": 10.5,
            "capPercentage": 55,
            "termination": {
                "$class": "org.accordproject.time@0.3.0.Duration",
                "amount": 15,
                "unit": "days"
            },
            "fractionalPart": "days",
            "clauseId": "c88e5ed7-c3e0-4249-a99c-ce9278684ac8",
            "$identifier": "c88e5ed7-c3e0-4249-a99c-ce9278684ac8"
        };
        const invalidRequest = {
            "$class": "invalid.class.Name", // invalid class
            "goodsValue": "not a number" // type mismatch
        };

        const stateResponse = await templateArchiveProcessor.init(validData);

        await expect(templateArchiveProcessor.trigger(validData, invalidRequest, stateResponse.state)).rejects.toThrow(/Namespace is not defined/i);
    });

    const VALID_DATA = {
        '$class': 'io.clause.latedeliveryandpenalty@0.1.0.TemplateModel',
        'forceMajeure': true,
        'penaltyDuration': { '$class': 'org.accordproject.time@0.3.0.Duration', 'amount': 2, 'unit': 'days' },
        'penaltyPercentage': 10.5,
        'capPercentage': 55,
        'termination': { '$class': 'org.accordproject.time@0.3.0.Duration', 'amount': 15, 'unit': 'days' },
        'fractionalPart': 'days',
        'clauseId': 'c88e5ed7-c3e0-4249-a99c-ce9278684ac8',
        '$identifier': 'c88e5ed7-c3e0-4249-a99c-ce9278684ac8'
    };

    test.each(['\u00e9', '\u4f60', '\ud83d\ude80'])('preserves Unicode in template logic: %s', async (text) => {
        const template = await loadTemplate(`
// @ts-expect-error TemplateLogic is imported by the runtime
class UnicodeLogic extends TemplateLogic {
    async init(data: { $identifier: string }) {
        return {
            state: {
                $class: 'io.clause.latedeliveryandpenalty@0.1.0.LateDeliveryAndPenaltyState',
                $identifier: data.$identifier,
                count: ${JSON.stringify(text)}.codePointAt(0)
            }
        };
    }
}
export default UnicodeLogic;
`);
        const processor = new TemplateArchiveProcessor(template);
        const response = await processor.init(VALID_DATA);
        expect((response.state as { count: number }).count).toBe(text.codePointAt(0));
    });

    it('rejects a request whose type does not extend the runtime Request', async () => {
        const template = await loadTemplate();
        const templateArchiveProcessor = new TemplateArchiveProcessor(template);
        const stateResponse = await templateArchiveProcessor.init(VALID_DATA);
        // A well-formed Response object is a valid Concerto instance (so it passes
        // serialization) but is not a Request - the runtime hierarchy check must reject it.
        // This is the case the type system cannot catch (bivariant `trigger` parameter).
        const responseAsRequest = {
            '$class': 'io.clause.latedeliveryandpenalty@0.1.0.LateDeliveryAndPenaltyResponse',
            'penalty': 0,
            'buyerMayTerminate': false,
            '$timestamp': '2019-01-31T16:34:00-05:00'
        };
        await expect(templateArchiveProcessor.trigger(VALID_DATA, responseAsRequest, stateResponse.state))
            .rejects.toThrow(/Invalid request:.*must be, or extend, the runtime request type/i);
    });

    it('init does not throw for a stateless template (empty placeholder state)', async () => {
        const template = await loadTemplate();
        const templateArchiveProcessor = new TemplateArchiveProcessor(template);
        // A stateless template (logic inherits the default `init`) yields the empty placeholder `{ state: {} }`.
        // init() must not try to serialize/validate that classless placeholder.
        jest.spyOn(templateArchiveProcessor as unknown as { executeTypeScriptInit: () => Promise<InitResult> },
            'executeTypeScriptInit').mockResolvedValue({ state: {} });
        const response = await templateArchiveProcessor.init(VALID_DATA);
        expect(response.state).toEqual({});
    });

    it('does not exempt a non-empty state that is missing $class (only {} is skipped)', async () => {
        const template = await loadTemplate();
        const templateArchiveProcessor = new TemplateArchiveProcessor(template);
        // A non-empty classless object is not the stateless placeholder - it must still be
        // validated (and rejected), not silently skipped.
        jest.spyOn(templateArchiveProcessor as unknown as { executeTypeScriptInit: () => Promise<InitResult> },
            'executeTypeScriptInit').mockResolvedValue({ state: { count: 1 } });
        await expect(templateArchiveProcessor.init(VALID_DATA)).rejects.toThrow();
    });

    describe('logic entry point resolution', () => {
        test('prefers logic/logic.ts', () => {
            expect(resolveLogicEntryPoint(['logic/README.md', 'logic/helpers.ts', 'logic/logic.ts'])).toBe('logic/logic.ts');
        });

        test('accepts a single non-standard logic file name', () => {
            expect(resolveLogicEntryPoint(['logic/mycontract.ts'])).toBe('logic/mycontract.ts');
        });

        test('ignores generated code, nested files and non-TypeScript files', () => {
            expect(resolveLogicEntryPoint([
                'logic/README.md',
                'logic/generated/concerto@1.0.0.ts',
                'logic/generated/io.clause.latedeliveryandpenalty@0.1.0.ts',
                'logic/utils/helpers.ts',
                'logic/mycontract.ts',
            ])).toBe('logic/mycontract.ts');
        });

        test('throws when there is no entry point', () => {
            expect(() => resolveLogicEntryPoint(['logic/README.md', 'logic/generated/concerto.ts']))
                .toThrow(/requires a TypeScript entry point/);
        });

        test('throws when the entry point is ambiguous', () => {
            expect(() => resolveLogicEntryPoint(['logic/a.ts', 'logic/b.ts']))
                .toThrow(/multiple candidate entry points \(logic\/a\.ts, logic\/b\.ts\)/);
        });

        test('should init and trigger a template whose logic is not named logic.ts', async () => {
            const template = await loadTemplateWithLogicFile('mycontract.ts');
            const templateArchiveProcessor = new TemplateArchiveProcessor(template);
            const request = {
                "$class": "io.clause.latedeliveryandpenalty@0.1.0.LateDeliveryAndPenaltyRequest",
                "forceMajeure": false,
                "agreedDelivery": "2017-10-07T16:38:01.412Z",
                "goodsValue": 100,
                "$timestamp": "2017-10-07T16:38:01.412Z"
            };

            const compiledCode = await templateArchiveProcessor.compileLogic();
            expect(compiledCode['logic/logic.ts']).toBeUndefined();
            expect(compiledCode['logic/mycontract.ts'].code).toContain('LateDeliveryAndPenalty');

            const stateResponse = await templateArchiveProcessor.init(VALID_DATA);
            const response = await templateArchiveProcessor.trigger(VALID_DATA, request, stateResponse.state);
            expect((response.result as { penalty?: number }).penalty).toBe(2625);
        });
    });
});

// Kept in this file rather than its own suite: loading template logic in a second test
// file within the same Jest worker fails with "Test environment has been torn down".
describe('template archive processor - logic that only defines trigger', () => {
    const data = {
        $class: 'org.example@0.0.1.TemplateModel',
        clauseId: 'test',
        $identifier: 'test',
        name: 'World'
    };
    const request = {
        $class: 'org.example@0.0.1.GreetingRequest',
        $timestamp: '2026-01-01T00:00:00.000Z',
        greeting: 'Hello'
    };
    const typeMismatch = 'Invalid template data: expected a resource assignable to ' +
        "'org.example@0.0.1.TemplateModel', got 'org.example@0.0.1.GreetingRequest'.";

    let templateArchiveProcessor: TemplateArchiveProcessor;

    beforeAll(async () => {
        const template = await Template.fromDirectory('test/archives/inherited-init', {offline: true});
        templateArchiveProcessor = new TemplateArchiveProcessor(template);
    });

    test('init returns an empty state when the logic inherits the default init', async () => {
        const response = await templateArchiveProcessor.init(data);
        expect(response).toEqual({ state: {} });
    });

    test('trigger works with the state returned by the inherited init', async () => {
        const { state } = await templateArchiveProcessor.init(data);
        const response = await templateArchiveProcessor.trigger(data, request, state);
        expect(response.result).toMatchObject({
            $class: 'org.example@0.0.1.GreetingResponse',
            message: 'Hello World'
        });
    });

    test('rejects unrelated template data in init before compiling logic', async () => {
        const processor = new TemplateArchiveProcessor(templateArchiveProcessor.template);
        const compile = jest.spyOn(processor, 'compileLogic');

        await expect(processor.init(request)).rejects.toThrow(typeMismatch);
        expect(compile).not.toHaveBeenCalled();
    });

    test('rejects unrelated template data in trigger after a CTA reload', async () => {
        const archive = await templateArchiveProcessor.template.toArchive('typescript');
        const template = await Template.fromArchive(archive, { offline: true });
        const processor = new TemplateArchiveProcessor(template);
        const compile = jest.spyOn(processor, 'compileLogic');

        await expect(processor.trigger(request, request)).rejects.toThrow(typeMismatch);
        expect(compile).not.toHaveBeenCalled();
    });

    test('rejects unrelated template data before invoking the LLM', async () => {
        const loader = jest.fn().mockRejectedValue(new Error('Unexpected SDK load'));
        const processor = new TemplateArchiveProcessor(
            templateArchiveProcessor.template,
            { mode: 'force', provider: { provider: 'openai', apiKey: 'unused', model: 'unused', retries: 0 } },
            { openai: loader }
        );

        await expect(processor.init(request)).rejects.toThrow(typeMismatch);
        await expect(processor.trigger(request, request)).rejects.toThrow(typeMismatch);
        expect(loader).not.toHaveBeenCalled();
    });

    test('accepts a subclass of the selected template-data model', async () => {
        const template = await Template.fromDirectory('test/archives/inherited-init', { offline: true });
        template.getModelManager().addCTOModel(
            'namespace org.example.extended@0.0.1\n' +
            'import org.example@0.0.1.TemplateModel\n' +
            'asset ExtendedTemplateModel extends TemplateModel { o String extra }'
        );
        const processor = new TemplateArchiveProcessor(template);
        const extendedData = { ...data, $class: 'org.example.extended@0.0.1.ExtendedTemplateModel', extra: 'value' };

        const { state } = await processor.init(extendedData);
        const response = await processor.trigger(extendedData, request, state);
        expect(response.result).toMatchObject({ message: 'Hello World' });
    });

    test.each([undefined, null])('passes absent data (%s) through to inherited init', async (absentData) => {
        await expect(templateArchiveProcessor.init(absentData)).resolves.toEqual({ state: {} });
    });

    test.each([false, 0, ''])('validates supplied falsy data (%p) as a resource', async (invalidData) => {
        await expect(templateArchiveProcessor.init(invalidData)).rejects.toThrow('Does not contain a $class type identifier');
    });
});

// init() and trigger() both return events, and both must check them (#255).
describe('template archive processor - events', () => {
    const NS = 'io.clause.latedeliveryandpenalty@0.1.0';
    const TIMESTAMP = '2026-01-01T00:00:00.000Z';
    const EVENT = { $class: `${NS}.LateDeliveryAndPenaltyEvent`, $timestamp: TIMESTAMP, penaltyCalculated: true };
    const DEPOSIT = { $class: `${NS}.DepositObligation`, $identifier: 'deposit', $timestamp: TIMESTAMP, amount: 100 };
    const REQUEST = {
        $class: `${NS}.LateDeliveryAndPenaltyRequest`, $timestamp: TIMESTAMP,
        forceMajeure: false, agreedDelivery: TIMESTAMP, goodsValue: 200
    };
    const TERMS = {
        $class: `${NS}.TemplateModel`,
        forceMajeure: true,
        penaltyDuration: { $class: 'org.accordproject.time@0.3.0.Duration', amount: 2, unit: 'days' },
        penaltyPercentage: 10.5,
        capPercentage: 55,
        termination: { $class: 'org.accordproject.time@0.3.0.Duration', amount: 15, unit: 'days' },
        fractionalPart: 'days'
    };
    const CLAUSE = { ...TERMS, clauseId: 'clause-1', $identifier: 'clause-1' };
    const CONTRACT = { ...TERMS, contractId: 'contract-1', $identifier: 'contract-1' };

    type Method = 'init' | 'trigger';
    type Emitted = { contract?: string }[] | undefined;

    /**
     * Loads the late delivery template with logic whose `method` returns `events`, and
     * a DepositObligation in its model. The template data extends Clause or Contract.
     * A string is used as TypeScript source, for values that JSON can't hold.
     */
    async function loadProcessor(method: Method, events: unknown, base: 'Clause' | 'Contract' = 'Clause') {
        const tempDir = path.join(mkdtempSync(path.join(os.tmpdir(), 'template-engine-events-')), 'template');
        cpSync(TEMPLATE_DIR, tempDir, { recursive: true });
        const modelPath = path.join(tempDir, 'model', 'model.cto');
        writeFileSync(modelPath, readFileSync(modelPath, 'utf-8')
            .replace(/^(namespace .*)$/m, '$1\n\n' +
                'import org.accordproject.contract@0.2.0.Contract\n' +
                'import org.accordproject.runtime@0.2.0.Obligation')
            .replace('asset TemplateModel extends Clause', `asset TemplateModel extends ${base}`)
            + '\nevent DepositObligation extends Obligation {\n  o Double amount\n}\n');
        const source = typeof events === 'string' ? events : JSON.stringify(events);
        const returned = (m: Method) => m === method ? `events: ${source} as any,` : '';
        writeFileSync(path.join(tempDir, 'logic', 'logic.ts'), `
// @ts-expect-error TemplateLogic is imported by the runtime
class EventLogic extends TemplateLogic<any> {
    async init(data: any): Promise<any> {
        return {
            ${returned('init')}
            state: { $class: '${NS}.LateDeliveryAndPenaltyState', $identifier: data.$identifier, count: 0 }
        };
    }
    async trigger(data: any, request: any, state: any): Promise<any> {
        return {
            ${returned('trigger')}
            result: {
                $class: '${NS}.LateDeliveryAndPenaltyResponse', $timestamp: '${TIMESTAMP}',
                penalty: 0, buyerMayTerminate: false
            },
            state
        };
    }
}
export default EventLogic;
`);
        return new TemplateArchiveProcessor(await Template.fromDirectory(tempDir, { offline: true }));
    }

    /** Runs the template up to `method`, whose logic returns `events`, and returns the events that come out. */
    async function emit(method: Method, events: unknown, data: typeof CLAUSE | typeof CONTRACT = CLAUSE): Promise<Emitted> {
        const processor = await loadProcessor(method, events, 'contractId' in data ? 'Contract' : 'Clause');
        const initResult: InitResult = await processor.init(data);
        const result = method === 'init' ? initResult : await processor.trigger(data, REQUEST, initResult.state);
        return result.events as Emitted;
    }

    describe.each<Method>(['init', 'trigger'])('%s', (method) => {
        test('returns valid events unchanged', async () => {
            expect(await emit(method, [EVENT])).toEqual([EVENT]);
        });

        test('accepts an event whose $timestamp is a Date', async () => {
            const source = `[{ ...${JSON.stringify(EVENT)}, $timestamp: new Date('${TIMESTAMP}') }]`;
            expect(await emit(method, source)).toEqual([{ ...EVENT, $timestamp: new Date(TIMESTAMP) }]);
        });

        test('accepts an empty list of events', async () => {
            expect(await emit(method, [])).toEqual([]);
        });

        test.each([
            ['with a property of the wrong type', { ...EVENT, penaltyCalculated: 'yes' },
                'Expected value at path `$.penaltyCalculated` to be of type `Boolean`'],
            ['whose type is not an event', {
                $class: `${NS}.LateDeliveryAndPenaltyResponse`, $timestamp: TIMESTAMP, penalty: 1, buyerMayTerminate: true
            }, /Invalid event:.*must be, or extend, the runtime event type/],
            ['whose type the model does not declare', { $class: 'org.example@1.0.0.NotDeclared', $timestamp: TIMESTAMP },
                'Namespace is not defined for type "org.example@1.0.0.NotDeclared"'],
        ])('rejects an event %s', async (_description, event, message) => {
            // A valid event first: every event is checked, not only the first.
            await expect(emit(method, [EVENT, event])).rejects.toThrow(message);
        });

        test('fills in the contract of an obligation', async () => {
            expect(await emit(method, [DEPOSIT], CONTRACT)).toEqual([{ ...DEPOSIT, contract: 'contract-1' }]);
        });

        test('accepts an obligation without an $identifier', async () => {
            const obligation = { $class: DEPOSIT.$class, $timestamp: TIMESTAMP, amount: 100 };
            expect(await emit(method, [obligation], CONTRACT)).toEqual([{ ...obligation, contract: 'contract-1' }]);
        });

        test('keeps a contract that the logic set', async () => {
            const deposit = { ...DEPOSIT, contract: 'another-contract' };
            expect(await emit(method, [deposit], CONTRACT)).toEqual([deposit]);
        });

        test('rejects an obligation without a contract when the data is not a Contract', async () => {
            await expect(emit(method, [DEPOSIT])).rejects.toThrow('Cannot populate the required \'contract\' back-reference');
        });
    });

    test('init returns no events when the logic emits none', async () => {
        const processor = await loadProcessor('trigger', [EVENT]);
        expect((await processor.init(CLAUSE)).events).toBeUndefined();
    });
});
