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

import { Template } from '@accordproject/cicero-core';
import { lintLogic, LogicLintWarning } from '../../src/lint/logicLint';
import { DENIED_GLOBALS, DENIED_MATH } from '../../src/sandbox/policy';
import { TemplateArchiveProcessor } from '../../src/TemplateArchiveProcessor';

/**
 * The rule and name of each finding, in order.
 * @param {string} source - logic source
 * @returns {Promise<string[]>} `rule name` per finding
 */
async function findings(source: string): Promise<string[]> {
    return (await lintLogic(source)).map(w => `${w.rule} ${w.name}`);
}

describe('lintLogic', () => {
    test('finds denied globals, however they are used', async () => {
        expect(await findings(`
            const a = Date.now();
            const b = new Date();
            const c = globalThis.fetch;
            const d = globalThis['process'];
            setTimeout(() => undefined, 0);
            const e = performance.now();
        `)).toEqual([
            'denied-global Date', 'denied-global Date', 'denied-global fetch',
            'denied-global process', 'denied-global setTimeout', 'denied-global performance',
        ]);
    });

    test('finds every denied global and Math function in the policy', async () => {
        for (const name of DENIED_GLOBALS) {
            expect(await findings(`const x = ${name};`)).toEqual([`denied-global ${name}`]);
        }
        for (const name of DENIED_MATH) {
            expect(await findings(`const x = Math.${name}(0.5, 0.5);`)).toEqual([`denied-math Math.${name}`]);
        }
    });

    test('allows the exact Math functions', async () => {
        expect(await findings('const x = Math.floor(Math.sqrt(16) * Math.abs(-2));')).toEqual([]);
    });

    test('finds denied modules and dynamic import', async () => {
        expect(await findings(`
            import dayjs from 'dayjs';
            const a = dayjs();
            async function load() { return import('fs'); }
        `)).toEqual(['denied-module dayjs', 'dynamic-import import()']);
    });

    test('finds locale-dependent formatting', async () => {
        expect(await findings(`
            const a = (1234.5).toLocaleString('fr');
            const b = new Intl.NumberFormat('en').format(1);
            const c = 'a'.localeCompare('b');
            const d = s.toLocaleUpperCase();
        `)).toEqual([
            'locale-dependent toLocaleString', 'locale-dependent Intl',
            'locale-dependent localeCompare', 'locale-dependent toLocaleUpperCase',
        ]);
    });

    test('ignores types, property names and names the file declares itself', async () => {
        expect(await findings(`
            type T = { Date: Date; fetch: string };
            function f(d: Date, process: string): Promise<Date> { return Promise.resolve(d); }
            const o = { setTimeout: 1, Date: 2 };
            o.Date = 3;
            class C { crypto = 1; Buffer() { return 1; } }
            const fetch = (x: string) => x;
            fetch('ok');
            let x: typeof Date;
        `)).toEqual([]);
    });

    test('gives a position and advice', async () => {
        const [warning] = await lintLogic('const ok = 1;\n  const t = new Date().toISOString();\n', 'logic/logic.ts');
        expect(warning).toEqual<LogicLintWarning>({
            rule: 'denied-global',
            name: 'Date',
            file: 'logic/logic.ts',
            line: 2,
            column: 17,
            message: 'Date is denied in template logic (docs/sandbox.md): take the time from the `now` argument of init and trigger',
        });
    });
});

describe('TemplateArchiveProcessor.lintLogic', () => {
    jest.setTimeout(60000);

    test('finds the clock reads in a sample template, and nothing in generated code', async () => {
        const template = await Template.fromDirectory('test/archives/latedeliveryandpenalty-typescript', { offline: true });
        const warnings = await new TemplateArchiveProcessor(template).lintLogic();
        expect(warnings.map(w => `${w.file}:${w.line} ${w.name}`)).toEqual(['logic/logic.ts:33 Date', 'logic/logic.ts:45 Date']);
    });

    test('finds every hostile probe in the determinism probe template', async () => {
        const template = await Template.fromDirectory('test/determinism/archives/acd2f023063e8827ad9710422a7ee7928b2311ea767a880fab358453ce02feff', { offline: true });
        const names = new Set((await new TemplateArchiveProcessor(template).lintLogic()).map(w => w.name));
        // the probe reaches timers, fetch, process and the approximated Math functions
        // through aliases (`g.fetch`, `math[fn]`), which only the sandbox catches
        expect([...names].sort()).toEqual(['Atomics', 'Date', 'FinalizationRegistry', 'Math.random', 'SharedArrayBuffer', 'WeakRef', 'dayjs']);
    });

    test('finds nothing in a template without logic', async () => {
        const template = await Template.fromDirectory('test/archives/no-logic-template', { offline: true });
        expect(await new TemplateArchiveProcessor(template).lintLogic()).toEqual([]);
    });
});
