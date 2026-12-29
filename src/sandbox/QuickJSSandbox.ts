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

import type { QuickJSWASMModule, QuickJSContext, QuickJSHandle } from 'quickjs-emscripten';
import { POLICY_SOURCE } from './policy';

/**
 * Why a sandboxed step ended in a Fault. Internal to this engine for now: the
 * stable Fault kinds and their provenance envelope are tracked in #228, and
 * these names follow that proposal so they can map onto it.
 * - `DENIED`: the logic used a global that docs/sandbox.md denies, even if it
 *   caught the error.
 * - `LIMIT`: the step ran past its deadline, memory or stack limit. A `LIMIT`
 *   Fault is transient: the host may retry it.
 * - `UNCAUGHT`: the logic threw, or its module failed to load.
 */
export type SandboxFaultKind = 'DENIED' | 'LIMIT' | 'UNCAUGHT';

/** The error a sandboxed init or trigger throws when the step ends in a Fault. */
export class SandboxFault extends Error {
    readonly kind: SandboxFaultKind;
    /** The denied globals the step used, in order, e.g. `['Date', 'Math.random']`. */
    readonly denials: string[];

    /**
     * @param {SandboxFaultKind} kind - why the step faulted
     * @param {string} message - what happened, for people
     * @param {string[]} [denials] - the denied globals the step used
     */
    constructor(kind: SandboxFaultKind, message: string, denials: string[] = []) {
        super(`Template logic fault (${kind}): ${message}`);
        this.name = 'SandboxFault';
        this.kind = kind;
        this.denials = denials;
    }
}

/** Resource limits for one step. */
export type SandboxLimits = {
    /**
     * How far the sandbox's memory may grow beyond the 16 MiB it starts with.
     * It bounds everything a step holds, not only one allocation.
     */
    memoryBytes: number;
    /**
     * Stack limit of the QuickJS runtime. It must stay below the native stack
     * the host leaves for WASM, or deep recursion overflows the host first.
     */
    stackBytes: number;
    /** Wall-clock deadline for loading the module and running the handler. */
    deadlineMs: number;
};

export const DEFAULT_SANDBOX_LIMITS: SandboxLimits = {
    memoryBytes: 32 * 1024 * 1024,
    stackBytes: 256 * 1024,
    deadlineMs: 1000,
};

const WASM_PAGE_BYTES = 64 * 1024;

/** The memory a QuickJS module starts with, which its build fixes at 16 MiB. */
const INITIAL_PAGES = 256;

/** Options for running template logic in the sandbox. */
export type SandboxOptions = {
    /**
     * Loads the `quickjs-emscripten` package, e.g. `() => import('quickjs-emscripten')`.
     * Bundlers can only resolve an `import()` with a literal specifier, so a
     * browser build passes this. Node resolves the package by name without it.
     */
    loadQuickJS?: () => Promise<any>;
    /** Overrides for {@link DEFAULT_SANDBOX_LIMITS}. */
    limits?: Partial<SandboxLimits>;
};

/**
 * Imports a module by name at runtime. Kept in a function so bundlers leave
 * the optional dependency out of the bundle.
 * @param {string} specifier - the module specifier
 * @returns {Promise<any>} the module
 */
function loadOptionalModule(specifier: string): Promise<any> {
    return import(specifier);
}

/**
 * Turns the compiled ES module into a CommonJS function body, so it can run as
 * a script with a `require` that the policy controls. The emitted code reads
 * a default import as `dayjs_1.default` at each use, so importing a denied
 * module is allowed and only using it is denied.
 * @param {string} code - the compiled template logic, an ES module
 * @returns {Promise<string>} the CommonJS body
 */
async function toCommonJS(code: string): Promise<string> {
    const tsImport: any = await import('typescript');
    const ts = tsImport.default ?? tsImport;
    return ts.transpileModule(code, {
        compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2020,
            esModuleInterop: false,
        },
    }).outputText;
}

/**
 * Runs template logic handlers in QuickJS compiled to WASM, under the policy
 * of docs/sandbox.md (#228). Each step gets a fresh runtime, so nothing
 * carries over between steps except what the host passes in, and the host's
 * own globals are never touched.
 */
export class QuickJSSandbox {
    private readonly options: SandboxOptions;
    private readonly limits: SandboxLimits;
    private module?: Promise<QuickJSWASMModule>;
    private memory?: WebAssembly.Memory;

    /**
     * @param {SandboxOptions} [options] - how to load QuickJS, and the limits
     */
    constructor(options: SandboxOptions = {}) {
        this.options = options;
        this.limits = { ...DEFAULT_SANDBOX_LIMITS, ...options.limits };
    }

    /**
     * Loads a fresh QuickJS WASM module, with its memory capped. The runtime's
     * own limit is not enough: it bounds each allocation but not their sum, so
     * many small ones could reach WASM's 2 GiB
     * (https://github.com/justjake/quickjs-emscripten/issues/271).
     * @returns {Promise<QuickJSWASMModule>} the module
     */
    private async newModule(): Promise<QuickJSWASMModule> {
        let pkg: any;
        try {
            pkg = this.options.loadQuickJS
                ? await this.options.loadQuickJS()
                : await loadOptionalModule('quickjs-emscripten');
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            throw new Error(`The template logic sandbox needs the quickjs-emscripten package. Install it, or pass sandbox.loadQuickJS. (${reason})`);
        }
        const { newQuickJSWASMModule, newVariant, RELEASE_SYNC } = pkg.newQuickJSWASMModule ? pkg : pkg.default;
        const memory = new WebAssembly.Memory({ initial: INITIAL_PAGES, maximum: this.maxPages() });
        const module = await newQuickJSWASMModule(newVariant(RELEASE_SYNC, { wasmMemory: memory }));
        this.memory = memory;
        return module;
    }

    /**
     * The cap on the module's memory.
     * @returns {number} the cap, in WASM pages
     */
    private maxPages(): number {
        return INITIAL_PAGES + Math.ceil(this.limits.memoryBytes / WASM_PAGE_BYTES);
    }

    /**
     * Whether an error means the step ran out of memory. QuickJS throws `null`
     * when there is not even room for the error object. Logic can throw `null`
     * too, so that counts only when the memory has grown (almost) to its cap.
     * @param {string} message - the error, from {@link consumeError}
     * @returns {boolean} true if it ran out of memory
     */
    private isOutOfMemory(message: string): boolean {
        const full = (this.memory?.buffer.byteLength ?? 0) >= 0.9 * this.maxPages() * WASM_PAGE_BYTES;
        return /^InternalError: out of memory/.test(message) || (message === 'null' && full);
    }

    /**
     * The QuickJS module, loaded on first use and shared by later steps.
     * @returns {Promise<QuickJSWASMModule>} the module
     */
    private getModule(): Promise<QuickJSWASMModule> {
        if (!this.module) {
            this.module = this.newModule();
            this.module.catch(() => { this.module = undefined; });
        }
        return this.module;
    }

    /**
     * Loads the logic module in a fresh runtime and calls one handler on a new
     * instance of its default export.
     * @param {string} code - the compiled template logic, an ES module
     * @param {string} functionName - the handler, `init` or `trigger`
     * @param {unknown[]} args - the handler's arguments; they must be JSON values or undefined
     * @returns {Promise<unknown>} what the handler returned (or resolved to), as JSON
     * @throws {SandboxFault} if the step ends in a Fault
     */
    async run(code: string, functionName: string, args: unknown[]): Promise<unknown> {
        const body = await toCommonJS(code);
        const QuickJS = await this.getModule();
        const denials: string[] = [];
        const runtime = QuickJS.newRuntime();
        runtime.setMemoryLimit(this.limits.memoryBytes);
        runtime.setMaxStackSize(this.limits.stackBytes);
        const deadline = Date.now() + this.limits.deadlineMs;
        // Logic can swallow the interrupt: a promise turns it into a rejection,
        // and an iterator helper into an error that logic can catch. So the host
        // remembers it, and the step ends in a Fault whatever it returns.
        // Swallowing takes a new promise or another call, so refusing every
        // further allocation and call keeps logic from doing it forever.
        let expired = false;
        runtime.setInterruptHandler(() => {
            if (!expired && Date.now() > deadline) {
                expired = true;
                runtime.setMemoryLimit(1);
                runtime.setMaxStackSize(1);
            }
            return expired;
        });
        const context = runtime.newContext();
        let poisoned = false;
        try {
            const deny = context.newFunction('__deny', (nameHandle: QuickJSHandle) => {
                const name = context.getString(nameHandle);
                denials.push(name);
                return { error: context.newError(`${name} is denied in template logic (docs/sandbox.md)`) };
            });
            context.setProp(context.global, '__deny', deny);
            deny.dispose();

            // undefined does not survive JSON, so it is written out
            const encodedArgs = args.map(a => a === undefined ? 'undefined' : `__parse(${JSON.stringify(JSON.stringify(a))})`);
            // the logic may replace JSON's functions, so they are kept first
            const program = `
const { parse: __parse, stringify: __stringify } = JSON;
const __require = (${POLICY_SOURCE})(__deny);
delete globalThis.__deny;
const __module = { exports: {} };
(function (exports, require, module) {
${body}
})(__module.exports, __require, __module);
(async () => {
    const Logic = __module.exports.default;
    if (typeof Logic !== 'function') {
        throw new Error('The template logic has no default export');
    }
    const instance = new Logic();
    const result = await instance[${JSON.stringify(functionName)}](${encodedArgs.join(', ')});
    return __stringify(result);
})()`;
            const evaluated = context.evalCode(program, 'logic.js');
            if (evaluated.error) {
                const message = this.consumeError(context, evaluated.error);
                poisoned = this.isOutOfMemory(message);
                throw this.fault(message, denials);
            }
            const promise = evaluated.value;
            // one job at a time, so that queued jobs can't outlast the deadline
            while (!expired && runtime.hasPendingJob()) {
                const jobs = runtime.executePendingJobs(1);
                if (jobs.error) {
                    const message = this.consumeError(context, jobs.error);
                    promise.dispose();
                    poisoned = this.isOutOfMemory(message);
                    throw this.fault(message, denials);
                }
                expired ||= Date.now() > deadline;
            }
            if (expired) {
                throw this.deadlineFault();
            }
            const state = context.getPromiseState(promise);
            promise.dispose();
            if (state.type === 'rejected') {
                const message = this.consumeError(context, state.error);
                poisoned = this.isOutOfMemory(message);
                throw this.fault(message, denials);
            }
            if (state.type === 'pending') {
                throw this.fault('the handler did not settle: it awaited something that never resolves (handlers are synchronous)', denials);
            }
            // stringify gives undefined for undefined, and for a function
            const json = context.typeof(state.value) === 'string' ? context.getString(state.value) : undefined;
            state.value.dispose();
            if (expired) {
                throw this.deadlineFault();
            }
            if (denials.length > 0) {
                // the logic caught a denial and carried on: still a Fault (fail fast)
                throw this.fault('the logic caught the denial and carried on', denials);
            }
            return json === undefined ? undefined : JSON.parse(json);
        } catch (error) {
            if (expired) {
                // out of time, whatever error that led to
                throw denials.length > 0 ? this.fault('', denials) : this.deadlineFault();
            }
            if (error instanceof SandboxFault) {
                throw error;
            }
            // QuickJS itself crashed, as it can when an allocation fails. WASM
            // contains the crash, but the module can't be used again.
            poisoned = true;
            if ((error as Error)?.name === 'RuntimeError') {
                throw this.fault('InternalError: out of memory', denials);
            }
            throw error;
        } finally {
            // a runtime that was refused memory can't be freed safely
            poisoned ||= expired;
            if (!poisoned) {
                try {
                    context.dispose();
                    runtime.dispose();
                } catch {
                    poisoned = true;
                }
            }
            if (poisoned) {
                // After an out-of-memory error or a missed deadline, freeing the runtime aborts the
                // WASM module (an assertion in JS_FreeRuntime), so the runtime is
                // abandoned and the module replaced for the next step.
                this.module = undefined;
            }
        }
    }

    /**
     * Reads an error handle as `Name: message`, and frees it.
     * @param {QuickJSContext} context - the context that owns the handle
     * @param {QuickJSHandle} handle - the error
     * @returns {string} the error as text
     */
    private consumeError(context: QuickJSContext, handle: QuickJSHandle): string {
        const error = context.dump(handle);
        handle.dispose();
        if (error && typeof error === 'object') {
            return `${error.name ?? 'Error'}: ${error.message}`;
        }
        return String(error);
    }

    /**
     * The Fault of a step that ran past its deadline.
     * @returns {SandboxFault} the Fault
     */
    private deadlineFault(): SandboxFault {
        return new SandboxFault('LIMIT', `the step ran past its ${this.limits.deadlineMs} ms deadline`);
    }

    /**
     * Classifies a failed step.
     * @param {string} message - the error the step ended with
     * @param {string[]} denials - the denied globals the step used
     * @returns {SandboxFault} the Fault
     */
    private fault(message: string, denials: string[]): SandboxFault {
        if (denials.length > 0) {
            return new SandboxFault('DENIED', `${denials[0]} is denied in template logic (docs/sandbox.md)`, denials);
        }
        if (this.isOutOfMemory(message)) {
            return new SandboxFault('LIMIT', `the step ran past its ${this.limits.memoryBytes} byte memory limit`);
        }
        if (/^(InternalError|SyntaxError): stack overflow/.test(message)) {
            return new SandboxFault('LIMIT', `the step ran past its ${this.limits.stackBytes} byte stack limit`);
        }
        return new SandboxFault('UNCAUGHT', message);
    }
}
