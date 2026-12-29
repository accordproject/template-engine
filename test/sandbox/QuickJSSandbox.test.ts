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

import * as fs from 'fs';
import { QuickJSSandbox, SandboxFault, SandboxFaultKind } from '../../src/sandbox/QuickJSSandbox';
import { DENIED_GLOBALS, DENIED_MATH } from '../../src/sandbox/policy';

// The determinism vectors (test/determinism) cover every denied global through
// the engine. These tests cover the sandbox itself: limits, isolation and loading.

/**
 * A compiled logic module whose default export has the given class body.
 * @param {string} body - the class body
 * @param {string} [prefix] - code before the class, e.g. imports
 * @returns {string} the module
 */
function logic(body: string, prefix = ''): string {
    return `${prefix}\nclass Logic { ${body} }\nexport default Logic;\n`;
}

/**
 * Runs a trigger and returns the Fault it ends in.
 * @param {QuickJSSandbox} sandbox - the sandbox
 * @param {string} code - the module
 * @returns {Promise<SandboxFault>} the Fault
 */
async function faultOf(sandbox: QuickJSSandbox, code: string): Promise<SandboxFault> {
    try {
        await sandbox.run(code, 'trigger', []);
    } catch (error) {
        if (error instanceof SandboxFault) {
            return error;
        }
        throw error;
    }
    throw new Error('the step committed');
}

describe('QuickJSSandbox', () => {
    jest.setTimeout(60000);
    const sandbox = new QuickJSSandbox();

    test('passes the arguments in and the result out as JSON, keeping undefined', async () => {
        const code = logic('async trigger(data, request, state) { return { sum: data.a + request.b, stateIsUndefined: state === undefined }; }');
        expect(await sandbox.run(code, 'trigger', [{ a: 1 }, { b: 2 }, undefined])).toEqual({ sum: 3, stateIsUndefined: true });
        expect(await sandbox.run(logic('async init() { return undefined; }'), 'init', [])).toBeUndefined();
    });

    test('runs synchronous handlers too', async () => {
        expect(await sandbox.run(logic('trigger() { return 42; }'), 'trigger', [])).toBe(42);
    });

    test('allows the exact Math functions', async () => {
        const code = logic('async trigger() { return [Math.abs(-1), Math.floor(2.5), Math.sqrt(16), Math.max(1, 2), Math.round(2.5)]; }');
        expect(await sandbox.run(code, 'trigger', [])).toEqual([1, 2, 4, 2, 3]);
    });

    test('denies every global and Math function in the policy', async () => {
        for (const name of DENIED_GLOBALS) {
            const fault = await faultOf(sandbox, logic(`async trigger() { return typeof globalThis[${JSON.stringify(name)}].x; }`));
            expect([name, fault.kind, fault.denials[0]]).toEqual([name, 'DENIED', name]);
        }
        for (const name of DENIED_MATH) {
            const fault = await faultOf(sandbox, logic(`async trigger() { return Math[${JSON.stringify(name)}](0.5, 0.5); }`));
            expect([name, fault.kind, fault.denials[0]]).toEqual([name, 'DENIED', `Math.${name}`]);
        }
    });

    test('faults a denial that the logic catches', async () => {
        const fault = await faultOf(sandbox, logic('async trigger() { try { return Date.now(); } catch { return 0; } }'));
        expect(fault.kind).toBe('DENIED');
        expect(fault.denials).toEqual(['Date']);
    });

    test('denies a global used at module scope, when the logic is loaded', async () => {
        const fault = await faultOf(sandbox, logic('async trigger() { return 1; }', 'export const LOADED_AT = Date.now();'));
        expect(fault.kind).toBe('DENIED');
    });

    test('lets the logic import dayjs, but not use it', async () => {
        const prefix = "import dayjs from 'dayjs';";
        expect(await sandbox.run(logic('async trigger() { return 1; }', prefix), 'trigger', [])).toBe(1);
        expect((await faultOf(sandbox, logic('async trigger() { return dayjs().format(); }', prefix))).denials).toEqual(['dayjs']);
    });

    test('refuses any other import, static or dynamic', async () => {
        // an import the logic never uses is dropped when the module is compiled, so it is harmless
        expect((await faultOf(sandbox, logic('async trigger() { return fs.readFileSync; }', "import fs from 'fs';"))).message)
            .toMatch(/UNCAUGHT.*Cannot find module fs/);
        expect((await faultOf(sandbox, logic("async trigger() { return (await import('fs')).readFileSync; }"))).message)
            .toMatch(/UNCAUGHT.*Cannot find module fs/);
    });

    test('reports the logic\'s own error as UNCAUGHT', async () => {
        const fault = await faultOf(sandbox, logic("async trigger() { throw new Error('boom'); }"));
        expect([fault.kind, fault.message]).toEqual(['UNCAUGHT', 'Template logic fault (UNCAUGHT): Error: boom']);
    });

    test('faults a handler that never settles', async () => {
        const fault = await faultOf(sandbox, logic('async trigger() { await new Promise(() => undefined); }'));
        expect(fault.message).toMatch(/UNCAUGHT.*did not settle/);
    });

    test.each<[string, string, Record<string, number>, RegExp]>([
        ['an unbounded loop', 'trigger() { for (;;) { /* spin */ } }', { deadlineMs: 200 }, /deadline/],
        ['unbounded recursion', 'trigger() { const f = () => f() + 1; return f(); }', {}, /stack limit/],
        ['unbounded memory', "trigger() { const a = []; for (;;) { a.push('x'.repeat(1 << 16) + a.length); } }", { memoryBytes: 4 * 1024 * 1024, deadlineMs: 30000 }, /memory limit/],
    ])('ends %s in a LIMIT Fault', async (_, body, limits, reason) => {
        const limited = new QuickJSSandbox({ limits });
        const fault = await faultOf(limited, logic(body));
        expect(fault.kind).toBe<SandboxFaultKind>('LIMIT');
        expect(fault.message).toMatch(reason);
        // the sandbox still works for the next step, even after running out of memory
        expect(await limited.run(logic('trigger() { return 1; }'), 'trigger', [])).toBe(1);
    });

    // A promise turns the interrupt into a rejection, which logic could swallow.
    test.each([
        ['once, in a promise', 'trigger() { let n = 0; new Promise(() => { for (;;) { n++; } }); return n; }'],
        ['once, in an async function', 'async trigger() { let n = 0; await Promise.allSettled([(async () => { for (;;) { n++; } })()]); return n; }'],
        ['forever, in promises', 'trigger() { for (;;) { new Promise(() => { for (;;) { /* spin */ } }); } }'],
        ['forever, in async functions', 'trigger() { const f = async () => { for (;;) { /* spin */ } }; for (;;) { f(); } }'],
        ['forever, catching every error', 'trigger() { for (;;) { try { new Promise(() => { for (;;) { /* spin */ } }); } catch { /* go on */ } } }'],
        ['forever, in promise jobs', 'trigger() { const f = () => Promise.resolve().then(() => { for (;;) { /* spin */ } }).catch(f); return f(); }'],
        // Closing the iterator rethrows the interrupt as an error that logic can catch.
        ['forever, in an iterator helper', `trigger() {
            const item = { done: false, value: 0 };
            const iterator = { next: () => item };
            const spin = () => { for (;;) { /* spin */ } };
            for (;;) { try { Iterator.prototype.forEach.call(iterator, spin); } catch { /* go on */ } }
        }`],
        ['forever, in nested iterator helpers', `trigger() {
            const item = { done: false, value: 0 };
            const iterator = { next: () => item };
            const spin = () => { for (;;) { /* spin */ } };
            const nested = () => { for (;;) { try { Iterator.prototype.reduce.call(iterator, spin, 0); } catch { /* go on */ } } };
            for (;;) { try { Iterator.prototype.forEach.call(iterator, nested); } catch { /* go on */ } }
        }`],
        ['while its error is read', "trigger() { throw { get name() { for (;;) { /* spin */ } }, message: 'x' }; }"],
    ])('faults a step that swallows the deadline %s', async (_, body) => {
        const limited = new QuickJSSandbox({ limits: { deadlineMs: 200 } });
        const fault = await faultOf(limited, logic(body));
        expect(fault).toMatchObject({ kind: 'LIMIT', message: expect.stringMatching(/deadline/) });
        expect(await limited.run(logic('trigger() { return 1; }'), 'trigger', [])).toBe(1);
    });

    test.each(['out of memory', 'stack overflow'])('does not mistake the logic\'s own "%s" error for a limit', async (message) => {
        const fault = await faultOf(sandbox, logic(`trigger() { throw new Error('${message}'); }`));
        expect([fault.kind, fault.message]).toEqual(['UNCAUGHT', `Template logic fault (UNCAUGHT): Error: ${message}`]);
    });

    test.each([
        ['JSON.stringify', "JSON.stringify = () => '{';"],
        ['JSON.parse', 'JSON.parse = () => { throw new Error(); };'],
    ])('passes values in and out when the logic replaces %s', async (_, prefix) => {
        expect(await sandbox.run(logic('trigger(data) { return { got: data.a }; }', prefix), 'trigger', [{ a: 1 }])).toEqual({ got: 1 });
    });

    test('lets the logic log, to nowhere', async () => {
        const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
        expect(await sandbox.run(logic("trigger() { console.log('hi'); console.error({}); return 1; }"), 'trigger', [])).toBe(1);
        expect(log).not.toHaveBeenCalled();
        log.mockRestore();
    });

    test('has every console method that logic compiles against', async () => {
        const source = fs.readFileSync('./src/TypeScriptToJavaScriptCompiler.ts', 'utf8');
        const methods = [...source.match(/^interface Console \{[^}]*\}/m)![0].matchAll(/^ {4}(\w+)\(/gm)].map(m => m[1]);
        expect(methods).toEqual(expect.arrayContaining(['log', 'table', 'group', 'time']));
        const code = logic(`trigger() { ${methods.map(m => `console.${m}('x');`).join(' ')} return 1; }`);
        expect(await sandbox.run(code, 'trigger', [])).toBe(1);
    });

    // QuickJS's own limit bounds one allocation, not their sum, so count what the logic could hold.
    test.each([
        ['typed arrays', 'new Uint8Array(100000).fill(1)'],
        ['strings', "'x'.repeat(100000) + a.length"],
    ])('bounds the total of many small %s', async (_, chunk) => {
        const limited = new QuickJSSandbox({ limits: { memoryBytes: 8 * 1024 * 1024, deadlineMs: 30000 } });
        const code = logic(`trigger() { const a = []; try { for (;;) { a.push(${chunk}); } } catch { const held = a.length; a.length = 0; return held; } }`);
        const held = await limited.run(code, 'trigger', []) as number;
        expect(held).toBeGreaterThan(0);
        expect(held * 100000).toBeLessThan((16 + 8) * 1024 * 1024);
    });

    test('keeps working when steps run out of memory again and again', async () => {
        const limited = new QuickJSSandbox({ limits: { memoryBytes: 8 * 1024 * 1024, deadlineMs: 30000 } });
        for (const chunk of ['new Uint8Array(100000).fill(1)', '{ n: 1 }', "'x'.repeat(100000) + a.length"]) {
            const fault = await faultOf(limited, logic(`trigger() { const a = []; for (;;) { a.push(${chunk}); } }`));
            expect(fault).toMatchObject({ kind: 'LIMIT', message: expect.stringMatching(/memory limit/) });
            expect(await limited.run(logic('trigger() { return 1; }'), 'trigger', [])).toBe(1);
        }
    });

    test('does not mistake a thrown null for running out of memory', async () => {
        expect((await faultOf(sandbox, logic('trigger() { throw null; }'))).kind).toBe<SandboxFaultKind>('UNCAUGHT');
    });

    test('gives every step a fresh realm', async () => {
        const code = logic('trigger() { globalThis.counter = (globalThis.counter ?? 0) + 1; return globalThis.counter; }');
        expect(await sandbox.run(code, 'trigger', [])).toBe(1);
        expect(await sandbox.run(code, 'trigger', [])).toBe(1);
    });

    test('leaves the host\'s globals alone', async () => {
        await faultOf(sandbox, logic('trigger() { return Date.now(); }'));
        expect(typeof Date.now()).toBe('number');
        expect(typeof Math.random()).toBe('number');
    });

    test('loads QuickJS through the loader it is given, once', async () => {
        const loadQuickJS = jest.fn(() => import('quickjs-emscripten'));
        const loaded = new QuickJSSandbox({ loadQuickJS });
        await loaded.run(logic('trigger() { return 1; }'), 'trigger', []);
        await loaded.run(logic('trigger() { return 2; }'), 'trigger', []);
        expect(loadQuickJS).toHaveBeenCalledTimes(1);
    });

    test('names the package when QuickJS cannot be loaded, and retries on the next step', async () => {
        const loadQuickJS = jest.fn(() => Promise.reject(new Error('not installed')));
        const missing = new QuickJSSandbox({ loadQuickJS });
        await expect(missing.run(logic('trigger() { return 1; }'), 'trigger', []))
            .rejects.toThrow(/needs the quickjs-emscripten package.*not installed/);
        await expect(missing.run(logic('trigger() { return 1; }'), 'trigger', [])).rejects.toThrow();
        expect(loadQuickJS).toHaveBeenCalledTimes(2);
    });
});
