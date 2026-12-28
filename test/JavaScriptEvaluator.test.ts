import childProcess, { ChildProcess } from 'child_process';
import dayjs from 'dayjs';
import { EvalOptions, JavaScriptEvaluator } from '../src/JavaScriptEvaluator';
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

// infinite, and ignores SIGTERM
const IGNORES_SIGTERM = {code: "process.on('SIGTERM', () => {}); while (true) {}", argumentNames: [], arguments: []};

// exception
const EXCEPTION = {code: 'throw "my error"; return 42;', argumentNames: [], arguments: []};
const EXCEPTION_RESULT = {code: 1, signal: null, result: {message: 'my error'}};

const OPEN_HANDLE = {code: 'setInterval(() => {}, 1000); return 42;', argumentNames: [], arguments: []};
const OPEN_HANDLE_ERROR = {code: 'setInterval(() => {}, 1000); throw "my error";', argumentNames: [], arguments: []};

// crash - faking a successful return
const CRASH = {code: 'process.exit(); return 42;', argumentNames: [], arguments: []};
const CRASH_RESULT = {code: 0, signal: null, result: undefined};

// crash - unsuccessful return
const CRASH_ERROR = {code: 'process.exit(1); return 42;', argumentNames: [], arguments: []};
const CRASH_ERROR_RESULT = {code: 1, signal: null, result: undefined};

// killed by a signal the parent did not send
const SELF_KILL = {code: "process.kill(process.pid, 'SIGKILL'); while (true) {}", argumentNames: [], arguments: []};

// Windows reports a self-kill as an exit code, not a signal
const testIfPosix = process.platform === 'win32' ? test.skip : test;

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
    test('should kill code that ignores SIGTERM and free the worker slot', async () => {
        const evaluator = new JavaScriptEvaluator({ maxWorkers: 1, waitInterval: 50, maxQueueDepth: 10 });

        await expect(evaluator.evalChildProcess(IGNORES_SIGTERM, { timeout: 1000 }))
            .rejects.toMatchObject(INFINITE_RESULT);
        expect(evaluator.workers).toHaveLength(0);

        await expect(evaluator.evalChildProcess(SIMPLE, { timeout: 5000 }))
            .resolves.toMatchObject(SIMPLE_RESULT);
    }, 10000);
    testIfPosix('should not report an external signal as a timeout', async () => {
        const error = await javaScriptEvaluator
            .evalChildProcess(SELF_KILL, { timeout: 30000 })
            .then(() => { throw new Error('expected a rejection'); }, (err: any) => err);

        expect(error).toMatchObject({ code: null, signal: 'SIGKILL' });
        expect(error.timeout).toBeUndefined();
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

    test.each([
        ['a NaN timeout', { timeout: NaN }],
        ['an empty options object', {} as EvalOptions],
        ['a zero timeout', { timeout: 0 }],
        ['a negative timeout', { timeout: -500 }],
    ])('rejects instead of hanging for %s', async (_label, options) => {
        const onReject = jest.fn();
        evaluator.evalChildProcess(SIMPLE, options).catch(onReject);
        await jest.advanceTimersByTimeAsync(0); // let the rejection handler run

        expect(onReject).toHaveBeenCalledWith(expect.any(TypeError));
        expect(fork).not.toHaveBeenCalled();
        expect(evaluator.queue).toHaveLength(0);
    });

    test('deducts time in the queue from the worker timeout', async () => {
        const first = evaluator.evalChildProcess(SIMPLE, { timeout: 1000 });
        const second = evaluator.evalChildProcess(SIMPLE, { timeout: 1000 });
        await jest.advanceTimersByTimeAsync(690);
        complete(0);
        await jest.advanceTimersByTimeAsync(10);
        complete(1);
        await Promise.all([first, second]);

        expect(fork).toHaveBeenNthCalledWith(2, expect.any(String), { timeout: 300, killSignal: 'SIGKILL', env: {} });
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
                timeout: selectedTimeout - 21, killSignal: 'SIGKILL', env: {}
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

        expect(fork).toHaveBeenNthCalledWith(1, expect.any(String), { timeout: 1, killSignal: 'SIGKILL', env: {} });
        expect(fork).toHaveBeenCalledTimes(1);
        expect(workers[0].send).not.toHaveBeenCalled();
        expect(workers[0].kill).toHaveBeenCalledTimes(1);
        expect(workers[0].kill).toHaveBeenCalledWith('SIGKILL');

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

    test.each(['SIGKILL', 'SIGABRT', 'SIGSEGV'])(
        'reports %s as a failure when the parent did not kill the worker',
        async (signal) => {
            const result = evaluator.evalChildProcess(SIMPLE, { timeout: 100 });
            workers[0].emit('close', null, signal);

            await expect(result).rejects.toStrictEqual({ code: null, signal, result: undefined, elapsed: 0 });
            expect(evaluator.workers).toHaveLength(0);
        }
    );

    test('reports a timeout when the parent killed the worker', async () => {
        const result = evaluator.evalChildProcess(SIMPLE, { timeout: 100 });
        await jest.advanceTimersByTimeAsync(100);
        Object.assign(workers[0], { killed: true }); // what fork's timeout sets
        workers[0].emit('close', null, 'SIGKILL');

        await expect(result).rejects.toEqual({ timeout: true, elapsed: 100 });
        expect(evaluator.workers).toHaveLength(0);
    });
});