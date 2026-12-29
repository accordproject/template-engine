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

import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { Template } from '@accordproject/cicero-core';
import { TemplateArchiveProcessor } from '../../src/TemplateArchiveProcessor';
import { SandboxFault } from '../../src/sandbox/QuickJSSandbox';

// The opt-in logic sandbox (#228) on a real template. Its trigger stamps the
// event with `new Date()`, as every template in cicero-template-library does
// today, so it faults under the sandbox until it takes the time from `now`.

const ARCHIVE = 'test/archives/latedeliveryandpenalty-typescript';
const NOW = '2026-01-01T00:00:00.000Z';

const DATA = {
    $class: 'io.clause.latedeliveryandpenalty@0.1.0.TemplateModel',
    forceMajeure: true,
    penaltyDuration: { $class: 'org.accordproject.time@0.3.0.Duration', amount: 2, unit: 'days' },
    penaltyPercentage: 10.5,
    capPercentage: 55,
    termination: { $class: 'org.accordproject.time@0.3.0.Duration', amount: 15, unit: 'days' },
    fractionalPart: 'days',
    clauseId: 'c88e5ed7-c3e0-4249-a99c-ce9278684ac8',
    $identifier: 'c88e5ed7-c3e0-4249-a99c-ce9278684ac8',
};

const REQUEST = {
    $class: 'io.clause.latedeliveryandpenalty@0.1.0.LateDeliveryAndPenaltyRequest',
    forceMajeure: false,
    agreedDelivery: '2017-10-07T16:38:01.412Z',
    goodsValue: 100,
    $timestamp: '2017-10-07T16:38:01.412Z',
};

/**
 * A copy of the test template whose logic takes the time from the `now`
 * argument instead of reading the clock.
 * @returns {Promise<Template>} the template
 */
async function deterministicTemplate(): Promise<Template> {
    const dir = path.join(mkdtempSync(path.join(os.tmpdir(), 'template-engine-sandbox-')), 'template');
    cpSync(ARCHIVE, dir, { recursive: true });
    const logicFile = path.join(dir, 'logic', 'logic.ts');
    const logic = readFileSync(logicFile, 'utf-8');
    const migrated = logic
        .replace('state:ILateDeliveryAndPenaltyState) :', 'state:ILateDeliveryAndPenaltyState, now: string) :')
        .replace(/new Date\(\)\.toISOString\(\)/g, 'now');
    expect(migrated).not.toEqual(logic);
    expect(migrated).not.toMatch(/new Date/);
    writeFileSync(logicFile, migrated);
    return Template.fromDirectory(dir, { offline: true });
}

describe('TemplateArchiveProcessor with the logic sandbox', () => {
    jest.setTimeout(60000);

    test('inits a template as it does without the sandbox', async () => {
        const template = await Template.fromDirectory(ARCHIVE, { offline: true });
        const sandboxed = await new TemplateArchiveProcessor(template, undefined, undefined, { sandbox: true }).init(DATA, NOW);
        const plain = await new TemplateArchiveProcessor(template).init(DATA, NOW);
        expect(sandboxed).toEqual(plain);
        expect((sandboxed.state as { count: number }).count).toBe(0);
    });

    test('faults a trigger that reads the clock', async () => {
        const template = await Template.fromDirectory(ARCHIVE, { offline: true });
        const processor = new TemplateArchiveProcessor(template, undefined, undefined, { sandbox: true });
        const { state } = await processor.init(DATA, NOW);
        const error = await processor.trigger(DATA, REQUEST, state, NOW).catch(e => e);
        expect(error).toBeInstanceOf(SandboxFault);
        expect((error as SandboxFault).kind).toBe('DENIED');
        expect((error as SandboxFault).denials).toEqual(['Date']);
    });

    test('triggers a template that takes the time from now, as it does without the sandbox', async () => {
        const template = await deterministicTemplate();
        const run = async (processor: TemplateArchiveProcessor) => {
            const { state } = await processor.init(DATA, NOW);
            return processor.trigger(DATA, REQUEST, state, NOW);
        };
        const sandboxed = await run(new TemplateArchiveProcessor(template, undefined, undefined, { sandbox: { limits: { deadlineMs: 5000 } } }));
        expect(sandboxed).toEqual(await run(new TemplateArchiveProcessor(template)));
        expect((sandboxed.result as { penalty: number }).penalty).toBe(2625);
        expect((sandboxed.events[0] as { $timestamp: string }).$timestamp).toBe(NOW);
    });

    test('does not load QuickJS unless the sandbox is on', async () => {
        const template = await Template.fromDirectory(ARCHIVE, { offline: true });
        const loadQuickJS = jest.fn(() => import('quickjs-emscripten'));
        await new TemplateArchiveProcessor(template).init(DATA, NOW);
        expect(loadQuickJS).not.toHaveBeenCalled();
        await new TemplateArchiveProcessor(template, undefined, undefined, { sandbox: { loadQuickJS } }).init(DATA, NOW);
        expect(loadQuickJS).toHaveBeenCalledTimes(1);
    });
});
