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

/*
 * The denial policy of docs/sandbox.md (#228), as code that runs inside the
 * sandbox realm before the template logic is loaded.
 *
 * Each denied name is replaced by a stand-in. Calling it, constructing it, or
 * reading, writing or listing its properties calls the host's `__deny`, which
 * records the denial and throws. The host ends the step in a Fault whenever a
 * denial was recorded, even if the logic caught the error (fail fast).
 */

/** Globals that template logic may not use, as listed in docs/sandbox.md. */
export const DENIED_GLOBALS: readonly string[] = [
    // clocks
    'Date', 'performance', 'Temporal',
    // randomness
    'crypto',
    // timers
    'setTimeout', 'setInterval', 'setImmediate', 'clearTimeout', 'clearInterval', 'clearImmediate',
    'queueMicrotask',
    // garbage-collector observation
    'WeakRef', 'FinalizationRegistry',
    // shared memory
    'SharedArrayBuffer', 'Atomics',
    // I/O and host access
    'fetch', 'XMLHttpRequest', 'WebSocket', 'process', 'require', 'Buffer',
];

/**
 * The `Math` functions that ECMA-262 lets engines approximate, plus
 * `Math.random`. The exact functions (`abs`, `floor`, `sqrt`, ...) stay.
 */
export const DENIED_MATH: readonly string[] = [
    'random',
    'acos', 'acosh', 'asin', 'asinh', 'atan', 'atanh', 'atan2', 'cbrt', 'cos', 'cosh',
    'exp', 'expm1', 'hypot', 'log', 'log1p', 'log10', 'log2', 'pow', 'sin', 'sinh',
    'tan', 'tanh',
];

/** Modules that template logic may import, but not use. */
export const DENIED_MODULES: readonly string[] = ['dayjs'];

/**
 * Source of `function (deny) { ... }`, which installs the stand-ins on the
 * sandbox's global object and returns the `require` the logic module sees.
 * `require` gives a stand-in for a denied module and throws for any other.
 */
export const POLICY_SOURCE = `(function (deny) {
    function denied(name) {
        const hit = function () { deny(name); };
        return new Proxy(hit, {
            get() { deny(name); }, set() { deny(name); }, has() { deny(name); },
            apply() { deny(name); }, construct() { deny(name); },
            getPrototypeOf() { deny(name); }, setPrototypeOf() { deny(name); },
            ownKeys() { deny(name); }, getOwnPropertyDescriptor() { deny(name); },
            defineProperty() { deny(name); }, deleteProperty() { deny(name); },
        });
    }
    ${JSON.stringify(DENIED_GLOBALS)}.forEach(function (name) {
        Object.defineProperty(globalThis, name, { value: denied(name), writable: false, configurable: false, enumerable: false });
    });
    const math = {};
    Object.getOwnPropertyNames(Math).forEach(function (name) { math[name] = Math[name]; });
    ${JSON.stringify(DENIED_MATH)}.forEach(function (name) {
        math[name] = function () { deny('Math.' + name); };
    });
    Object.freeze(math);
    Object.defineProperty(globalThis, 'Math', { value: math, writable: false, configurable: false, enumerable: false });
    // QuickJS has no console. Its output would go nowhere, so logging does nothing.
    // These are the methods that TypeScriptToJavaScriptCompiler declares.
    const console = {};
    ['assert', 'clear', 'count', 'countReset', 'debug', 'dir', 'error', 'group', 'groupCollapsed', 'groupEnd', 'info',
        'log', 'table', 'time', 'timeEnd', 'timeLog', 'trace', 'warn'].forEach(function (name) { console[name] = function () {}; });
    Object.defineProperty(globalThis, 'console', { value: console, writable: true, configurable: true, enumerable: false });
    const modules = {};
    ${JSON.stringify(DENIED_MODULES)}.forEach(function (name) { modules[name] = denied(name); });
    return function require(name) {
        if (Object.prototype.hasOwnProperty.call(modules, name)) {
            return modules[name];
        }
        throw new Error('Cannot find module ' + name + ': template logic may not import it');
    };
})`;
