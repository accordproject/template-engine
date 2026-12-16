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
import {
    AnthropicReasoner,
    LLMExecutor,
    MistralReasoner,
    OpenAIReasoner,
    SdkLoader,
    createReasoner,
} from '../src/llm';
import { TemplateArchiveProcessor } from '../src/TemplateArchiveProcessor';

// Simulate a missing optional peer: requiring the package throws, as it would
// if the consumer had not installed it.
jest.mock('@mistralai/mistralai', () => {
    throw new Error("Cannot find module '@mistralai/mistralai'");
});

const MESSAGES = [{ role: 'user' as const, content: 'hello' }];

/**
 * Builds a stand-in for the `openai` module whose client answers every chat
 * completion with `content`.
 * @param content - assistant content to return
 * @returns the fake module and the spy recording client construction
 */
function fakeOpenAIModule(content: string) {
    const constructed = jest.fn();
    class FakeOpenAI {
        chat = {
            completions: {
                create: async () => ({ choices: [{ message: { content } }] }),
            },
        };
        constructor(options: unknown) {
            constructed(options);
        }
    }
    return { module: { default: FakeOpenAI }, constructed };
}

interface RetryExecutorHarness {
    config: {
        mode: 'force';
        provider: {
            provider: 'openai';
            apiKey: string;
            model: string;
            retries?: number;
        };
    };
    reasoner: {
        complete: jest.Mock;
    };
    ask(messages: typeof MESSAGES, schema: Record<string, unknown>): Promise<{ content: string }>;
}

function createRetryExecutor(retries: number | undefined): RetryExecutorHarness {
    const executor = Object.create(LLMExecutor.prototype) as unknown as RetryExecutorHarness;
    executor.config = {
        mode: 'force',
        provider: {
            provider: 'openai',
            apiKey: 'test-key',
            model: 'test-model',
            ...(retries === undefined ? {} : { retries }),
        },
    };
    return executor;
}

describe('LLM retry configuration', () => {
    test('undefined retries use one retry', async () => {
        const executor = createRetryExecutor(undefined);
        executor.reasoner = {
            complete: jest.fn(async () => {
                throw new Error('attempt failed');
            }),
        };

        await expect(executor.ask(MESSAGES, {})).rejects.toThrow('attempt failed');
        expect(executor.reasoner.complete).toHaveBeenCalledTimes(2);
    });

    test('zero retries allow one attempt', async () => {
        const executor = createRetryExecutor(0);
        executor.reasoner = {
            complete: jest.fn(async () => {
                throw new Error('attempt failed');
            }),
        };

        await expect(executor.ask(MESSAGES, {})).rejects.toThrow('attempt failed');
        expect(executor.reasoner.complete).toHaveBeenCalledTimes(1);
    });

    test('three retries allow four attempts', async () => {
        const executor = createRetryExecutor(3);
        executor.reasoner = {
            complete: jest.fn(async () => {
                throw new Error('attempt failed');
            }),
        };

        await expect(executor.ask(MESSAGES, {})).rejects.toThrow('attempt failed');
        expect(executor.reasoner.complete).toHaveBeenCalledTimes(4);
    });

    test('a successful first attempt does not retry', async () => {
        const executor = createRetryExecutor(3);
        executor.reasoner = {
            complete: jest.fn(async () => ({ content: 'success' })),
        };

        await expect(executor.ask(MESSAGES, {})).resolves.toEqual({ content: 'success' });
        expect(executor.reasoner.complete).toHaveBeenCalledTimes(1);
    });

    test.each([
        ['negative', -1],
        ['fractional', 1.5],
        ['NaN', NaN],
        ['Infinity', Infinity],
        ['unsafe integer', Number.MAX_SAFE_INTEGER + 1],
    ])('rejects %s retries with zero reasoner invocations', async (_label, retries) => {
        const executor = createRetryExecutor(retries);
        executor.reasoner = {
            complete: jest.fn(async () => ({ content: 'unexpected' })),
        };

        await expect(executor.ask(MESSAGES, {})).rejects.toEqual(
            expect.objectContaining({
                constructor: RangeError,
                message: `provider.retries must be a non-negative safe integer; received ${String(retries)}`,
            })
        );
        expect(executor.reasoner.complete).not.toHaveBeenCalled();
    });

    test('exhausted valid retries preserve the final reasoner error', async () => {
        const executor = createRetryExecutor(2);
        const finalError = new Error('final attempt failed');
        executor.reasoner = {
            complete: jest.fn()
                .mockRejectedValueOnce(new Error('first attempt failed'))
                .mockRejectedValueOnce(new Error('second attempt failed'))
                .mockRejectedValueOnce(finalError),
        };

        await expect(executor.ask(MESSAGES, {})).rejects.toBe(finalError);
        expect(executor.reasoner.complete).toHaveBeenCalledTimes(3);
    });

    test('validates mutable retries at the point of use', async () => {
        const executor = createRetryExecutor(1);
        executor.reasoner = {
            complete: jest.fn(async () => ({ content: 'unexpected' })),
        };
        executor.config.provider.retries = -1;

        await expect(executor.ask(MESSAGES, {})).rejects.toThrow(
            'provider.retries must be a non-negative safe integer'
        );
        expect(executor.reasoner.complete).not.toHaveBeenCalled();
    });
});

describe('reasoner SDK loading', () => {
    test('uses an injected loader instead of importing the SDK', async () => {
        const { module, constructed } = fakeOpenAIModule('from injected loader');
        const loader = jest.fn<ReturnType<SdkLoader>, []>(async () => module);
        const reasoner = createReasoner(
            { provider: 'openai', apiKey: 'test-key', model: 'test-model' },
            { openai: loader }
        );

        await expect(reasoner.complete(MESSAGES)).resolves.toEqual({ content: 'from injected loader' });
        await reasoner.complete(MESSAGES);

        // The client is created once and reused.
        expect(loader).toHaveBeenCalledTimes(1);
        expect(constructed).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'test-key' }));
    });

    test.each([
        ['ollama', { provider: 'ollama' as const, model: 'llama3' }],
        ['openai-compatible', { provider: 'openai-compatible' as const, apiKey: 'k', model: 'm', customEndpoint: 'http://localhost:1234/v1' }],
    ])('%s falls back to the openai loader', async (_name, config) => {
        const { module, constructed } = fakeOpenAIModule('compatible');
        const reasoner = createReasoner(config, { openai: async () => module });

        await expect(reasoner.complete(MESSAGES)).resolves.toEqual({ content: 'compatible' });
        expect(constructed).toHaveBeenCalledTimes(1);
    });

    test('prefers a provider-specific loader over the openai loader', async () => {
        const ollama = fakeOpenAIModule('ollama');
        const openai = jest.fn<ReturnType<SdkLoader>, []>();
        const reasoner = createReasoner(
            { provider: 'ollama', model: 'llama3' },
            { ollama: async () => ollama.module, openai }
        );

        await expect(reasoner.complete(MESSAGES)).resolves.toEqual({ content: 'ollama' });
        expect(openai).not.toHaveBeenCalled();
    });

    test('ignores loaders registered for other providers', async () => {
        const anthropic = jest.fn<ReturnType<SdkLoader>, []>();
        const reasoner = createReasoner(
            { provider: 'mistral', apiKey: 'k', model: 'm' },
            { anthropic }
        );

        await expect(reasoner.complete(MESSAGES)).rejects.toThrow("The '@mistralai/mistralai' package is required");
        expect(anthropic).not.toHaveBeenCalled();
    });

    test('reports a rejecting injected loader', async () => {
        const reasoner = new AnthropicReasoner(
            { provider: 'anthropic', apiKey: 'k', model: 'm' },
            () => Promise.reject(new Error('chunk failed to load'))
        );

        await expect(reasoner.complete(MESSAGES)).rejects.toThrow(
            "The SDK loader supplied for the Anthropic provider failed to load '@anthropic-ai/sdk': chunk failed to load"
        );
    });

    test.each([
        ['Ollama', { provider: 'ollama' as const, model: 'llama3' }],
        ['OpenAI-compatible', { provider: 'openai-compatible' as const, apiKey: 'k', model: 'm', customEndpoint: 'http://localhost:1234/v1' }],
    ])('names the %s provider when its openai fallback loader rejects', async (label, config) => {
        const reasoner = createReasoner(config, { openai: () => Promise.reject(new Error('chunk failed to load')) });

        await expect(reasoner.complete(MESSAGES)).rejects.toThrow(
            `The SDK loader supplied for the ${label} provider failed to load 'openai': chunk failed to load`
        );
    });

    test('loads the installed SDK by name when no loader is given', async () => {
        const fetch = jest.fn(async () => new Response(
            JSON.stringify({
                id: 'chatcmpl-1',
                object: 'chat.completion',
                created: 0,
                model: 'test-model',
                choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'from real sdk' } }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
        ));
        const reasoner = new OpenAIReasoner({
            provider: 'openai',
            apiKey: 'test-key',
            model: 'test-model',
            clientOptions: { fetch, maxRetries: 0 },
        });

        await expect(reasoner.complete(MESSAGES)).resolves.toEqual({ content: 'from real sdk' });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    test('keeps the install hint when the SDK is not installed', async () => {
        const reasoner = new MistralReasoner({ provider: 'mistral', apiKey: 'k', model: 'm' });

        await expect(reasoner.complete(MESSAGES)).rejects.toThrow(
            "The '@mistralai/mistralai' package is required to use the Mistral provider. Install it with: npm install @mistralai/mistralai"
        );
    });

    test('threads sdkLoaders from TemplateArchiveProcessor to the reasoner', async () => {
        const template = await Template.fromDirectory('test/archives/latedeliveryandpenalty-typescript', { offline: true });
        const loader = jest.fn<ReturnType<SdkLoader>, []>(() => Promise.reject(new Error('not available')));
        const processor = new TemplateArchiveProcessor(
            template,
            { mode: 'force', provider: { provider: 'openai', apiKey: 'k', model: 'm', retries: 0 } },
            { openai: loader }
        );
        const data = {
            '$class': 'io.clause.latedeliveryandpenalty@0.1.0.TemplateModel',
            'forceMajeure': true,
            'penaltyDuration': { '$class': 'org.accordproject.time@0.3.0.Duration', 'amount': 2, 'unit': 'days' },
            'penaltyPercentage': 10.5,
            'capPercentage': 55,
            'termination': { '$class': 'org.accordproject.time@0.3.0.Duration', 'amount': 15, 'unit': 'days' },
            'fractionalPart': 'days',
            'clauseId': 'c88e5ed7-c3e0-4249-a99c-ce9278684ac8',
            '$identifier': 'c88e5ed7-c3e0-4249-a99c-ce9278684ac8',
        };

        await expect(processor.init(data)).rejects.toThrow(
            "The SDK loader supplied for the OpenAI provider failed to load 'openai': not available"
        );
        expect(loader).toHaveBeenCalledTimes(1);
    });
});

describe('SDK initialization recovery', () => {
    const providers = [
        'groq',
        'openai',
        'anthropic',
        'google',
        'mistral',
        'openrouter',
        'ollama',
        'openai-compatible',
    ] as const;

    test.each(providers)('%s retries a failed SDK loader', async (provider) => {
        const constructed = jest.fn();
        const response = {
            choices: [{ message: { content: 'recovered' } }],
        };

        class FakeClient {
            chat = {
                completions: { create: async () => response },
                send: async () => response,
                complete: async () => response,
            };
            messages = {
                create: async () => ({
                    content: [{ type: 'text', text: 'recovered' }],
                }),
            };
            models = {
                generateContent: async () => ({ text: 'recovered' }),
            };

            constructor() {
                constructed();
            }
        }

        const module = {
            default: FakeClient,
            Groq: FakeClient,
            OpenRouter: FakeClient,
            GoogleGenAI: FakeClient,
            Mistral: FakeClient,
        };

        const loader = jest.fn<ReturnType<SdkLoader>, []>()
            .mockRejectedValueOnce(new Error('temporary loader failure'))
            .mockResolvedValue(module);

        const config: Parameters<typeof createReasoner>[0] =
            provider === 'openai-compatible'
                ? {
                    provider,
                    model: 'test-model',
                    apiKey: 'test-key',
                    customEndpoint: 'http://localhost:1234/v1',
                }
                : {
                    provider,
                    model: 'test-model',
                    apiKey: 'test-key',
                };

        const reasoner = createReasoner(config, { [provider]: loader });

        await expect(reasoner.complete(MESSAGES)).rejects.toThrow(
            'temporary loader failure'
        );

        await expect(reasoner.complete(MESSAGES)).resolves.toEqual({
            content: 'recovered',
        });

        await expect(reasoner.complete(MESSAGES)).resolves.toEqual({
            content: 'recovered',
        });

        expect(loader).toHaveBeenCalledTimes(2);
        expect(constructed).toHaveBeenCalledTimes(1);
    });

    test('concurrent callers share successful initialization', async () => {
        const { module, constructed } = fakeOpenAIModule('success');

        const loader = jest.fn<ReturnType<SdkLoader>, []>()
            .mockResolvedValue(module);

        const reasoner = new OpenAIReasoner(
            { provider: 'openai', apiKey: 'k', model: 'm' },
            loader
        );

        await expect(Promise.all([
            reasoner.complete(MESSAGES),
            reasoner.complete(MESSAGES),
            reasoner.complete(MESSAGES),
        ])).resolves.toEqual([
            { content: 'success' },
            { content: 'success' },
            { content: 'success' },
        ]);

        expect(loader).toHaveBeenCalledTimes(1);
        expect(constructed).toHaveBeenCalledTimes(1);
    });

    test('recovers when SDK client construction fails', async () => {
        const { module } = fakeOpenAIModule('success');

        class FailingClient {
            constructor() {
                throw new Error('temporary constructor failure');
            }
        }

        const loader = jest.fn<ReturnType<SdkLoader>, []>()
            .mockResolvedValueOnce({ default: FailingClient })
            .mockResolvedValue(module);

        const reasoner = new OpenAIReasoner(
            { provider: 'openai', apiKey: 'k', model: 'm' },
            loader
        );

        await expect(reasoner.complete(MESSAGES)).rejects.toThrow(
            'temporary constructor failure'
        );

        await expect(reasoner.complete(MESSAGES)).resolves.toEqual({
            content: 'success',
        });

        expect(loader).toHaveBeenCalledTimes(2);
    });

    test('LLMExecutor retries recover from an SDK loading failure', async () => {
        const { module } = fakeOpenAIModule('success');

        const loader = jest.fn<ReturnType<SdkLoader>, []>()
            .mockRejectedValueOnce(new Error('temporary loader failure'))
            .mockResolvedValue(module);

        const reasoner = new OpenAIReasoner(
            { provider: 'openai', apiKey: 'k', model: 'm' },
            loader
        );

        const executor = createRetryExecutor(1);

        executor.reasoner = {
            complete: jest.fn(reasoner.complete.bind(reasoner)),
        };

        await expect(executor.ask(MESSAGES, {})).resolves.toEqual({
            content: 'success',
        });

        expect(loader).toHaveBeenCalledTimes(2);
        expect(executor.reasoner.complete).toHaveBeenCalledTimes(2);
    });

    test('a completion failure does not discard a valid SDK client', async () => {
        const create = jest.fn()
            .mockRejectedValueOnce(new Error('temporary API failure'))
            .mockResolvedValue({
                choices: [{ message: { content: 'success' } }],
            });

        const constructed = jest.fn();

        class FakeClient {
            chat = { completions: { create } };

            constructor() {
                constructed();
            }
        }

        const loader = jest.fn<ReturnType<SdkLoader>, []>()
            .mockResolvedValue({ default: FakeClient });

        const reasoner = new OpenAIReasoner(
            { provider: 'openai', apiKey: 'k', model: 'm' },
            loader
        );

        await expect(reasoner.complete(MESSAGES)).rejects.toThrow(
            'temporary API failure'
        );

        await expect(reasoner.complete(MESSAGES)).resolves.toEqual({
            content: 'success',
        });

        expect(loader).toHaveBeenCalledTimes(1);
        expect(constructed).toHaveBeenCalledTimes(1);
    });
});
