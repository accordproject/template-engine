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
import { LLMExecutor, OpenAIReasoner } from '../src/llm';

const TIME = '2026-12-16T00:00:00.000Z';

const STATELESS_DATA = {
    $class: 'org.example@0.0.1.TemplateModel',
    clauseId: 'test',
    $identifier: 'test',
    name: 'World',
};

const STATELESS_REQUEST = {
    $class: 'org.example@0.0.1.GreetingRequest',
    $timestamp: TIME,
    greeting: 'Hello',
};

const STATEFUL_DATA = {
    $class: 'io.clause.latedeliveryandpenalty@0.1.0.TemplateModel',
    forceMajeure: true,
    penaltyDuration: {
        $class: 'org.accordproject.time@0.3.0.Duration',
        amount: 2,
        unit: 'days',
    },
    penaltyPercentage: 10.5,
    capPercentage: 55,
    termination: {
        $class: 'org.accordproject.time@0.3.0.Duration',
        amount: 15,
        unit: 'days',
    },
    fractionalPart: 'days',
    clauseId: 'test',
    $identifier: 'test',
};

const STATEFUL_REQUEST = {
    $class: 'io.clause.latedeliveryandpenalty@0.1.0.LateDeliveryAndPenaltyRequest',
    forceMajeure: false,
    agreedDelivery: '2017-10-07T16:38:01.412Z',
    goodsValue: 100,
    $timestamp: TIME,
};

/**
 * Creates an executor with a mocked provider and captures its user prompts.
 * @param template - real template fixture
 * @param response - fake provider response
 * @returns executor, provider spy, and prompt reader
 */
function createExecutor(template: Template, response: object) {
    const complete = jest.spyOn(OpenAIReasoner.prototype, 'complete')
        .mockResolvedValue({ content: JSON.stringify(response) });
    const executor = new LLMExecutor(template, {
        mode: 'force',
        provider: {
            provider: 'openai',
            apiKey: 'test-key',
            model: 'test-model',
            retries: 0,
        },
    });

    /**
     * Reads the serialized user prompt from a recorded call.
     * @param index - zero-based call index
     * @returns parsed prompt
     */
    function getPrompt(index: number): Record<string, unknown> {
        const messages = complete.mock.calls[index][0];
        const userMessage = messages.find(message => message.role === 'user');
        if (!userMessage) {
            throw new Error('Expected a user prompt');
        }
        return JSON.parse(userMessage.content);
    }

    return { executor, complete, getPrompt };
}

describe('LLMExecutor prior state handling', () => {
    let stateless: Template;
    let stateful: Template;

    beforeAll(async () => {
        stateless = await Template.fromDirectory('test/archives/inherited-init', { offline: true });
        stateful = await Template.fromDirectory('test/archives/latedeliveryandpenalty-typescript', { offline: true });
        expect(stateless.isStateful()).toBe(false);
        expect(stateful.isStateful()).toBe(true);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    /** @returns mocked stateless executor */
    function statelessExecutor() {
        return createExecutor(stateless, {
            result: {
                $class: 'org.example@0.0.1.GreetingResponse',
                message: 'Hello World',
            },
            events: [],
        });
    }

    /** @returns mocked stateful executor */
    function statefulExecutor() {
        return createExecutor(stateful, {
            result: {
                $class: stateful.getResponseTypes()[0],
                penalty: 0,
            },
            state: {
                $class: stateful.getStateTypes()[0],
                count: 8,
            },
            events: [],
        });
    }

    test.each([
        ['non-empty', { previousCounter: 42 }],
        ['nested', { previous: { counter: 7 } }],
    ])('stateless templates ignore %s prior state', async (_label, suppliedState) => {
        const { executor, complete, getPrompt } = statelessExecutor();
        const originalState = JSON.stringify(suppliedState);
        await executor.trigger(STATELESS_DATA, STATELESS_REQUEST, undefined, TIME);
        await executor.trigger(STATELESS_DATA, STATELESS_REQUEST, suppliedState, TIME);
        expect(complete).toHaveBeenCalledTimes(2);
        expect(getPrompt(0).priorState).toEqual({});
        expect(getPrompt(1)).toEqual(getPrompt(0));
        expect(JSON.stringify(suppliedState)).toBe(originalState);
    });

    test('stateless templates preserve empty-state prompt behavior', async () => {
        const { executor, complete, getPrompt } = statelessExecutor();
        for (const priorState of [undefined, null, {}]) {
            await executor.trigger(STATELESS_DATA, STATELESS_REQUEST, priorState, TIME);
        }
        expect(complete).toHaveBeenCalledTimes(3);
        expect(getPrompt(0).priorState).toEqual({});
        expect(getPrompt(1)).toEqual(getPrompt(0));
        expect(getPrompt(2)).toEqual(getPrompt(0));
    });

    test('stateful templates preserve supplied prior state', async () => {
        const { executor, complete, getPrompt } = statefulExecutor();
        const priorState = {
            $class: stateful.getStateTypes()[0],
            $identifier: 'test-state',
            count: 7,
        };
        await executor.trigger(STATEFUL_DATA, STATEFUL_REQUEST, priorState, TIME);
        expect(complete).toHaveBeenCalledTimes(1);
        expect(getPrompt(0).priorState).toEqual(priorState);
    });

    test.each([
        ['undefined', undefined],
        ['null', null],
        ['empty', {}],
    ])('stateful templates reject %s prior state', async (_label, priorState) => {
        const { executor, complete } = statefulExecutor();
        await expect(executor.trigger(STATEFUL_DATA, STATEFUL_REQUEST, priorState, TIME))
            .rejects.toThrow('Stateful templates require priorState');
        expect(complete).not.toHaveBeenCalled();
    });
});
