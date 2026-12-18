import childProcess, { ChildProcess } from 'child_process';
import dayjs from 'dayjs';
import { JavaScriptEvaluator } from '../src/JavaScriptEvaluator';
import os from 'os';

/* eslint-disable @typescript-eslint/no-explicit-any */

const SECONDS = 1000;
jest.setTimeout(70 * SECONDS)

const now = '2023-03-17T00:00:00.000Z';

// simple
const SIMPLE = {code: 'return a+b', argumentNames: ['a', 'b'], arguments: [1,2]};
const SIMPLE_RESULT = {result: 3};

// // now
const NOW = {code: 'return dayjs(now).year() + a', argumentNames: ['a', 'now'], arguments: [1, now]};
const NOW_RESULT = {result: dayjs(now).year()+1};

// infinite
const INFINITE = {code: 'while(true); return 42;', argumentNames: [], arguments: []};
const INFINITE_RESULT = {timeout: true};

// exception
const EXCEPTION = {code: 'throw "my error"; return 42;', argumentNames: [], arguments: []};
const EXCEPTION_RESULT = {code: 1, result: {message: 'my error'}};

const OPEN_HANDLE = {code: 'setInterval(() => {}, 1000); return 42;', argumentNames: [], arguments: []};
const OPEN_HANDLE_ERROR = {code: 'setInterval(() => {}, 1000); throw "my error";', argumentNames: [], arguments: []};

// crash - faking a successful return
const CRASH = {code: 'process.exit(); return 42;', argumentNames: [], arguments: []};
const CRASH_RESULT = {code: 0, result: undefined};

// crash - unsuccessful return
const CRASH_ERROR = {code: 'process.exit(1); return 42;', argumentNames: [], arguments: []};
const CRASH_ERROR_RESULT = {code: 1, result: undefined};

const availableProcessors = os.availableParallelism();
const javaScriptEvaluator = new JavaScriptEvaluator({
    maxWorkers: availableProcessors, // how many child processes
    waitInterval: 50, // how long to wait before rescheduling work
    maxQueueDepth: 1000 // how many requests to queue
});

describe('javascript evaluator', () => {
    test('should pass stress test with javascript safe', async () => {
        const promises = [];
        for(let n=0; n < 100; n++) {
            const p = javaScriptEvaluator.evalChildProcess(SIMPLE, {timeout: 60000});
            promises.push(p);
        }
        return Promise.all(promises)
            .catch((error:any) => {
                expect(error).toBeFalsy();
            });
    }, 60000);
    test('should eval simple javascript safe', async () => {
        const result = await javaScriptEvaluator.evalChildProcess(SIMPLE);
        delete result.elapsed;
        expect(result).toEqual(SIMPLE_RESULT);
    });
    test('should eval simple javascript danger', async () => {
        const result = await javaScriptEvaluator.evalDangerously(SIMPLE);
        delete result.elapsed;
        expect(result).toEqual(SIMPLE_RESULT);
    });
    test('should eval now javascript safe', async () => {
        const result = await javaScriptEvaluator.evalChildProcess(NOW);
        delete result.elapsed;
        expect(result).toEqual(NOW_RESULT);
    });
    test('should eval now javascript danger', async () => {
        const result = await javaScriptEvaluator.evalDangerously(NOW);
        delete result.elapsed;
        expect(result).toEqual(NOW_RESULT);
    });
    test('should eval infinite javascript safe', async () => {
        try {
            await javaScriptEvaluator.evalChildProcess(INFINITE, {timeout: 1000});
            expect(false).toBeTruthy();
        }
        catch(err:any) {
            delete err.elapsed;
            expect(err).toEqual(INFINITE_RESULT);
        }
    });
    test('should eval exception javascript safe', async () => {
        try {
            await javaScriptEvaluator.evalChildProcess(EXCEPTION);
            expect(false).toBeTruthy();
        }
        catch(err:any) {
            delete err.elapsed;
            expect(err).toEqual(EXCEPTION_RESULT);
        }
    });
    test.each([
        ['throw null;', 'null'],
        ['throw undefined;', 'undefined'],
        ['throw new Error("my error");', 'Error: my error'],
    ])('should preserve the caught child error for %s', async (code, message) => {
        await expect(javaScriptEvaluator.evalChildProcess({
            code,
            argumentNames: [],
            arguments: [],
        })).rejects.toMatchObject({ code: 1, result: { message } });
    });

    test('should exit after successful code leaves an open handle', async () => {
        const result = await javaScriptEvaluator.evalChildProcess(OPEN_HANDLE, {timeout: 1000});
        delete result.elapsed;
        expect(result).toEqual({result: 42});
    });
    test('should exit after failing code leaves an open handle', async () => {
        try {
            await javaScriptEvaluator.evalChildProcess(OPEN_HANDLE_ERROR, {timeout: 1000});
            expect(false).toBeTruthy();
        }
        catch(err:any) {
            delete err.elapsed;
            expect(err).toEqual(EXCEPTION_RESULT);
        }
    });
    test('should eval crash javascript safe', async () => {
        try {
            await javaScriptEvaluator.evalChildProcess(CRASH);
            expect(false).toBeTruthy();
        }
        catch(err:any) {
            delete err.elapsed;
            expect(err).toEqual(CRASH_RESULT);
        }
    });
    test('should eval crash error javascript safe', async () => {
        try {
            await javaScriptEvaluator.evalChildProcess(CRASH_ERROR);
            expect(false).toBeTruthy();
        }
        catch(err:any) {
            delete err.elapsed;
            expect(err).toEqual(CRASH_ERROR_RESULT);
        }
    });
});

describe('javascript evaluator in-process error normalization', () => {
    function throwInProcess(value: unknown) {
        return javaScriptEvaluator.evalDangerously({
            code: 'throw err;',
            argumentNames: ['err'],
            arguments: [value]
        });
    }

    test('preserves the exact TypeError and its property descriptors', async () => {
        const cause = new Error('root cause');
        const originalError = Object.assign(new TypeError('original failure', { cause }), { code: 'ERR_ORIGINAL' });
        const descriptors = Object.getOwnPropertyDescriptors(originalError);

        await expect(throwInProcess(originalError)).rejects.toBe(originalError);
        expect(Object.getOwnPropertyDescriptors(originalError)).toEqual(descriptors);
        expect(Object.getOwnPropertyDescriptor(originalError, 'cause')?.value).toBe(cause);
    });

    test('preserves standard Error instance, message, and stack trace', async () => {
        const promise = javaScriptEvaluator.evalDangerously({
            code: 'throw new Error("standard error");',
            argumentNames: [],
            arguments: []
        });

        await expect(promise).rejects.toBeInstanceOf(Error);
        const err = await promise.catch(e => e);
        expect(err.message).toBe('standard error');
        expect(err.stack).toContain('standard error');
        expect(String(err)).toBe('Error: standard error');
    });

    test('preserves Error subclasses and their specific prototypes', async () => {
        const promise = javaScriptEvaluator.evalDangerously({
            code: 'throw new RangeError("index out of bounds");',
            argumentNames: [],
            arguments: []
        });

        await expect(promise).rejects.toBeInstanceOf(RangeError);
        await expect(promise).rejects.toBeInstanceOf(Error);
        const err = await promise.catch(e => e);
        expect(err.name).toBe('RangeError');
        expect(err.message).toBe('index out of bounds');
        expect(String(err)).toBe('RangeError: index out of bounds');
    });

    test('preserves nested Error cause', async () => {
        const promise = javaScriptEvaluator.evalDangerously({
            code: 'throw new Error("outer error", { cause: new TypeError("inner root cause") });',
            argumentNames: [],
            arguments: []
        });

        await expect(promise).rejects.toBeInstanceOf(Error);
        const err = await promise.catch(e => e);
        expect(err.message).toBe('outer error');
        expect((err as any).cause).toBeInstanceOf(TypeError);
        expect(((err as any).cause as TypeError).message).toBe('inner root cause');
    });

    test.each([
        ['string failure', 'string failure'],
        [404, '404'],
        [false, 'false'],
        [null, 'null'],
        [undefined, 'undefined'],
        [Symbol('failure'), 'Symbol(failure)'],
        [42n, '42'],
        [{}, '[object Object]'],
        [{ message: 404 }, '[object Object]'],
    ])('normalizes a thrown %p using its string representation', async (value, detail) => {
        const result = throwInProcess(value);
        await expect(result).rejects.toBeInstanceOf(Error);
        const err = await result.catch(error => error);
        expect(err.message).toBe(`Non-Error value thrown: ${detail}`);
        expect(Object.getOwnPropertyDescriptor(err, 'cause')?.value).toBe(value);
        expect(Object.hasOwn(err, 'cause')).toBe(true);
    });

    test('normalizes plain object with message property and preserves it as cause', async () => {
        const thrown = { message: 'custom object error', stack: 'original object stack', code: 'ERR_CUSTOM' };
        const promise = throwInProcess(thrown);

        await expect(promise).rejects.toBeInstanceOf(Error);
        const err = await promise.catch(e => e);
        expect(err.message).toBe('Non-Error value thrown: custom object error');
        expect(err.stack).toBe('original object stack');
        expect(err.cause).toBe(thrown);
        expect(Object.getOwnPropertyDescriptor(err, 'cause')).toEqual({
            value: thrown, enumerable: false, writable: true, configurable: true
        });
    });

    test.each<[string, object]>([
        ['message getter', { get message() { throw new Error('message getter failed'); } }],
        ['string conversion', { toString() { throw new Error('string conversion failed'); } }],
    ])('describes a thrown object when its %s fails', async (_operation, thrown) => {
        const promise = throwInProcess(thrown);

        await expect(promise).rejects.toBeInstanceOf(Error);
        const err = await promise.catch(e => e);
        expect(err.message).toBe('Non-Error value thrown: a value of type object that could not be converted to a string');
        expect(err.cause).toBe(thrown);
    });

    test('keeps the wrapper stack if reading the original stack fails', async () => {
        const thrown = {
            message: 'stack unavailable',
            get stack() { throw new Error('stack getter failed'); }
        };

        await expect(throwInProcess(thrown)).rejects.toMatchObject({
            message: 'Non-Error value thrown: stack unavailable',
            stack: expect.stringContaining('Error: Non-Error value thrown: stack unavailable')
        });
    });

    test('normalizes compilation SyntaxError from new Function', async () => {
        const promise = javaScriptEvaluator.evalDangerously({
            code: 'const a = {;',
            argumentNames: [],
            arguments: []
        });

        await expect(promise).rejects.toBeInstanceOf(SyntaxError);
        const err = await promise.catch(e => e);
        expect(err.message).toBeTruthy();
    });

    test('normalizes explicit missing function name rejection in templateLogic path', async () => {
        const promise = javaScriptEvaluator.evalDangerously({
            templateLogic: true,
            code: 'export default class MyLogic {}',
            argumentNames: [],
            arguments: []
        });

        await expect(promise).rejects.toBeInstanceOf(Error);
        const err = await promise.catch(e => e);
        expect(err.message).toBe('No function name specified for template logic');
    });

    test('normalizes module dynamic import failure in templateLogic path', async () => {
        const promise = javaScriptEvaluator.evalDangerously({
            templateLogic: true,
            functionName: 'trigger',
            code: 'export default class ??? syntax error',
            argumentNames: [],
            arguments: []
        });

        await expect(promise).rejects.toBeInstanceOf(Error);
        const err = await promise.catch(e => e);
        expect(err.message).toBeTruthy();
    });

    test('normalizes constructor failure in templateLogic path', async () => {
        const promise = javaScriptEvaluator.evalDangerously({
            templateLogic: true,
            functionName: 'trigger',
            code: 'export default class FailingLogic { constructor() { throw new TypeError("constructor exploded"); } }',
            argumentNames: [],
            arguments: []
        });

        await expect(promise).rejects.toBeInstanceOf(TypeError);
        const err = await promise.catch(e => e);
        expect(err.message).toBe('constructor exploded');
    });
});

describe('javascript evaluator request deadlines', () => {
    let evaluator: JavaScriptEvaluator;
    let workers: ChildProcess[];
    let fork: jest.SpyInstance;

    beforeEach(() => {
        jest.useFakeTimers({ now: 0 });
        evaluator = new JavaScriptEvaluator({ maxWorkers: 1, waitInterval: 10, maxQueueDepth: 3 });
        workers = [];
        fork = jest.spyOn(childProcess, 'fork').mockImplementation(() => {
            const worker = Object.assign(new ChildProcess(), { pid: workers.length + 1, send: jest.fn() });
            workers.push(worker);
            return worker;
        });
    });

    afterEach(() => {
        jest.restoreAllMocks();
        jest.useRealTimers();
    });

    function complete(index: number) {
        workers[index].emit('message', SIMPLE_RESULT);
        workers[index].emit('close', 0);
    }

    test('deducts time in the queue from the worker timeout', async () => {
        const first = evaluator.evalChildProcess(SIMPLE, { timeout: 1000 });
        const second = evaluator.evalChildProcess(SIMPLE, { timeout: 1000 });
        await jest.advanceTimersByTimeAsync(690);
        complete(0);
        await jest.advanceTimersByTimeAsync(10);
        complete(1);
        await Promise.all([first, second]);

        expect(fork).toHaveBeenNthCalledWith(2, expect.any(String), { timeout: 300, env: {} });
    });

    test.each([[1000, 250], [250, 1000]])(
        'uses the selected request deadline (selected timeout %i, polling timeout %i)',
        async (selectedTimeout, pollingTimeout) => {
            const first = evaluator.evalChildProcess(SIMPLE, { timeout: 2000 });
            const selected = evaluator.evalChildProcess(NOW, { timeout: selectedTimeout });
            await jest.advanceTimersByTimeAsync(11);
            const later = evaluator.evalChildProcess(SIMPLE, { timeout: pollingTimeout });
            // After the selected request polls at 20 ms, the later request polls next at 21 ms.
            await jest.advanceTimersByTimeAsync(9);
            complete(0);
            await jest.advanceTimersByTimeAsync(1);
            complete(1);
            await jest.advanceTimersByTimeAsync(9);
            complete(2);
            await Promise.all([first, selected, later]);

            expect(workers[1].send).toHaveBeenCalledWith(NOW);
            expect(fork).toHaveBeenNthCalledWith(2, expect.any(String), {
                timeout: selectedTimeout - 21, env: {}
            });
        }
    );

    test('does not fork when the deadline expires between queue selection and launch', async () => {
        const first = evaluator.evalChildProcess(SIMPLE, { timeout: 100 });
        const result = evaluator.evalChildProcess(SIMPLE, { timeout: 10 }).catch(error => error);
        complete(0);
        jest.spyOn(Date.prototype, 'getTime').mockReturnValueOnce(9); // queue selection
        await jest.advanceTimersByTimeAsync(10); // dispatch
        workers[1]?.emit('close', null);
        await first;
        const outcome = await result;

        expect(fork).toHaveBeenCalledTimes(1);
        expect(outcome).toEqual({ timeout: true, starvation: true, elapsed: 10 });
        expect(evaluator.workers).toHaveLength(0);
    });

    test('does not send work if the deadline expires during fork', async () => {
        fork.mockImplementationOnce(() => {
            const worker = Object.assign(new ChildProcess(), { pid: 1, send: jest.fn(), kill: jest.fn() });
            workers.push(worker);
            jest.setSystemTime(2);
            return worker;
        });
        const expired = evaluator.evalChildProcess(SIMPLE, { timeout: 1 }).catch(error => error);
        const waiting = evaluator.evalChildProcess(NOW, { timeout: 100 });

        expect(fork).toHaveBeenNthCalledWith(1, expect.any(String), { timeout: 1, env: {} });
        expect(fork).toHaveBeenCalledTimes(1);
        expect(workers[0].send).not.toHaveBeenCalled();
        expect(workers[0].kill).toHaveBeenCalledTimes(1);

        workers[0].emit('close', 0);
        expect(await expired).toEqual({ timeout: true, elapsed: 2 });
        await jest.advanceTimersByTimeAsync(10);
        expect(workers[1].send).toHaveBeenCalledWith(NOW);
        complete(1);
        await expect(waiting).resolves.toMatchObject(SIMPLE_RESULT);
        expect(evaluator.workers).toHaveLength(0);
    });

    test('rejects a successful worker close at the request deadline', async () => {
        const result = evaluator.evalChildProcess(SIMPLE, { timeout: 100 });
        workers[0].emit('message', SIMPLE_RESULT);
        await jest.advanceTimersByTimeAsync(100);
        workers[0].emit('close', 0);

        await expect(result).rejects.toEqual({ timeout: true, elapsed: 100 });
        expect(evaluator.workers).toHaveLength(0);
    });
});
