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
import { TemplateArchiveProcessor } from '../src/TemplateArchiveProcessor';
import { LLMExecutorConfig } from '../src/llm/LLMConfig';

const DATA = {
    '$class': 'io.clause.latedeliveryandpenalty@0.1.0.TemplateModel',
    forceMajeure: true,
    penaltyDuration: {
        '$class': 'org.accordproject.time@0.3.0.Duration',
        amount: 2,
        unit: 'days',
    },
    penaltyPercentage: 10.5,
    capPercentage: 55,
    termination: {
        '$class': 'org.accordproject.time@0.3.0.Duration',
        amount: 15,
        unit: 'days',
    },
    fractionalPart: 'days',
    clauseId: 'c88e5ed7-c3e0-4249-a99c-ce9278684ac8',
    '$identifier': 'c88e5ed7-c3e0-4249-a99c-ce9278684ac8',
};

function createConfig(): LLMExecutorConfig {
    return {
        mode: 'force',
        provider: {
            provider: 'openai',
            apiKey: 'test-key-a',
            model: 'model-a',
            retries: 0,
        },
    };
}

function createMockSDK() {
    const constructed = jest.fn();
    const complete = jest.fn(async () => {
        throw new Error('mock completion');
    });

    class FakeOpenAI {
        chat = {
            completions: {
                create: complete,
            },
        };

        constructor(options: unknown) {
            constructed(options);
        }
    }

    const loader = jest.fn(async () => ({
        default: FakeOpenAI,
    }));

    return { constructed, complete, loader };
}

describe('LLM configuration lifecycle', () => {
    let template: Template;

    beforeAll(async () => {
        template = await Template.fromDirectory(
            'test/archives/latedeliveryandpenalty-typescript',
            { offline: true }
        );
    });

    function setup() {
        const config = createConfig();
        const sdk = createMockSDK();

        const processor = new TemplateArchiveProcessor(
            template,
            config,
            { openai: sdk.loader }
        );

        return { processor, config, sdk };
    }

    async function invoke(processor: TemplateArchiveProcessor) {
        await expect(processor.init(DATA)).rejects.toThrow(
            'mock completion'
        );
    }

    test('reuses the SDK client for unchanged configuration', async () => {
        const { processor, sdk } = setup();

        await invoke(processor);
        await invoke(processor);

        expect(sdk.loader).toHaveBeenCalledTimes(1);
        expect(sdk.constructed).toHaveBeenCalledTimes(1);
        expect(sdk.complete).toHaveBeenCalledTimes(2);
    });

    test('uses a replacement configuration', async () => {
        const { processor, sdk } = setup();

        await invoke(processor);

        processor.llmConfig = {
            mode: 'force',
            provider: {
                provider: 'openai',
                apiKey: 'test-key-b',
                model: 'model-b',
                retries: 0,
            },
        };

        await invoke(processor);

        expect(sdk.complete).toHaveBeenLastCalledWith(
            expect.objectContaining({ model: 'model-b' })
        );
    });

    test('uses an updated model on the same configuration', async () => {
        const { processor, config, sdk } = setup();

        await invoke(processor);

        config.provider.model = 'model-b';

        await invoke(processor);

        expect(sdk.complete).toHaveBeenLastCalledWith(
            expect.objectContaining({ model: 'model-b' })
        );
    });

    test('reconstructs the client after an API key change', async () => {
        const { processor, config, sdk } = setup();

        await invoke(processor);

        config.provider.apiKey = 'test-key-b';

        await invoke(processor);

        expect(sdk.constructed).toHaveBeenLastCalledWith(
            expect.objectContaining({ apiKey: 'test-key-b' })
        );
    });

    test('uses updated SDK client options', async () => {
        const { processor, config, sdk } = setup();

        config.provider.clientOptions = {
            dangerouslyAllowBrowser: false,
        };

        await invoke(processor);

        config.provider.clientOptions.dangerouslyAllowBrowser = true;

        await invoke(processor);

        expect(sdk.constructed).toHaveBeenLastCalledWith(
            expect.objectContaining({
                dangerouslyAllowBrowser: true,
            })
        );
    });

    test('reuses the updated client on subsequent executions', async () => {
        const { processor, config, sdk } = setup();

        await invoke(processor);

        config.provider.model = 'model-b';

        await invoke(processor);
        await invoke(processor);

        expect(sdk.complete).toHaveBeenLastCalledWith(
            expect.objectContaining({ model: 'model-b' })
        );

        expect(sdk.constructed).toHaveBeenCalledTimes(2);
    });

    test('reuses equivalent replacement configurations', async () => {
        const { processor, sdk } = setup();

        await invoke(processor);

        processor.llmConfig = createConfig();

        await invoke(processor);

        expect(sdk.constructed).toHaveBeenCalledTimes(1);
    });

    test('detects nested SDK option mutations', async () => {
        const { processor, config, sdk } = setup();

        const headers = { 'x-test-header': 'first' };

        config.provider.clientOptions = {
            defaultHeaders: headers,
        };

        await invoke(processor);

        headers['x-test-header'] = 'second';

        await invoke(processor);

        expect(sdk.constructed).toHaveBeenCalledTimes(2);

        expect(sdk.constructed).toHaveBeenLastCalledWith(
            expect.objectContaining({
                defaultHeaders: {
                    'x-test-header': 'second',
                },
            })
        );
    });

    test('preserves function-valued SDK options', async () => {
        const { processor, config, sdk } = setup();

        const fetchOption = jest.fn();

        config.provider.clientOptions = {
            fetch: fetchOption,
        };

        await invoke(processor);
        await invoke(processor);

        expect(sdk.constructed).toHaveBeenCalledTimes(1);

        expect(sdk.constructed).toHaveBeenLastCalledWith(
            expect.objectContaining({
                fetch: fetchOption,
            })
        );
    });

    test('detects replacement of function-valued SDK options', async () => {
        const { processor, config, sdk } = setup();

        const firstFetch = jest.fn();
        const secondFetch = jest.fn();

        config.provider.clientOptions = {
            fetch: firstFetch,
        };

        await invoke(processor);

        config.provider.clientOptions.fetch = secondFetch;

        await invoke(processor);

        expect(sdk.constructed).toHaveBeenCalledTimes(2);

        expect(sdk.constructed).toHaveBeenLastCalledWith(
            expect.objectContaining({
                fetch: secondFetch,
            })
        );
    });

    test('preserves opaque SDK object identity', async () => {
        const { processor, config, sdk } = setup();

        const opaqueOption = new URL('https://example.invalid');

        config.provider.clientOptions = {
            customOption: opaqueOption,
        };

        await invoke(processor);
        await invoke(processor);

        expect(sdk.constructed).toHaveBeenCalledTimes(1);

        const options = sdk.constructed.mock.calls[0][0];

        expect(options.customOption).toBe(opaqueOption);
    });

    test('uses the new provider after switching providers', async () => {
        const config = createConfig();
        const openai = createMockSDK();
        const ollama = createMockSDK();

        const processor = new TemplateArchiveProcessor(
            template,
            config,
            {
                openai: openai.loader,
                ollama: ollama.loader,
            }
        );

        await invoke(processor);

        config.provider = {
            provider: 'ollama',
            model: 'local-model',
            retries: 0,
        };

        await invoke(processor);

        expect(openai.complete).toHaveBeenCalledTimes(1);
        expect(ollama.complete).toHaveBeenCalledTimes(1);

        expect(ollama.complete).toHaveBeenLastCalledWith(
            expect.objectContaining({
                model: 'local-model',
            })
        );
    });

    test('honours disabled mode and later configuration updates', async () => {
        const { processor, config, sdk } = setup();

        // Isolate execution routing from Jest's cross-suite ESM import cache.
        // Native TypeScript execution is covered by the processor suite.
        const nativeInit = jest.spyOn(
            processor as unknown as {
                executeTypeScriptInit: (
                    data: unknown,
                    currentTime?: string,
                    utcOffset?: number
                ) => Promise<{ state: object }>
            },
            'executeTypeScriptInit'
        ).mockResolvedValue({
            state: {
                '$class': 'io.clause.latedeliveryandpenalty@0.1.0.LateDeliveryAndPenaltyState',
                count: 0,
            },
        });

        await invoke(processor);

        config.mode = 'disabled';

        expect(nativeInit).not.toHaveBeenCalled();

        const result = await processor.init(DATA);

        expect(nativeInit).toHaveBeenCalledTimes(1);
        expect(nativeInit).toHaveBeenCalledWith(
            DATA,
            undefined,
            undefined
        );


        expect(result.state).toEqual(
            expect.objectContaining({ count: 0 })
        );

        expect(sdk.complete).toHaveBeenCalledTimes(1);

        config.mode = 'force';
        config.provider.model = 'model-b';

        await invoke(processor);

        expect(nativeInit).toHaveBeenCalledTimes(1);

        expect(sdk.complete).toHaveBeenLastCalledWith(
            expect.objectContaining({ model: 'model-b' })
        );
    });

    test('honours configuration removal and replacement', async () => {
        const { processor, sdk } = setup();

        // Isolate execution routing from Jest's cross-suite ESM import cache.
        // Native TypeScript execution is covered by the processor suite.
        const nativeInit = jest.spyOn(
            processor as unknown as {
                executeTypeScriptInit: (
                    data: unknown,
                    currentTime?: string,
                    utcOffset?: number
                ) => Promise<{ state: object }>
            },
            'executeTypeScriptInit'
        ).mockResolvedValue({
            state: {
                '$class': 'io.clause.latedeliveryandpenalty@0.1.0.LateDeliveryAndPenaltyState',
                count: 0,
            },
        });

        await invoke(processor);

        processor.llmConfig = undefined;

        expect(nativeInit).not.toHaveBeenCalled();

        const result = await processor.init(DATA);

        expect(nativeInit).toHaveBeenCalledTimes(1);
        expect(nativeInit).toHaveBeenCalledWith(
            DATA,
            undefined,
            undefined
        );


        expect(result.state).toEqual(
            expect.objectContaining({ count: 0 })
        );

        expect(sdk.complete).toHaveBeenCalledTimes(1);

        const replacement = createConfig();
        replacement.provider.model = 'model-b';

        processor.llmConfig = replacement;

        await invoke(processor);

        expect(nativeInit).toHaveBeenCalledTimes(1);

        expect(sdk.complete).toHaveBeenLastCalledWith(
            expect.objectContaining({ model: 'model-b' })
        );
    });

    test('does not rebuild the client after an unchanged nested configuration', async () => {
        const { processor, config, sdk } = setup();

        config.provider.clientOptions = {
            defaultHeaders: {
                'x-test-header': 'unchanged',
            },
        };

        await invoke(processor);

        config.provider.clientOptions = {
            defaultHeaders: {
                'x-test-header': 'unchanged',
            },
        };

        await invoke(processor);

        expect(sdk.constructed).toHaveBeenCalledTimes(1);
    });

    function successfulResponse(count: number) {
        return {
            choices: [{
                message: {
                    content: JSON.stringify({
                        state: {
                            '$class': 'io.clause.latedeliveryandpenalty@0.1.0.LateDeliveryAndPenaltyState',
                            count,
                        },
                    }),
                },
            }],
        };
    }

    function createSuccessfulSDK() {
        const constructed = jest.fn();
        const complete = jest.fn(
            async () => successfulResponse(1)
        );

        class FakeOpenAI {
            chat = {
                completions: {
                    create: complete,
                },
            };

            constructor(options: unknown) {
                constructed(options);
            }
        }

        const loader = jest.fn(async () => ({
            default: FakeOpenAI,
        }));

        return { constructed, complete, loader };
    }

    test('returns successful state after a configuration update', async () => {
        const config = createConfig();
        const sdk = createSuccessfulSDK();

        const processor = new TemplateArchiveProcessor(
            template,
            config,
            { openai: sdk.loader }
        );

        const first = await processor.init(DATA);

        expect(first.state).toEqual(
            expect.objectContaining({ count: 1 })
        );

        config.provider.model = 'model-b';

        sdk.complete.mockResolvedValueOnce(
            successfulResponse(2)
        );

        const second = await processor.init(DATA);

        expect(second.state).toEqual(
            expect.objectContaining({ count: 2 })
        );

        expect(sdk.complete).toHaveBeenLastCalledWith(
            expect.objectContaining({ model: 'model-b' })
        );

        expect(sdk.constructed).toHaveBeenCalledTimes(2);
    });

    test('isolates an in-flight execution from a configuration update', async () => {
        const config = createConfig();
        const sdk = createSuccessfulSDK();

        let notifyStarted!: () => void;
        let releaseFirst!: () => void;

        const started = new Promise<void>(resolve => {
            notifyStarted = resolve;
        });

        const release = new Promise<void>(resolve => {
            releaseFirst = resolve;
        });

        sdk.complete.mockImplementationOnce(async () => {
            notifyStarted();
            await release;
            return successfulResponse(1);
        });

        const processor = new TemplateArchiveProcessor(
            template,
            config,
            { openai: sdk.loader }
        );

        const firstExecution = processor.init(DATA);

        // Attach a rejection handler while waiting for the mock.
        const firstFailure = firstExecution.then(
            () => {
                throw new Error('First execution completed before release');
            },
            error => {
                throw error;
            }
        );

        try {
            await Promise.race([started, firstFailure]);

            config.provider.model = 'model-b';
            config.provider.apiKey = 'test-key-b';

            sdk.complete.mockResolvedValueOnce(
                successfulResponse(2)
            );

            const second = await processor.init(DATA);

            expect(second.state).toEqual(
                expect.objectContaining({ count: 2 })
            );

            expect(sdk.complete).toHaveBeenNthCalledWith(
                1,
                expect.objectContaining({ model: 'model-a' })
            );

            expect(sdk.complete).toHaveBeenNthCalledWith(
                2,
                expect.objectContaining({ model: 'model-b' })
            );

            expect(sdk.constructed).toHaveBeenCalledTimes(2);
        } finally {
            releaseFirst();
        }

        const first = await firstExecution;

        expect(first.state).toEqual(
            expect.objectContaining({ count: 1 })
        );

        await processor.init(DATA);

        expect(sdk.constructed).toHaveBeenCalledTimes(2);

        expect(sdk.complete).toHaveBeenLastCalledWith(
            expect.objectContaining({ model: 'model-b' })
        );
    });

    test('shares a client across concurrent unchanged executions', async () => {
        const config = createConfig();
        const sdk = createSuccessfulSDK();

        const processor = new TemplateArchiveProcessor(
            template,
            config,
            { openai: sdk.loader }
        );

        const results = await Promise.all([
            processor.init(DATA),
            processor.init(DATA),
            processor.init(DATA),
        ]);

        expect(results).toHaveLength(3);

        for (const result of results) {
            expect(result.state).toEqual(
                expect.objectContaining({ count: 1 })
            );
        }

        expect(sdk.loader).toHaveBeenCalledTimes(1);
        expect(sdk.constructed).toHaveBeenCalledTimes(1);
        expect(sdk.complete).toHaveBeenCalledTimes(3);
    });

    test('isolates the cache baseline from SDK mutations', async () => {
        const { processor, config, sdk } = setup();

        const headers = { 'x-test-header': 'original' };

        config.provider.clientOptions = {
            defaultHeaders: headers,
        };

        sdk.constructed.mockImplementationOnce(
            (options: { defaultHeaders: Record<string, string> }) => {
                options.defaultHeaders['x-test-header'] = 'sdk-mutated';
            }
        );

        await invoke(processor);

        expect(headers['x-test-header']).toBe('original');

        await invoke(processor);

        expect(sdk.constructed).toHaveBeenCalledTimes(1);

        headers['x-test-header'] = 'updated';

        await invoke(processor);

        expect(sdk.constructed).toHaveBeenCalledTimes(2);

        expect(sdk.constructed).toHaveBeenLastCalledWith(
            expect.objectContaining({
                defaultHeaders: {
                    'x-test-header': 'updated',
                },
            })
        );
    });

    test('detects a change from distinct to shared option references', async () => {
        const { processor, config, sdk } = setup();

        config.provider.clientOptions = {
            first: { value: 1 },
            second: { value: 1 },
        };

        await invoke(processor);

        const shared = { value: 1 };

        config.provider.clientOptions = {
            first: shared,
            second: shared,
        };

        await invoke(processor);

        expect(sdk.constructed).toHaveBeenCalledTimes(2);

        const options = sdk.constructed.mock.calls[1][0];

        expect(options.first).toBe(options.second);

        await invoke(processor);

        expect(sdk.constructed).toHaveBeenCalledTimes(2);
    });

    test('detects a change from shared to distinct option references', async () => {
        const { processor, config, sdk } = setup();

        const shared = { value: 1 };

        config.provider.clientOptions = {
            first: shared,
            second: shared,
        };

        await invoke(processor);

        config.provider.clientOptions = {
            first: { value: 1 },
            second: { value: 1 },
        };

        await invoke(processor);

        expect(sdk.constructed).toHaveBeenCalledTimes(2);

        const options = sdk.constructed.mock.calls[1][0];

        expect(options.first).not.toBe(options.second);

        await invoke(processor);

        expect(sdk.constructed).toHaveBeenCalledTimes(2);
    });

    test('handles cyclic plain configuration containers', async () => {
        const { processor, config, sdk } = setup();

        const cyclic: {
            value: number;
            self?: unknown;
        } = { value: 1 };

        cyclic.self = cyclic;

        config.provider.clientOptions = {
            customOption: cyclic,
        };

        await invoke(processor);
        await invoke(processor);

        expect(sdk.constructed).toHaveBeenCalledTimes(1);

        const first = sdk.constructed.mock.calls[0][0].customOption;

        expect(first.self).toBe(first);
        expect(first).not.toBe(cyclic);

        cyclic.value = 2;

        await invoke(processor);

        expect(sdk.constructed).toHaveBeenCalledTimes(2);

        const second = sdk.constructed.mock.calls[1][0].customOption;

        expect(second.value).toBe(2);
        expect(second.self).toBe(second);
        expect(first.value).toBe(1);
    });

    test('recovers after an invalid replacement configuration', async () => {
        const { processor, config, sdk } = setup();

        await invoke(processor);

        config.provider.apiKey = '';

        await expect(processor.init(DATA)).rejects.toThrow(
            'Missing apiKey for OpenAI provider'
        );

        expect(sdk.constructed).toHaveBeenCalledTimes(1);

        config.provider.apiKey = 'test-key-b';
        config.provider.model = 'model-b';

        await invoke(processor);

        expect(sdk.constructed).toHaveBeenCalledTimes(2);

        expect(sdk.constructed).toHaveBeenLastCalledWith(
            expect.objectContaining({
                apiKey: 'test-key-b',
            })
        );

        expect(sdk.complete).toHaveBeenLastCalledWith(
            expect.objectContaining({
                model: 'model-b',
            })
        );
    });
});
