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

import { Template } from '@accordproject/cicero-core';
import { LLMExecutor } from '../src/llm';
import type { LLMExecutorConfig, LLMProviderConfig, SdkLoaders } from '../src/llm';

jest.setTimeout(60000);

const STATEFUL_ARCHIVE = 'test/archives/latedeliveryandpenalty-typescript';
const STATELESS_ARCHIVE = 'test/archives/inherited-init';

const STATE_FQN = 'io.clause.latedeliveryandpenalty@0.1.0.LateDeliveryAndPenaltyState';
const RESPONSE_FQN = 'io.clause.latedeliveryandpenalty@0.1.0.LateDeliveryAndPenaltyResponse';
const EVENT_FQN = 'io.clause.latedeliveryandpenalty@0.1.0.LateDeliveryAndPenaltyEvent';
const GREETING_REQUEST_FQN = 'org.example@0.0.1.GreetingRequest';
const GREETING_RESPONSE_FQN = 'org.example@0.0.1.GreetingResponse';

const INIT_TIMESTAMP = '2026-01-01T00:00:00.000Z';
const TRIGGER_TIMESTAMP = '2026-01-02T00:00:00.000Z';

const STATEFUL_DATA = { clauseId: 'clause-1' };
const STATEFUL_REQUEST = {
    $class: 'io.clause.latedeliveryandpenalty@0.1.0.LateDeliveryAndPenaltyRequest',
    forceMajeure: false,
    agreedDelivery: '2018-01-01T00:00:00Z',
    goodsValue: 100,
};
const STATEFUL_INIT = {
    state: { $class: STATE_FQN, count: 0 },
};
const STATEFUL_TRIGGER = {
    result: { $class: RESPONSE_FQN, penalty: 0, buyerMayTerminate: false },
    events: [{ $class: EVENT_FQN, penaltyCalculated: true }],
    state: { $class: STATE_FQN, count: 1 },
};

const STATELESS_DATA = { name: 'World' };
const STATELESS_REQUEST = {
    $class: GREETING_REQUEST_FQN,
    greeting: 'hello',
};
const STATELESS_INIT = { state: {} };
const STATELESS_TRIGGER = {
    result: { $class: GREETING_RESPONSE_FQN, message: 'Hello World' },
    events: [],
};

const STATEFUL_INIT_ENVELOPE =
    'Return only a JSON object of the form {"state": <state matching context.schema.state>}.';
const STATEFUL_TRIGGER_ENVELOPE =
    'Return only a JSON object of the form {"result": <response matching context.schema.response>, "events": [<events matching context.schema.events>], "state": <updated state matching context.schema.state>}.';
const STATELESS_INIT_ENVELOPE = 'Return only the JSON object {"state": {}}.';
const STATELESS_TRIGGER_ENVELOPE =
    'Return only a JSON object of the form {"result": <response matching context.schema.response>, "events": [<events matching context.schema.events>]}.';

type ProviderId = 'openai' | 'groq' | 'anthropic' | 'google' | 'ollama';

const PROVIDERS: ProviderId[] = ['openai', 'groq', 'anthropic', 'google', 'ollama'];
const SCHEMA_LESS_SETTINGS: Array<[string, boolean | undefined]> = [
    ['false', false],
    ['omitted', undefined],
];

interface WireRecorder {
    provider: ProviderId;
    payloads: any[];
    queue: string[];
    sdkLoaders: SdkLoaders;
}

let statefulTemplate: Template;
let statelessTemplate: Template;

beforeAll(async () => {
    statefulTemplate = await Template.fromDirectory(STATEFUL_ARCHIVE, { offline: true });
    statelessTemplate = await Template.fromDirectory(STATELESS_ARCHIVE, { offline: true });
});

/**
 * Builds a fake provider SDK that records every request payload and answers from
 * a queue of canned assistant replies.
 */
function createRecorder(provider: ProviderId): WireRecorder {
    const payloads: any[] = [];
    const queue: string[] = [];
    const reply = () => {
        const next = queue.shift();
        if (next === undefined) throw new Error('No queued fake response');
        return next;
    };

    if (provider === 'anthropic') {
        class FakeAnthropic {
            messages = {
                create: async (params: any) => {
                    payloads.push(params);
                    return { content: [{ type: 'text', text: reply() }] };
                },
            };
        }
        return {
            provider,
            payloads,
            queue,
            sdkLoaders: { anthropic: async () => ({ default: FakeAnthropic }) },
        };
    }

    if (provider === 'google') {
        class FakeGoogleGenAI {
            models = {
                generateContent: async (args: any) => {
                    payloads.push(args);
                    return { text: reply() };
                },
            };
        }
        return {
            provider,
            payloads,
            queue,
            sdkLoaders: { google: async () => ({ GoogleGenAI: FakeGoogleGenAI }) },
        };
    }

    class FakeChatClient {
        chat = {
            completions: {
                create: async (options: any) => {
                    payloads.push(options);
                    return { choices: [{ message: { content: reply() } }] };
                },
            },
        };
    }
    return {
        provider,
        payloads,
        queue,
        sdkLoaders: { [provider]: async () => ({ default: FakeChatClient }) } as SdkLoaders,
    };
}

function executorConfig(
    provider: ProviderId,
    structured: boolean | undefined
): LLMExecutorConfig {
    const providerConfig: any = {
        provider,
        apiKey: 'test-key',
        model: 'test-model',
    };
    if (structured !== undefined) {
        providerConfig.isStructuredOutputSupported = structured;
    }
    return { mode: 'force', provider: providerConfig as LLMProviderConfig };
}

function wireFormat(provider: ProviderId, payload: any): any {
    switch (provider) {
        case 'openai':
        case 'groq':
        case 'ollama':
            return payload.response_format;
        case 'anthropic':
            return payload.output_config?.format;
        case 'google':
            return payload.config?.responseJsonSchema;
    }
}

function wireSchema(provider: ProviderId, payload: any): any {
    switch (provider) {
        case 'openai':
        case 'groq':
        case 'ollama':
            return payload.response_format?.json_schema?.schema;
        case 'anthropic':
            return payload.output_config?.format?.schema;
        case 'google':
            return payload.config?.responseJsonSchema;
    }
}

function prompts(provider: ProviderId, payload: any): { system: string; user: string } {
    switch (provider) {
        case 'anthropic':
            return { system: payload.system, user: payload.messages[0].content };
        case 'google':
            return {
                system: payload.config.systemInstruction,
                user: payload.contents[0].parts[0].text,
            };
        default:
            return {
                system: payload.messages[0].content,
                user: payload.messages[1].content,
            };
    }
}

function expectNoWireSchema(provider: ProviderId, payload: any) {
    switch (provider) {
        case 'google':
            expect(payload.config.responseJsonSchema).toBeUndefined();
            expect(payload.config.responseMimeType).toBeUndefined();
            break;
        case 'anthropic':
            expect(payload.output_config?.format).toBeUndefined();
            break;
        default:
            expect(payload.response_format).toBeUndefined();
    }
}

function expectFullWireSchema(provider: ProviderId, payload: any) {
    const schema = wireSchema(provider, payload);
    expect(schema).toBeDefined();
    expect(schema.additionalProperties).toBe(false);

    const format = wireFormat(provider, payload);
    if (provider === 'openai' || provider === 'ollama') {
        expect(format.json_schema.strict).toBe(false);
    } else if (provider === 'groq') {
        expect(format.json_schema.strict).toBe(true);
    } else if (provider === 'anthropic') {
        expect(format.type).toBe('json_schema');
    } else if (provider === 'google') {
        expect(payload.config.responseMimeType).toBe('application/json');
    }
}

async function runStatefulCycle(
    provider: ProviderId,
    structured: boolean | undefined,
    fencedTrigger = false
) {
    const recorder = createRecorder(provider);
    recorder.queue.push(
        JSON.stringify(STATEFUL_INIT),
        fencedTrigger
            ? '```json\n' + JSON.stringify(STATEFUL_TRIGGER, null, 2) + '\n```'
            : JSON.stringify(STATEFUL_TRIGGER)
    );
    const executor = new LLMExecutor(
        statefulTemplate,
        executorConfig(provider, structured),
        recorder.sdkLoaders
    );
    const initResult = await executor.init(STATEFUL_DATA, INIT_TIMESTAMP, 0);
    const triggerResult = await executor.trigger(
        STATEFUL_DATA,
        STATEFUL_REQUEST,
        initResult.state,
        TRIGGER_TIMESTAMP,
        0
    );
    return { recorder, initResult, triggerResult };
}

async function runStatelessCycle(provider: ProviderId, structured: boolean | undefined) {
    const recorder = createRecorder(provider);
    recorder.queue.push(JSON.stringify(STATELESS_INIT), JSON.stringify(STATELESS_TRIGGER));
    const executor = new LLMExecutor(
        statelessTemplate,
        executorConfig(provider, structured),
        recorder.sdkLoaders
    );
    const initResult = await executor.init(STATELESS_DATA, INIT_TIMESTAMP, 0);
    const triggerResult = await executor.trigger(
        STATELESS_DATA,
        STATELESS_REQUEST,
        initResult.state,
        TRIGGER_TIMESTAMP,
        0
    );
    return { recorder, initResult, triggerResult };
}

function expectStatefulResults(initResult: any, triggerResult: any) {
    expect(initResult.state).toMatchObject({
        $class: STATE_FQN,
        count: 0,
        $identifier: 'clause-1',
    });
    expect(triggerResult.result).toMatchObject({
        $class: RESPONSE_FQN,
        penalty: 0,
        buyerMayTerminate: false,
        $timestamp: TRIGGER_TIMESTAMP,
    });
    expect(triggerResult.state).toMatchObject({
        $class: STATE_FQN,
        count: 1,
        $identifier: 'clause-1',
    });
    expect(triggerResult.events).toEqual([
        { $class: EVENT_FQN, penaltyCalculated: true, $timestamp: TRIGGER_TIMESTAMP },
    ]);
}

function expectStatelessResults(initResult: any, triggerResult: any) {
    expect(initResult.state).toEqual({});
    expect(triggerResult.result).toMatchObject({
        $class: GREETING_RESPONSE_FQN,
        message: 'Hello World',
        $timestamp: TRIGGER_TIMESTAMP,
    });
    expect(triggerResult.events).toEqual([]);
}

describe.each(PROVIDERS)('provider %s', (provider) => {
    describe.each(SCHEMA_LESS_SETTINGS)('isStructuredOutputSupported %s', (_label, structured) => {
        test('stateful init and trigger send no wire schema and prompt the envelope', async () => {
            const { recorder, initResult, triggerResult } = await runStatefulCycle(
                provider,
                structured
            );

            expect(recorder.payloads).toHaveLength(2);
            for (const payload of recorder.payloads) {
                expectNoWireSchema(provider, payload);
            }

            const initPrompt = prompts(provider, recorder.payloads[0]);
            const triggerPrompt = prompts(provider, recorder.payloads[1]);
            expect(initPrompt.system).toContain(STATEFUL_INIT_ENVELOPE);
            expect(triggerPrompt.system).toContain(STATEFUL_TRIGGER_ENVELOPE);

            const initUser = JSON.parse(initPrompt.user);
            const triggerUser = JSON.parse(triggerPrompt.user);
            expect(initUser.operation).toBe('init');
            expect(triggerUser.operation).toBe('trigger');
            expect(triggerUser.priorState).toBeDefined();
            expect(initUser.context.schema).toBeDefined();
            expect(initUser.context.schema.state).toBeDefined();
            expect(JSON.stringify(initUser.context.schema.state)).toContain(STATE_FQN);
            expect(JSON.stringify(initUser.context.schema.response)).toContain(RESPONSE_FQN);
            expect(triggerUser.context.schema).toEqual(initUser.context.schema);

            expectStatefulResults(initResult, triggerResult);
        });

        test('stateless init and trigger send no wire schema and prompt the envelope', async () => {
            const { recorder, initResult, triggerResult } = await runStatelessCycle(
                provider,
                structured
            );

            expect(recorder.payloads).toHaveLength(2);
            for (const payload of recorder.payloads) {
                expectNoWireSchema(provider, payload);
            }

            const initPrompt = prompts(provider, recorder.payloads[0]);
            const triggerPrompt = prompts(provider, recorder.payloads[1]);
            expect(initPrompt.system).toContain(STATELESS_INIT_ENVELOPE);
            expect(triggerPrompt.system).toContain(STATELESS_TRIGGER_ENVELOPE);

            const initUser = JSON.parse(initPrompt.user);
            const triggerUser = JSON.parse(triggerPrompt.user);
            expect(initUser.operation).toBe('init');
            expect(triggerUser.operation).toBe('trigger');
            expect(initUser.context.schema.state).toBeNull();
            expect(initUser.context.schema.events).toBeNull();
            expect(JSON.stringify(initUser.context.schema.request)).toContain(
                GREETING_REQUEST_FQN
            );
            expect(JSON.stringify(initUser.context.schema.response)).toContain(
                GREETING_RESPONSE_FQN
            );
            expect(triggerUser.context.schema).toEqual(initUser.context.schema);

            expectStatelessResults(initResult, triggerResult);
        });
    });

    test('accepts a fenced JSON trigger response on the schema-less path', async () => {
        const { recorder, initResult, triggerResult } = await runStatefulCycle(
            provider,
            false,
            true
        );

        for (const payload of recorder.payloads) {
            expectNoWireSchema(provider, payload);
        }
        expectStatefulResults(initResult, triggerResult);
    });

    test('full-schema control keeps the stateful wire schemas and omits prompt schema', async () => {
        const { recorder, initResult, triggerResult } = await runStatefulCycle(provider, true);

        expect(recorder.payloads).toHaveLength(2);
        for (const payload of recorder.payloads) {
            expectFullWireSchema(provider, payload);
        }

        const initWire = wireSchema(provider, recorder.payloads[0]);
        const triggerWire = wireSchema(provider, recorder.payloads[1]);
        expect(initWire.required).toEqual(['state']);
        expect(initWire.properties.state).toBeDefined();
        expect(JSON.stringify(initWire.properties.state)).toContain(STATE_FQN);
        expect(triggerWire.required).toEqual(['result', 'events', 'state']);
        expect(triggerWire.properties.state).toBeDefined();
        expect(JSON.stringify(triggerWire.properties.result)).toContain(RESPONSE_FQN);
        expect(JSON.stringify(triggerWire.properties.state)).toContain(STATE_FQN);

        const initPrompt = prompts(provider, recorder.payloads[0]);
        const triggerPrompt = prompts(provider, recorder.payloads[1]);
        expect(initPrompt.system).not.toContain('Return only');
        expect(triggerPrompt.system).not.toContain('Return only');
        expect(JSON.parse(initPrompt.user).context).not.toHaveProperty('schema');
        expect(JSON.parse(triggerPrompt.user).context).not.toHaveProperty('schema');

        expectStatefulResults(initResult, triggerResult);
    });

    test('full-schema control keeps the stateless wire schemas and omits prompt schema', async () => {
        const { recorder, initResult, triggerResult } = await runStatelessCycle(provider, true);

        expect(recorder.payloads).toHaveLength(2);
        for (const payload of recorder.payloads) {
            expectFullWireSchema(provider, payload);
        }

        const initWire = wireSchema(provider, recorder.payloads[0]);
        const triggerWire = wireSchema(provider, recorder.payloads[1]);
        expect(initWire.required).toEqual(['state']);
        expect(initWire.properties.state).toMatchObject({
            type: 'object',
            additionalProperties: false,
            properties: {},
        });
        expect(triggerWire.required).toEqual(['result', 'events']);
        expect(triggerWire.properties.state).toBeUndefined();
        expect(JSON.stringify(triggerWire.properties.result)).toContain(GREETING_RESPONSE_FQN);

        const initPrompt = prompts(provider, recorder.payloads[0]);
        const triggerPrompt = prompts(provider, recorder.payloads[1]);
        expect(initPrompt.system).not.toContain('Return only');
        expect(triggerPrompt.system).not.toContain('Return only');
        expect(JSON.parse(initPrompt.user).context).not.toHaveProperty('schema');
        expect(JSON.parse(triggerPrompt.user).context).not.toHaveProperty('schema');

        expectStatelessResults(initResult, triggerResult);
    });
});
