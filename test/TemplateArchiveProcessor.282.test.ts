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

import { cpSync, mkdtempSync, renameSync, rmSync, writeFileSync, mkdirSync } from 'fs';
import os from 'os';
import path from 'path';
import { Template } from '@accordproject/cicero-core';
import { TemplateArchiveProcessor } from '../src/TemplateArchiveProcessor';
import { TypeScriptToJavaScriptCompiler } from '../src/TypeScriptToJavaScriptCompiler';

describe('issue #282 - draft logic entry point compatibility', () => {
    const tempRoots: string[] = [];

    const data = {
        $class: 'io.clause.latedeliveryandpenalty@0.1.0.TemplateModel',
        forceMajeure: true,
        penaltyDuration: {
            $class: 'org.accordproject.time@0.3.0.Duration',
            amount: 2,
            unit: 'days'
        },
        penaltyPercentage: 10.5,
        capPercentage: 55,
        termination: {
            $class: 'org.accordproject.time@0.3.0.Duration',
            amount: 15,
            unit: 'days'
        },
        fractionalPart: 'days',
        clauseId: 'c88e5ed7-c3e0-4249-a99c-ce9278684ac8',
        $identifier: 'c88e5ed7-c3e0-4249-a99c-ce9278684ac8'
    };

    async function loadProcessor(filename: string) {
        return loadCustomProcessor(directory => {
            if (filename !== 'logic.ts') {
                renameSync(
                    path.join(directory, 'logic', 'logic.ts'),
                    path.join(directory, 'logic', filename)
                );
            }
        });
    }

    afterEach(() => {
        jest.restoreAllMocks();

        for (const root of tempRoots.splice(0)) {
            rmSync(root, { recursive: true, force: true });
        }
    });

    test('T01 conventional filename remains supported', async () => {
        const processor = await loadProcessor('logic.ts');

        const result = await processor.draft(
            data,
            'markdown',
            {},
            '2026-12-20T12:00:00.000Z'
        );

        expect(result).toContain('penalty multiplier of 26.25');
    });

    test('T02 alternative filename supports formula drafting', async () => {
        const processor = await loadProcessor('mycontract.ts');

        const result = await processor.draft(
            data,
            'markdown',
            {},
            '2026-12-20T12:00:00.000Z'
        );

        expect(result).toContain('penalty multiplier of 26.25');
    });

    test('T03 alternative filename exposes compiled helpers', async () => {
        const processor = await loadProcessor('mycontract.ts');

        const compiled = await processor.compileUserLogicForDraft();

        expect(compiled).toBeDefined();
        expect(compiled?.symbols).toContain('calc');
        expect(compiled?.prelude).toContain('function calc(');
    });

    test('T04 alternative filename reuses cached compilation', async () => {
        const processor = await loadProcessor('mycontract.ts');

        const compiled = await processor.compileLogic(true);

        expect(compiled['logic/mycontract.ts']).toBeDefined();

        const spy = jest.spyOn(
            TypeScriptToJavaScriptCompiler.prototype,
            'compile'
        );

        const userLogic = await processor.compileUserLogicForDraft();

        expect(userLogic).toBeDefined();
        expect(userLogic?.symbols).toContain('calc');
        expect(userLogic?.compiledJs).toBe(
            compiled['logic/mycontract.ts'].code
        );
        expect(spy).not.toHaveBeenCalled();
    });

    async function loadCustomProcessor(
        configure: (directory: string) => void
    ) {
        const root = mkdtempSync(
            path.join(os.tmpdir(), 'template-engine-282-compat-')
        );
        tempRoots.push(root);

        const directory = path.join(root, 'template');

        cpSync(
            'test/archives/formula-uses-logic-helper',
            directory,
            { recursive: true }
        );

        configure(directory);

        const template = await Template.fromDirectory(
            directory,
            { offline: true }
        );

        return new TemplateArchiveProcessor(template);
    }

    function getScriptIdentifiers(processor: TemplateArchiveProcessor): string[] {
        return processor.template
            .getLogicManager()
            .getScriptManager()
            .getScriptsForTarget('typescript')
            .map((script: { getIdentifier(): string }) => script.getIdentifier());
    }

    test('T05 conventional filename takes precedence', async () => {
        const processor = await loadCustomProcessor(directory => {
            writeFileSync(
                path.join(directory, 'logic', 'alternative.ts'),
                'function alternativeHelper() { return 999; }'
            );
        });

        expect(getScriptIdentifiers(processor)).toEqual(
            expect.arrayContaining([
                'logic/logic.ts',
                'logic/alternative.ts'
            ])
        );

        const userLogic = await processor.compileUserLogicForDraft();

        expect(userLogic?.symbols).toContain('calc');
        expect(userLogic?.symbols).not.toContain('alternativeHelper');

        const result = await processor.draft(data, 'markdown', {});
        expect(result).toContain('penalty multiplier of 26.25');
    });

    test('T06 ambiguous alternative filenames return undefined', async () => {
        const processor = await loadCustomProcessor(directory => {
            renameSync(
                path.join(directory, 'logic', 'logic.ts'),
                path.join(directory, 'logic', 'first.ts')
            );

            writeFileSync(
                path.join(directory, 'logic', 'second.ts'),
                'function secondHelper() { return 2; }'
            );
        });

        const identifiers = getScriptIdentifiers(processor);

        expect(identifiers).toEqual(
            expect.arrayContaining([
                'logic/first.ts',
                'logic/second.ts'
            ])
        );
        expect(identifiers).not.toContain('logic/logic.ts');

        await expect(
            processor.compileUserLogicForDraft()
        ).resolves.toBeUndefined();
    });

    test('T07 generated files are not selected as logic entry points', async () => {
        const processor = await loadCustomProcessor(directory => {
            rmSync(path.join(directory, 'logic', 'logic.ts'));

            const generated = path.join(directory, 'logic', 'generated');
            mkdirSync(generated, { recursive: true });

            writeFileSync(
                path.join(generated, 'generated-helper.ts'),
                'function generatedHelper() { return 3; }'
            );
        });

        const identifiers = getScriptIdentifiers(processor);

        expect(identifiers).toContain(
            'logic/generated/generated-helper.ts'
        );
        expect(identifiers).not.toContain('logic/logic.ts');

        expect(
            identifiers.filter(id => /^logic\/[^/]+\.ts$/.test(id))
        ).toHaveLength(0);

        await expect(
            processor.compileUserLogicForDraft()
        ).resolves.toBeUndefined();
    });

    test('T08 cached alternative logic supports actual drafting', async () => {
        const processor = await loadProcessor('mycontract.ts');

        await processor.compileLogic(true);

        const result = await processor.draft(
            data,
            'markdown',
            {},
            '2026-12-20T12:00:00.000Z'
        );

        expect(result).toContain('penalty multiplier of 26.25');
    });
});