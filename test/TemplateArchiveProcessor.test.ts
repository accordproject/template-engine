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

    describe('compiled logic cache on init and trigger', () => {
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

        // the sample logic stamps $timestamp from the wall clock, so leave it out of comparisons
        const withoutTimestamps = (value: unknown) =>
            JSON.parse(JSON.stringify(value, (key, field) => (key === '$timestamp' ? undefined : field)));

        afterEach(() => {
            jest.restoreAllMocks();
        });

        test('should compile the logic once across repeated cached init and trigger calls', async () => {
            const template = await loadTemplate();
            const templateArchiveProcessor = new TemplateArchiveProcessor(template);
            const compileSpy = jest.spyOn(TypeScriptToJavaScriptCompiler.prototype, 'compile');

            let { state } = await templateArchiveProcessor.init(data, undefined, undefined, true);
            const compilationsForOneCall = compileSpy.mock.calls.length;
            expect(compilationsForOneCall).toBeGreaterThan(0);

            for (let n = 1; n <= 3; n++) {
                const response = await templateArchiveProcessor.trigger(data, request, state, undefined, undefined, true);
                state = response.state;
                expect((state as { count?: number }).count).toBe(n);
            }
            await templateArchiveProcessor.init(data, undefined, undefined, true);

            expect(compileSpy).toHaveBeenCalledTimes(compilationsForOneCall);
            // the first call compiles each TypeScript file once (the cached result is returned without compiling)
            const compiledFiles = Object.keys(await templateArchiveProcessor.compileLogic(true));
            expect(compilationsForOneCall).toBe(compiledFiles.length);
        });

        test('should recompile the logic on every call when the cache is not enabled', async () => {
            const template = await loadTemplate();
            const templateArchiveProcessor = new TemplateArchiveProcessor(template);
            const compileSpy = jest.spyOn(TypeScriptToJavaScriptCompiler.prototype, 'compile');

            const { state } = await templateArchiveProcessor.init(data);
            const compilationsForOneCall = compileSpy.mock.calls.length;
            await templateArchiveProcessor.trigger(data, request, state);
            await templateArchiveProcessor.trigger(data, request, state);

            expect(compileSpy).toHaveBeenCalledTimes(compilationsForOneCall * 3);
        });

        test('should return the same results with and without the cache', async () => {
            const template = await loadTemplate();
            const now = '2024-01-01T00:00:00.000Z';
            const uncached = new TemplateArchiveProcessor(template);
            const cached = new TemplateArchiveProcessor(template);

            const uncachedInit = await uncached.init(data, now);
            const cachedInit = await cached.init(data, now, 0, true);
            expect(cachedInit).toEqual(uncachedInit);

            const uncachedTrigger = await uncached.trigger(data, request, uncachedInit.state, now);
            await cached.trigger(data, request, cachedInit.state, now, 0, true);
            const cachedTrigger = await cached.trigger(data, request, cachedInit.state, now, 0, true);
            expect(withoutTimestamps(cachedTrigger)).toEqual(withoutTimestamps(uncachedTrigger));
        });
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
