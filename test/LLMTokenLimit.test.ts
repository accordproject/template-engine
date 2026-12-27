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
    createReasoner,
    LLMExecutor,
    LLMProviderConfig,
    SdkLoaders,
} from '../src/llm';

type Provider = LLMProviderConfig['provider'];
type Completion = 'normal' | 'limit' | 'missing';

const MESSAGES = [{ role: 'user' as const, content: 'hello' }];
const VALID_JSON = '{"state":{}}';
const INVALID_JSON = '{"state":';

const BASE_CONFIG = {
    apiKey: 'test-key',
    model: 'test-model',
    maxTokens: 64,
};

const CONFIGS: LLMProviderConfig[] = [
    { ...BASE_CONFIG, provider: 'openai' },
    { ...BASE_CONFIG, provider: 'anthropic', thinking: false },
    { ...BASE_CONFIG, provider: 'groq' },
    { ...BASE_CONFIG, provider: 'mistral' },
    { ...BASE_CONFIG, provider: 'google' },
    { ...BASE_CONFIG, provider: 'openrouter' },
    { ...BASE_CONFIG, provider: 'ollama' },
    {
        ...BASE_CONFIG,
        provider: 'openai-compatible',
        customEndpoint: 'http://example.invalid/v1',
    },
];

function responseFor(
    provider: Provider,
    completion: Completion,
    content: string
): unknown {
    const limited = completion === 'limit';
    const missing = completion === 'missing';

    switch (provider) {
        case 'anthropic':
            return {
                ...(missing ? {} : {
                    stop_reason: limited ? 'max_tokens' : 'end_turn',
                }),
                content: content ? [{ type: 'text', text: content }] : [],
            };

        case 'google':
            return {
                candidates: [{
                    ...(missing ? {} : {
                        finishReason: limited ? 'MAX_TOKENS' : 'STOP',
                    }),
                }],
                text: content,
            };

        case 'mistral':
        case 'openrouter':
            return {
                choices: [{
                    ...(missing ? {} : {
                        finishReason: limited ? 'length' : 'stop',
                    }),
                    message: { content },
                }],
            };

        default:
            return {
                choices: [{
                    ...(missing ? {} : {
                        finish_reason: limited ? 'length' : 'stop',
                    }),
                    message: { content },
                }],
            };
    }
}

function createMockSdk(provider: Provider) {
    const complete = jest.fn<Promise<unknown>, []>();

    class MockClient {
        chat = {
            completions: { create: complete },
            complete,
            send: complete,
        };

        messages = { create: complete };
        models = { generateContent: complete };
    }

    const loader = jest.fn(async () => ({
        default: MockClient,
        Groq: MockClient,
        Mistral: MockClient,
        OpenRouter: MockClient,
        GoogleGenAI: MockClient,
    }));

    const loaders: SdkLoaders = {
        [provider]: loader,
    };

    return { complete, loader, loaders };
}

const TOKEN_LIMIT_ERROR = /(?=.*token[- ]limit)(?=.*maxTokens)/i;

describe.each(CONFIGS)('$provider token-limit handling', (config) => {
    test.each([
        ['valid JSON', VALID_JSON],
        ['incomplete JSON', INVALID_JSON],
        ['empty content', ''],
    ])('rejects token-limit termination with %s', async (_label, content) => {
        const sdk = createMockSdk(config.provider);

        sdk.complete.mockResolvedValue(
            responseFor(config.provider, 'limit', content)
        );

        const reasoner = createReasoner(config, sdk.loaders);

        await expect(reasoner.complete(MESSAGES))
            .rejects.toThrow(TOKEN_LIMIT_ERROR);

        expect(sdk.complete).toHaveBeenCalledTimes(1);
        expect(sdk.loader).toHaveBeenCalledTimes(1);
    });

    test('preserves successful normal completion', async () => {
        const sdk = createMockSdk(config.provider);

        sdk.complete.mockResolvedValue(
            responseFor(config.provider, 'normal', VALID_JSON)
        );

        const reasoner = createReasoner(config, sdk.loaders);

        await expect(reasoner.complete(MESSAGES))
            .resolves.toEqual({ content: VALID_JSON });

        expect(sdk.complete).toHaveBeenCalledTimes(1);
    });

    test('preserves compatibility with missing termination metadata', async () => {
        const sdk = createMockSdk(config.provider);

        sdk.complete.mockResolvedValue(
            responseFor(config.provider, 'missing', VALID_JSON)
        );

        const reasoner = createReasoner(config, sdk.loaders);

        await expect(reasoner.complete(MESSAGES))
            .resolves.toEqual({ content: VALID_JSON });

        expect(sdk.complete).toHaveBeenCalledTimes(1);
    });
});

describe('LLMExecutor token-limit retries', () => {
    let template: Template;

    beforeAll(async () => {
        template = await Template.fromDirectory(
            'test/archives/latedeliveryandpenalty-typescript',
            { offline: true }
        );
    });

    describe.each(CONFIGS)('$provider executor integration', (config) => {
        test('recovers after token-limit termination', async () => {
            const sdk = createMockSdk(config.provider);

            sdk.complete
                .mockResolvedValueOnce(
                    responseFor(config.provider, 'limit', INVALID_JSON)
                )
                .mockResolvedValue(
                    responseFor(config.provider, 'normal', VALID_JSON)
                );

            const executor = new LLMExecutor(
                template,
                {
                    mode: 'force',
                    provider: { ...config, retries: 1 },
                },
                sdk.loaders
            );

            await expect(executor.init({}))
                .resolves.toEqual({ state: {} });

            expect(sdk.complete).toHaveBeenCalledTimes(2);
            expect(sdk.loader).toHaveBeenCalledTimes(1);
        });

        test('exhausts configured retries for persistent token limits', async () => {
            const sdk = createMockSdk(config.provider);

            sdk.complete.mockResolvedValue(
                responseFor(config.provider, 'limit', VALID_JSON)
            );

            const executor = new LLMExecutor(
                template,
                {
                    mode: 'force',
                    provider: { ...config, retries: 1 },
                },
                sdk.loaders
            );

            await expect(executor.init({}))
                .rejects.toThrow(TOKEN_LIMIT_ERROR);

            expect(sdk.complete).toHaveBeenCalledTimes(2);
            expect(sdk.loader).toHaveBeenCalledTimes(1);
        });

        test('does not retry when retries is zero', async () => {
            const sdk = createMockSdk(config.provider);

            sdk.complete.mockResolvedValue(
                responseFor(config.provider, 'limit', VALID_JSON)
            );

            const executor = new LLMExecutor(
                template,
                {
                    mode: 'force',
                    provider: { ...config, retries: 0 },
                },
                sdk.loaders
            );

            await expect(executor.init({}))
                .rejects.toThrow(TOKEN_LIMIT_ERROR);

            expect(sdk.complete).toHaveBeenCalledTimes(1);
        });

        test('preserves ordinary malformed JSON behavior', async () => {
            const sdk = createMockSdk(config.provider);

            sdk.complete.mockResolvedValue(
                responseFor(config.provider, 'normal', INVALID_JSON)
            );

            const executor = new LLMExecutor(
                template,
                {
                    mode: 'force',
                    provider: { ...config, retries: 1 },
                },
                sdk.loaders
            );

            await expect(executor.init({}))
                .rejects.toThrow('LLM did not return valid JSON');

            expect(sdk.complete).toHaveBeenCalledTimes(1);
        });
    });
});

describe('Mistral model_length handling', () => {
    const config: LLMProviderConfig = {
        ...BASE_CONFIG,
        provider: 'mistral',
    };

    const diagnostic = /Mistral.*model length limit/i;

    let template: Template;

    beforeAll(async () => {
        template = await Template.fromDirectory(
            'test/archives/latedeliveryandpenalty-typescript',
            { offline: true }
        );
    });

    function modelLengthResponse(content: string) {
        return {
            choices: [{
                finishReason: 'model_length',
                message: { content },
            }],
        };
    }

    test.each([
        ['valid JSON', VALID_JSON],
        ['incomplete JSON', INVALID_JSON],
        ['empty content', ''],
    ])('rejects model length termination with %s', async (_label, content) => {
        const sdk = createMockSdk('mistral');

        sdk.complete.mockResolvedValue(
            modelLengthResponse(content)
        );

        const reasoner = createReasoner(config, sdk.loaders);

        await expect(reasoner.complete(MESSAGES))
            .rejects.toThrow(diagnostic);

        expect(sdk.complete).toHaveBeenCalledTimes(1);
    });

    test.each([
        ['valid JSON', VALID_JSON],
        ['incomplete JSON', INVALID_JSON],
    ])('recovers after model length termination with %s', async (_label, content) => {
        const sdk = createMockSdk('mistral');

        sdk.complete
            .mockResolvedValueOnce(modelLengthResponse(content))
            .mockResolvedValue(
                responseFor('mistral', 'normal', VALID_JSON)
            );

        const executor = new LLMExecutor(
            template,
            {
                mode: 'force',
                provider: { ...config, retries: 1 },
            },
            sdk.loaders
        );

        await expect(executor.init({}))
            .resolves.toEqual({ state: {} });

        expect(sdk.complete).toHaveBeenCalledTimes(2);
        expect(sdk.loader).toHaveBeenCalledTimes(1);
    });

    test.each([
        ['valid JSON', VALID_JSON],
        ['incomplete JSON', INVALID_JSON],
    ])('exhausts retries for persistent model length termination with %s',
        async (_label, content) => {
            const sdk = createMockSdk('mistral');

            sdk.complete.mockResolvedValue(
                modelLengthResponse(content)
            );

            const executor = new LLMExecutor(
                template,
                {
                    mode: 'force',
                    provider: { ...config, retries: 1 },
                },
                sdk.loaders
            );

            await expect(executor.init({}))
                .rejects.toThrow(diagnostic);

            expect(sdk.complete).toHaveBeenCalledTimes(2);
            expect(sdk.loader).toHaveBeenCalledTimes(1);
        }
    );

    test('does not retry model length termination with retries disabled', async () => {
        const sdk = createMockSdk('mistral');

        sdk.complete.mockResolvedValue(
            modelLengthResponse(VALID_JSON)
        );

        const executor = new LLMExecutor(
            template,
            {
                mode: 'force',
                provider: { ...config, retries: 0 },
            },
            sdk.loaders
        );

        await expect(executor.init({}))
            .rejects.toThrow(diagnostic);

        expect(sdk.complete).toHaveBeenCalledTimes(1);
    });
});
