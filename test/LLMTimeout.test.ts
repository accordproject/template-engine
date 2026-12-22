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

import { createReasoner, LLMProviderConfig } from '../src/llm';

const MESSAGES = [
    { role: 'user' as const, content: 'hello' },
];

const TIMEOUT = 125;

type Provider = LLMProviderConfig['provider'];

const PROVIDERS: Provider[] = [
    'groq',
    'openai',
    'anthropic',
    'google',
    'mistral',
    'openrouter',
    'ollama',
    'openai-compatible',
];

const RESPONSE = {
    choices: [{ message: { content: 'ok' } }],
    content: [{ type: 'text', text: 'ok' }],
    text: 'ok',
};

interface PendingRequest {
    signal?: AbortSignal;
    resolve: () => void;
    reject: (error: Error) => void;
}

function extractSignal(
    provider: Provider,
    args: unknown[]
): AbortSignal | undefined {
    const first = args[0] as {
        config?: { abortSignal?: AbortSignal };
    } | undefined;

    const second = args[1] as {
        signal?: AbortSignal;
        fetchOptions?: { signal?: AbortSignal };
    } | undefined;

    switch (provider) {
        case 'google':
            return first?.config?.abortSignal;

        case 'mistral':
        case 'openrouter':
            return second?.fetchOptions?.signal;

        default:
            return second?.signal;
    }
}

function createHarness(
    provider: Provider,
    timeoutMs?: number,
    clientOptions?: Record<string, unknown>
) {
    const constructed = jest.fn();
    const pending: PendingRequest[] = [];

    const request = jest.fn(
        (...args: unknown[]): Promise<typeof RESPONSE> => {
            const signal = extractSignal(provider, args);

            return new Promise((resolve, reject) => {
                pending.push({
                    signal,
                    resolve: () => resolve(RESPONSE),
                    reject,
                });
            });
        }
    );

    class FakeSDK {
        chat = {
            completions: { create: request },
            send: request,
            complete: request,
        };

        messages = { create: request };
        models = { generateContent: request };

        constructor(options: unknown) {
            constructed(options);
        }
    }

    const module = {
        default: FakeSDK,
        Groq: FakeSDK,
        OpenRouter: FakeSDK,
        GoogleGenAI: FakeSDK,
        Mistral: FakeSDK,
    };

    const config = {
        provider,
        apiKey: 'investigation-only',
        model: 'mock-model',
        customEndpoint: 'https://example.invalid/v1',
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        ...(clientOptions === undefined ? {} : { clientOptions }),
    } as LLMProviderConfig;

    const reasoner = createReasoner(config, {
        [provider]: async () => module,
    });

    return {
        reasoner,
        constructed,
        request,
        pending,
    };
}

function observe<T>(promise: Promise<T>) {
    return promise.then(
        value => ({
            status: 'fulfilled' as const,
            value,
        }),
        error => ({
            status: 'rejected' as const,
            error,
        })
    );
}

describe('LLM completion deadlines', () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(() => {
        jest.clearAllTimers();
        jest.useRealTimers();
    });

    test.each(PROVIDERS)(
        '%s enforces an explicit deadline and aborts',
        async provider => {
            const h = createHarness(provider, TIMEOUT);

            const completion = observe(
                h.reasoner.complete(MESSAGES)
            );

            let settled = false;

            void completion.then(() => {
                settled = true;
            });

            try {
                await jest.advanceTimersByTimeAsync(0);

                expect(h.pending).toHaveLength(1);

                await jest.advanceTimersByTimeAsync(
                    TIMEOUT - 1
                );

                expect(settled).toBe(false);

                await jest.advanceTimersByTimeAsync(1);

                expect(settled).toBe(true);

                const result = await completion;

                expect(result.status).toBe('rejected');

                expect(
                    h.pending[0].signal
                ).toBeDefined();

                expect(
                    h.pending[0].signal?.aborted
                ).toBe(true);

                expect(jest.getTimerCount()).toBe(0);
            } finally {
                // Settle the synthetic SDK request even
                // when the upstream regression fails.
                h.pending.forEach(item => item.resolve());

                await completion;
            }
        }
    );

    test.each(PROVIDERS)(
        '%s completes successfully before deadline',
        async provider => {
            const h = createHarness(provider, TIMEOUT);

            const completion = observe(
                h.reasoner.complete(MESSAGES)
            );

            await jest.advanceTimersByTimeAsync(0);

            expect(h.pending).toHaveLength(1);

            await jest.advanceTimersByTimeAsync(25);

            h.pending[0].resolve();

            const result = await completion;

            expect(result).toEqual({
                status: 'fulfilled',
                value: { content: 'ok' },
            });

            expect(
                h.pending[0].signal?.aborted ?? false
            ).toBe(false);

            expect(jest.getTimerCount()).toBe(0);
        }
    );

    test.each(PROVIDERS)(
        '%s clears deadline on provider rejection',
        async provider => {
            const h = createHarness(provider, TIMEOUT);

            const completion = observe(
                h.reasoner.complete(MESSAGES)
            );

            await jest.advanceTimersByTimeAsync(0);

            expect(h.pending).toHaveLength(1);

            h.pending[0].reject(
                new Error('Synthetic provider failure')
            );

            const result = await completion;

            expect(result.status).toBe('rejected');
            expect(jest.getTimerCount()).toBe(0);
        }
    );

    test.each(
        PROVIDERS.filter(provider => provider !== 'groq')
    )(
        '%s preserves behavior without timeoutMs',
        async provider => {
            const h = createHarness(provider);

            const completion = observe(
                h.reasoner.complete(MESSAGES)
            );

            let settled = false;

            void completion.then(() => {
                settled = true;
            });

            try {
                await jest.advanceTimersByTimeAsync(0);

                expect(h.pending).toHaveLength(1);

                await jest.advanceTimersByTimeAsync(60001);

                expect(settled).toBe(false);
                expect(h.pending[0].signal).toBeUndefined();
            } finally {
                h.pending.forEach(item => item.resolve());

                await completion;
            }
        }
    );

    test(
        'Groq default deadline aborts at 60000ms',
        async () => {
            const h = createHarness('groq');

            const completion = observe(
                h.reasoner.complete(MESSAGES)
            );

            let settled = false;

            void completion.then(() => {
                settled = true;
            });

            try {
                await jest.advanceTimersByTimeAsync(0);

                expect(h.pending).toHaveLength(1);

                await jest.advanceTimersByTimeAsync(59999);

                expect(settled).toBe(false);

                await jest.advanceTimersByTimeAsync(1);

                expect(settled).toBe(true);

                expect(
                    (await completion).status
                ).toBe('rejected');

                expect(
                    h.pending[0].signal?.aborted
                ).toBe(true);

                expect(jest.getTimerCount()).toBe(0);
            } finally {
                h.pending.forEach(item => item.resolve());

                await completion;
            }
        }
    );

    test.each(PROVIDERS)(
        '%s isolates concurrent completion deadlines',
        async provider => {
            const h = createHarness(provider, TIMEOUT);

            const first = observe(
                h.reasoner.complete(MESSAGES)
            );

            let second:
                | ReturnType<typeof observe>
                | undefined;

            try {
                await jest.advanceTimersByTimeAsync(0);

                expect(h.pending).toHaveLength(1);

                await jest.advanceTimersByTimeAsync(50);

                second = observe(
                    h.reasoner.complete(MESSAGES)
                );

                await jest.advanceTimersByTimeAsync(0);

                expect(h.pending).toHaveLength(2);

                await jest.advanceTimersByTimeAsync(75);

                const firstSignal = h.pending[0].signal;
                const secondSignal = h.pending[1].signal;

                expect(firstSignal).toBeDefined();
                expect(secondSignal).toBeDefined();

                expect(firstSignal).not.toBe(secondSignal);

                expect(firstSignal?.aborted).toBe(true);
                expect(secondSignal?.aborted).toBe(false);

                h.pending[1].resolve();

                expect(
                    (await second).status
                ).toBe('fulfilled');

                expect(
                    (await first).status
                ).toBe('rejected');

                expect(jest.getTimerCount()).toBe(0);
            } finally {
                h.pending.forEach(item => item.resolve());

                await first;

                if (second) {
                    await second;
                }
            }
        }
    );

    test.each(PROVIDERS)(
        '%s preserves custom client options',
        async provider => {
            const customFetch = jest.fn();

            const h = createHarness(
                provider,
                TIMEOUT,
                { fetch: customFetch }
            );

            const completion = observe(
                h.reasoner.complete(MESSAGES)
            );

            try {
                await jest.advanceTimersByTimeAsync(0);

                expect(h.constructed).toHaveBeenCalledTimes(1);

                expect(
                    h.constructed.mock.calls[0][0]
                ).toEqual(expect.objectContaining({
                    fetch: customFetch,
                }));
            } finally {
                h.pending.forEach(item => item.resolve());

                await completion;
            }
        }
    );
});


describe('LLM deadline edge cases', () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(() => {
        jest.clearAllTimers();
        jest.useRealTimers();
    });

    test.each([
        0,
        -1,
        0.5,
        NaN,
        Infinity,
        -Infinity,
        2147483648,
        Number.MAX_SAFE_INTEGER + 1,
    ])(
        'rejects invalid timeoutMs %s without inference',
        async timeoutMs => {
            const h = createHarness('openai', timeoutMs);

            const completion = observe(
                h.reasoner.complete(MESSAGES)
            );

            try {
                await jest.advanceTimersByTimeAsync(0);

                expect(h.request).not.toHaveBeenCalled();

                const result = await completion;

                expect(result.status).toBe('rejected');

                if (result.status === 'rejected') {
                    expect(String(result.error)).toContain(
                        'timeoutMs'
                    );
                }

                expect(jest.getTimerCount()).toBe(0);
            } finally {
                h.pending.forEach(item => item.resolve());
            }
        }
    );

    test.each<Provider>(['openrouter', 'mistral'])(
        '%s preserves a shorter configured native timeout',
        async provider => {
            const h = createHarness(
                provider,
                125,
                { timeoutMs: 50 }
            );

            const completion = observe(
                h.reasoner.complete(MESSAGES)
            );

            let settled = false;

            void completion.then(() => {
                settled = true;
            });

            try {
                await jest.advanceTimersByTimeAsync(0);

                expect(h.pending).toHaveLength(1);

                await jest.advanceTimersByTimeAsync(49);

                expect(settled).toBe(false);

                await jest.advanceTimersByTimeAsync(1);

                expect(settled).toBe(true);

                expect(
                    (await completion).status
                ).toBe('rejected');

                expect(
                    h.pending[0].signal?.aborted
                ).toBe(true);

                expect(jest.getTimerCount()).toBe(0);
            } finally {
                h.pending.forEach(item => item.resolve());
                await completion;
            }
        }
    );

    test.each(PROVIDERS)(
        '%s safely handles SDK rejection after timeout',
        async provider => {
            const h = createHarness(provider, TIMEOUT);

            const completion = observe(
                h.reasoner.complete(MESSAGES)
            );

            let settled = false;

            void completion.then(() => {
                settled = true;
            });

            try {
                await jest.advanceTimersByTimeAsync(0);

                expect(h.pending).toHaveLength(1);

                await jest.advanceTimersByTimeAsync(TIMEOUT);

                expect(settled).toBe(true);

                const result = await completion;

                expect(result.status).toBe('rejected');

                if (result.status === 'rejected') {
                    expect(String(result.error)).toContain(
                        'timed out'
                    );
                }

                expect(
                    h.pending[0].signal?.aborted
                ).toBe(true);

                h.pending[0].reject(
                    new Error('Late synthetic SDK rejection')
                );

                await jest.advanceTimersByTimeAsync(0);

                expect(jest.getTimerCount()).toBe(0);
            } finally {
                h.pending.forEach(item => item.resolve());
                await completion;
            }
        }
    );
});

describe('Real Groq SDK transport cancellation', () => {
    test(
        'reasoner deadline disconnects an active localhost HTTP request',
        async () => {
            const http = await import('node:http');
            const groqSdk = await import('groq-sdk');

            let requests = 0;
            let active = 0;
            let disconnected = 0;
            let externalAttempts = 0;

            let notifyDisconnect: () => void = () => {};

            const disconnect = new Promise<void>(resolve => {
                notifyDisconnect = resolve;
            });

            const server = http.createServer((req, res) => {
                requests++;
                active++;

                req.resume();

                res.once('close', () => {
                    active--;

                    if (!res.writableEnded) {
                        disconnected++;
                        notifyDisconnect();
                    }
                });

                // Intentionally withhold the response.
                // The reasoner must terminate this request.
            });

            const sockets = new Set<import('node:net').Socket>();

            server.on('connection', socket => {
                sockets.add(socket);

                socket.once('close', () => {
                    sockets.delete(socket);
                });
            });

            let watchdog:
                | ReturnType<typeof setTimeout>
                | undefined;

            try {
                await new Promise<void>((resolve, reject) => {
                    server.once('error', reject);

                    server.listen(
                        0,
                        '127.0.0.1',
                        () => resolve()
                    );
                });

                const address = server.address();

                if (!address || typeof address === 'string') {
                    throw new Error('Invalid test server address');
                }

                const origin =
                    `http://127.0.0.1:${address.port}`;

                const nativeFetch = globalThis.fetch.bind(
                    globalThis
                );

                const guardedFetch: typeof fetch = async (
                    input,
                    init
                ) => {
                    const url = new URL(
                        typeof input === 'string'
                            ? input
                            : input instanceof URL
                                ? input.href
                                : input.url
                    );

                    if (url.origin !== origin) {
                        externalAttempts++;

                        throw new Error(
                            'Non-local inference blocked'
                        );
                    }

                    return nativeFetch(input, {
                        ...init,
                        redirect: 'error',
                    });
                };

                const reasoner = createReasoner({
                    provider: 'groq',
                    apiKey: 'local-investigation-only',
                    model: 'local-test-model',
                    baseUrl: `${origin}/openai/v1`,
                    timeoutMs: 3000,
                    clientOptions: {
                        fetch: guardedFetch,
                        maxRetries: 0,
                        timeout: 15000,
                    },
                }, {
                    groq: async () => groqSdk,
                });

                const result = await observe(
                    reasoner.complete(MESSAGES)
                );

                expect(result.status).toBe('rejected');

                if (result.status === 'rejected') {
                    expect(String(result.error)).toContain(
                        'Groq request timed out after 3000ms'
                    );
                }

                await Promise.race([
                    disconnect,
                    new Promise<never>((_, reject) => {
                        watchdog = setTimeout(() => {
                            reject(new Error(
                                'Transport did not disconnect'
                            ));
                        }, 5000);
                    }),
                ]);

                expect(requests).toBe(1);
                expect(active).toBe(0);
                expect(disconnected).toBe(1);
                expect(externalAttempts).toBe(0);


            } finally {
                if (watchdog !== undefined) {
                    clearTimeout(watchdog);
                }

                for (const socket of sockets) {
                    socket.destroy();
                }

                await new Promise<void>(resolve => {
                    server.close(() => resolve());
                });
            }
        },
        20000
    );
});

describe('Native SDK timeout precedence', () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    const cases: Array<{
        provider: Provider;
        completionTimeout: number;
        nativeTimeout?: number;
        expected: number;
    }> = [
        {
            provider: 'mistral',
            completionTimeout: 600000,
            expected: 300000,
        },
        {
            provider: 'mistral',
            completionTimeout: 60000,
            expected: 60000,
        },
        {
            provider: 'mistral',
            completionTimeout: 600000,
            nativeTimeout: 120000,
            expected: 120000,
        },
        {
            provider: 'mistral',
            completionTimeout: 600000,
            nativeTimeout: 0,
            expected: 300000,
        },
        {
            provider: 'mistral',
            completionTimeout: 600000,
            nativeTimeout: -1,
            expected: 600000,
        },
        {
            provider: 'mistral',
            completionTimeout: 400000,
            nativeTimeout: 600000,
            expected: 400000,
        },
        {
            provider: 'openrouter',
            completionTimeout: 600000,
            expected: 600000,
        },
        {
            provider: 'openrouter',
            completionTimeout: 600000,
            nativeTimeout: 120000,
            expected: 120000,
        },
    ];

    test.each(cases)(
        '$provider: completion=$completionTimeout native=$nativeTimeout effective=$expected',
        async ({ provider, completionTimeout, nativeTimeout, expected }) => {
            const h = createHarness(
                provider,
                completionTimeout,
                nativeTimeout === undefined
                    ? {}
                    : { timeoutMs: nativeTimeout }
            );

            const completion = observe(
                h.reasoner.complete(MESSAGES)
            );

            let settled = false;
            void completion.then(() => {
                settled = true;
            });

            try {
                await jest.advanceTimersByTimeAsync(0);
                expect(h.pending).toHaveLength(1);
                expect(h.pending[0].signal?.aborted).toBe(false);

                await jest.advanceTimersByTimeAsync(expected - 1);
                expect(settled).toBe(false);
                expect(h.pending[0].signal?.aborted).toBe(false);

                await jest.advanceTimersByTimeAsync(1);
                expect(settled).toBe(true);
                expect((await completion).status).toBe('rejected');
                expect(h.pending[0].signal?.aborted).toBe(true);
                expect(jest.getTimerCount()).toBe(0);
            } finally {
                h.pending.forEach(item => item.resolve());
                await completion;
            }
        }
    );
});


describe('Groq native timeout configuration', () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(() => {
        jest.clearAllTimers();
        jest.useRealTimers();
    });

    const cases: Array<{
        name: string;
        shared?: number;
        options?: Record<string, unknown>;
        expected: number;
    }> = [
        {
            name: 'default deadline',
            expected: 60000,
        },
        {
            name: 'extended shared deadline',
            shared: 120000,
            expected: 120000,
        },
        {
            name: 'short shared deadline',
            shared: 3000,
            expected: 3000,
        },
        {
            name: 'explicit shorter native timeout',
            shared: 120000,
            options: { timeout: 30000 },
            expected: 30000,
        },
        {
            name: 'explicit longer native timeout',
            shared: 3000,
            options: { timeout: 15000 },
            expected: 15000,
        },
        {
            name: 'undefined native timeout',
            shared: 120000,
            options: { timeout: undefined },
            expected: 120000,
        },
        {
            name: 'null native timeout',
            shared: 120000,
            options: { timeout: null },
            expected: 120000,
        },
        {
            name: 'unrelated client options',
            shared: 120000,
            options: { maxRetries: 0 },
            expected: 120000,
        },
        {
            name: 'explicit native timeout with default deadline',
            options: { timeout: 90000 },
            expected: 90000,
        },
    ];

    test.each(cases)(
        '$name',
        async ({ shared, options, expected }) => {
            const h = createHarness(
                'groq',
                shared,
                options
            );

            const completion = observe(
                h.reasoner.complete(MESSAGES)
            );

            try {
                await jest.advanceTimersByTimeAsync(0);

                expect(h.constructed).toHaveBeenCalledTimes(1);

                expect(h.constructed).toHaveBeenCalledWith(
                    expect.objectContaining({
                        timeout: expected,
                    })
                );

                if (options?.maxRetries !== undefined) {
                    expect(h.constructed).toHaveBeenCalledWith(
                        expect.objectContaining({
                            maxRetries: options.maxRetries,
                        })
                    );
                }

                expect(h.pending).toHaveLength(1);

                h.pending[0].resolve();

                expect((await completion).status).toBe(
                    'fulfilled'
                );

                expect(jest.getTimerCount()).toBe(0);
            } finally {
                h.pending.forEach(item => item.resolve());
                await jest.advanceTimersByTimeAsync(0);
                await completion;
            }
        }
    );
});
