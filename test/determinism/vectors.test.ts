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

import { createHash } from 'crypto';
import { readdirSync, readFileSync, statSync } from 'fs';
import path from 'path';
import { Template } from '@accordproject/cicero-core';
import { TemplateArchiveProcessor } from '../../src/TemplateArchiveProcessor';
import { SandboxFault } from '../../src/sandbox/QuickJSSandbox';

/*
 * Runner for the determinism conformance vectors described in docs/sandbox.md.
 *
 * The vectors are engine-independent JSON. This runner maps them onto the
 * current TemplateArchiveProcessor: step 0 calls init(), which also loads the
 * logic module, and each later step calls trigger(). A step that returns is
 * Committed. A step that throws is a Fault only when the error is the one the
 * vector provokes (FAULT_CAUSES below); any other error is a harness error, such
 * as a misspelt probe, a compilation or a validation error, and fails the test
 * instead of standing in for a denial.
 *
 * Every vector also runs with the engine's opt-in sandbox (#228). There a step
 * is a Fault when it ends in a SandboxFault for a denial, or for the logic's own
 * error that the vector provokes, and every vector must conform.
 */

const ROOT = 'test/determinism';
const ARCHIVES = path.join(ROOT, 'archives');
const VECTORS = path.join(ROOT, 'vectors');
const SPEC = 'docs/sandbox.md';

/*
 * Vectors that this engine does not pass without its opt-in sandbox (#228),
 * because it then runs template logic in the host. With the sandbox, every
 * vector must conform. A test here passes while the gap remains, and fails
 * once the engine conforms, so the vector can be moved out of this list.
 * `temporal-now` is a gap on runtimes that have Temporal (Node 26 and later);
 * elsewhere it is skipped (MISSING_ON_THIS_RUNTIME).
 */
const KNOWN_GAPS = new Set([
    'date-now', 'date-constructor', 'date-parse', 'performance-now', 'process-hrtime',
    'dayjs-now', 'dayjs-format',
    'temporal-now',
    'init-date-now', 'module-date-now',
    'math-random', 'crypto-random-uuid', 'crypto-get-random-values',
    'set-timeout', 'set-interval', 'set-immediate',
    'weak-ref', 'finalization-registry',
    'shared-array-buffer', 'atomics',
    'fetch', 'process-env',
    'caught-denial',
    ...['acos', 'acosh', 'asin', 'asinh', 'atan', 'atanh', 'atan2', 'cbrt', 'cos', 'cosh',
        'exp', 'expm1', 'hypot', 'log', 'log1p', 'log10', 'log2', 'pow', 'sin', 'sinh',
        'tan', 'tanh'].map(fn => `math-${fn}`),
]);

/*
 * The logic's own errors that count as a Fault, by vector. Without the sandbox
 * (#228) the engine never denies a call, so the only Fault it can give is the
 * template logic's own uncaught error. With the sandbox, a denial is a Fault
 * too (isExpectedFault below).
 */
const FAULT_CAUSES: Record<string, RegExp> = {
    'control-uncaught-error': /the template logic failed/,
};

/*
 * Vectors whose probed global does not exist on some runtimes. There the probe
 * throws a TypeError whatever the engine does, so the vector says nothing about
 * the engine and is skipped rather than reported as conforming.
 */
const MISSING_ON_THIS_RUNTIME: Record<string, boolean> = {
    'xml-http-request': typeof (globalThis as any).XMLHttpRequest === 'undefined',
    'temporal-now': !(globalThis as any).Temporal?.Now,
};

type Step = {
    request: any;
    inputs: { now: string; [key: string]: any };
    expect: { result: 'Committed' | 'Rejection' | 'Fault'; body?: any };
};

type Vector = {
    id: string;
    semantics: string;
    recorded: boolean;
    archives: string[];
    agreement: {
        agreementId: string;
        primary: string;
        documents: { documentId: string; template: { hash: string }; data: any }[];
    };
    steps: Step[];
};

/**
 * Serialises a JSON value in the RFC 8785 canonical form: object keys sorted by
 * UTF-16 code unit, no whitespace, and ECMAScript number and string formatting.
 * @param {any} value the JSON value
 * @returns {string} the canonical JSON text
 */
function canonicalize(value: any): string {
    if (Array.isArray(value)) {
        return `[${value.map(canonicalize).join(',')}]`;
    }
    if (value !== null && typeof value === 'object') {
        const keys = Object.keys(value).filter(k => value[k] !== undefined).sort();
        return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalize(value[k])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

function sha256(data: string | Buffer): string {
    return createHash('sha256').update(data).digest('hex');
}

function listFiles(dir: string, prefix = ''): string[] {
    return readdirSync(dir).flatMap(name => {
        const rel = prefix ? `${prefix}/${name}` : name;
        return statSync(path.join(dir, name)).isDirectory() ? listFiles(path.join(dir, name), rel) : [rel];
    });
}

/**
 * The agreement-quarter template hash: sha256 of the canonical list of
 * { path, sha256 } for every file in the archive, sorted by path.
 * @param {string} dir the archive directory
 * @returns {string} the template hash
 */
function templateHash(dir: string): string {
    const entries = listFiles(dir)
        .sort()
        .map(p => ({ path: p, sha256: sha256(readFileSync(path.join(dir, p))) }));
    return sha256(canonicalize(entries));
}

function loadVectors(): Vector[] {
    return readdirSync(VECTORS)
        .filter(f => f.endsWith('.json'))
        .sort()
        .map(f => JSON.parse(readFileSync(path.join(VECTORS, f), 'utf-8')));
}

/**
 * The message of a thrown or rejected value. The JavaScript evaluator rejects
 * with plain objects, `{ message, stack }` when the logic module fails to load
 * and `{ timeout: true, ... }` on a timeout, not with Errors.
 * @param {*} error - the thrown or rejected value
 * @returns {string} its message, or the value as JSON when it has none
 */
function errorMessage(error: unknown): string {
    const message = (error as any)?.message;
    if (typeof message === 'string') {
        return message;
    }
    return error !== null && typeof error === 'object' ? JSON.stringify(error) : String(error);
}

/**
 * Runs a vector against the current engine.
 * @param {Vector} vector the vector
 * @returns {Promise<string[]>} the mismatches, empty when the engine conforms
 */
/**
 * Whether an error that a step threw is the Fault the vector expects.
 * @param {Vector} vector the vector
 * @param {unknown} error the error
 * @param {boolean} sandboxed whether the step ran in the sandbox
 * @returns {boolean} true for a Fault, false for a harness error
 */
function isExpectedFault(vector: Vector, error: unknown, sandboxed: boolean): boolean {
    const cause = FAULT_CAUSES[vector.id];
    if (!sandboxed) {
        return cause?.test(errorMessage(error)) ?? false;
    }
    if (!(error instanceof SandboxFault)) {
        return false;
    }
    return error.kind === 'DENIED' || (error.kind === 'UNCAUGHT' && (cause?.test(error.message) ?? false));
}

async function runVector(vector: Vector, sandboxed = false): Promise<string[]> {
    const doc = vector.agreement.documents.find(d => d.documentId === vector.agreement.primary);
    if (!doc) {
        return [`primary document ${vector.agreement.primary} not found`];
    }
    const template = await Template.fromDirectory(path.join(ARCHIVES, doc.template.hash), { offline: true });
    const processor = new TemplateArchiveProcessor(template, undefined, undefined, sandboxed ? { sandbox: true } : undefined);

    const mismatches: string[] = [];
    let state: any;
    for (const [i, step] of vector.steps.entries()) {
        let result: string;
        let body: any;
        try {
            if (i === 0) {
                const init = await processor.init(doc.data, step.inputs.now, 0, true);
                state = init.state;
                body = { state };
            } else {
                const triggered = await processor.trigger(doc.data, step.request, state, step.inputs.now, 0, true);
                state = triggered.state ?? state;
                body = { response: triggered.result, state: triggered.state };
            }
            result = 'Committed';
        } catch (error) {
            if (!isExpectedFault(vector, error, sandboxed)) {
                mismatches.push(`step ${i}: harness error: ${errorMessage(error)}`);
                break;
            }
            result = 'Fault';
            body = undefined;
        }

        if (result !== step.expect.result) {
            mismatches.push(`step ${i}: expected ${step.expect.result}, got ${result}`);
        } else if (step.expect.body !== undefined) {
            // the current engine has no CommittedBody, so compare only the fields given
            try {
                expect(body).toMatchObject(step.expect.body);
            } catch {
                mismatches.push(`step ${i}: body ${JSON.stringify(body)} does not match ${JSON.stringify(step.expect.body)}`);
            }
        }
    }
    return mismatches;
}

const vectors = loadVectors();

describe('determinism vectors', () => {
    test('every archive is stored under its template hash', () => {
        readdirSync(ARCHIVES).forEach(name => {
            expect(templateHash(path.join(ARCHIVES, name))).toBe(name);
        });
    });

    test('every vector names its archives and has a step 0', () => {
        vectors.forEach(v => {
            expect(v.steps.length).toBeGreaterThan(0);
            expect(v.steps[0].request).toBeNull();
            v.agreement.documents.forEach(d => {
                expect(v.archives).toContain(d.template.hash);
                expect(readdirSync(ARCHIVES)).toContain(d.template.hash);
            });
        });
    });

    test('the sandbox spec and the vectors list the same cases', () => {
        const linked = [...readFileSync(SPEC, 'utf-8').matchAll(/test\/determinism\/vectors\/([a-z0-9-]+)\.json/g)]
            .map(m => m[1]);
        expect([...new Set(linked)].sort()).toEqual(vectors.map(v => v.id).sort());
    });

    test('every known gap, fault cause and runtime-dependent vector is a vector', () => {
        const ids = new Set(vectors.map(v => v.id));
        [...KNOWN_GAPS, ...Object.keys(FAULT_CAUSES), ...Object.keys(MISSING_ON_THIS_RUNTIME)]
            .forEach(id => expect(ids).toContain(id));
    });

    test('reads the message of an Error and of a plain object the evaluator rejects with', () => {
        expect(errorMessage(new Error('boom'))).toBe('boom');
        expect(errorMessage({ message: 'module failed', stack: '...' })).toBe('module failed');
        expect(errorMessage({ timeout: true, elapsed: 5 })).toBe('{"timeout":true,"elapsed":5}');
        expect(errorMessage('plain')).toBe('plain');
    });

    test('a harness error is not taken for a Fault', async () => {
        const vector = vectors.find(v => v.id === 'control-uncaught-error')!;
        const misspelt: Vector = {
            ...vector,
            id: 'misspelt-probe',
            steps: vector.steps.map((step, i) => i === 0 ? step : { ...step, request: { ...step.request, probe: 'no-such-probe' } }),
        };
        expect(await runVector(misspelt)).toEqual([expect.stringMatching(/^step 1: harness error: .*Unknown probe: no-such-probe/)]);
        // the same misspelling under a vector that does expect a logic error is still a harness error
        expect(await runVector({ ...misspelt, id: 'control-uncaught-error' }))
            .toEqual([expect.stringMatching(/^step 1: harness error: .*Unknown probe: no-such-probe/)]);
    });

    test('a harness error is not taken for a Fault under the sandbox', async () => {
        const vector = vectors.find(v => v.id === 'control-uncaught-error')!;
        const misspelt: Vector = {
            ...vector,
            id: 'misspelt-probe',
            steps: vector.steps.map((step, i) => i === 0 ? step : { ...step, request: { ...step.request, probe: 'no-such-probe' } }),
        };
        expect(await runVector(misspelt, true)).toEqual([expect.stringMatching(/^step 1: harness error: .*UNCAUGHT.*Unknown probe: no-such-probe/)]);
        expect(await runVector({ ...misspelt, id: 'control-uncaught-error' }, true))
            .toEqual([expect.stringMatching(/^step 1: harness error: .*UNCAUGHT.*Unknown probe: no-such-probe/)]);
    });

    describe.each(vectors.map(v => [v.id, v] as [string, Vector]))('%s under the sandbox', (id, vector) => {
        test('conforms', async () => {
            expect(await runVector(vector, true)).toEqual([]);
        });
    });

    describe.each(vectors.map(v => [v.id, v] as [string, Vector]))('%s', (id, vector) => {
        if (MISSING_ON_THIS_RUNTIME[id]) {
            test.skip('its probed global is missing on this runtime', () => undefined);
        } else if (KNOWN_GAPS.has(id)) {
            test('does not conform yet (known gap, #228)', async () => {
                const mismatches = await runVector(vector);
                if (mismatches.length === 0) {
                    throw new Error(`${id} now conforms: remove it from KNOWN_GAPS`);
                }
                // the only accepted gap is a denied use that commits instead of faulting,
                // in init or module loading (step 0) or in a trigger
                mismatches.forEach(m => expect(m).toMatch(/^step \d+: expected Fault, got Committed$/));
            });
        } else {
            test('conforms', async () => {
                expect(await runVector(vector)).toEqual([]);
            });
        }
    });
});
