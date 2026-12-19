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

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { Template } from '@accordproject/cicero-core';
import { TemplateArchiveProcessor } from '../src/TemplateArchiveProcessor';
import { LLMExecutor } from '../src/llm';
import type { LLMExecutorConfig } from '../src/llm';

/*
 * Model validation of LLM output (#219). LLMExecutor only checks the shape of a response;
 * TemplateArchiveProcessor validates it against the template's Concerto model. The OpenAI
 * SDK is stubbed through the injected loader, so no network access or API key is needed.
 */

const TEMPLATE_DIR = 'test/archives/latedeliveryandpenalty-typescript';
const STATELESS_TEMPLATE_DIR = 'test/archives/no-logic-template';

const NS = 'io.clause.latedeliveryandpenalty@0.1.0';
const STATE = `${NS}.LateDeliveryAndPenaltyState`;
const RESPONSE = `${NS}.LateDeliveryAndPenaltyResponse`;
const EVENT = `${NS}.LateDeliveryAndPenaltyEvent`;
const OBLIGATION = `${NS}.PenaltyObligation`;

const CONTRACT_ID = 'c88e5ed7-c3e0-4249-a99c-ce9278684ac8';
const TIMESTAMP = '2017-10-07T16:38:01.412Z';

const TEMPLATE_FIELDS = {
    $class: `${NS}.TemplateModel`,
    $identifier: CONTRACT_ID,
    forceMajeure: true,
    penaltyDuration: { $class: 'org.accordproject.time@0.3.0.Duration', amount: 2, unit: 'days' },
    penaltyPercentage: 10.5,
    capPercentage: 55,
    termination: { $class: 'org.accordproject.time@0.3.0.Duration', amount: 15, unit: 'days' },
    fractionalPart: 'days',
};

/** Template data whose model extends Clause, as in the archive. */
const DATA = { ...TEMPLATE_FIELDS, clauseId: CONTRACT_ID };

/** Template data whose model extends Contract (see {@link loadObligationTemplate}). */
const CONTRACT_DATA = { ...TEMPLATE_FIELDS, contractId: CONTRACT_ID };

const STATELESS_DATA = {
    $class: 'org.example@0.0.1.TemplateModel',
    name: 'Acme',
    clauseId: CONTRACT_ID,
    $identifier: CONTRACT_ID,
};

const REQUEST = {
    $class: `${NS}.LateDeliveryAndPenaltyRequest`,
    forceMajeure: false,
    agreedDelivery: TIMESTAMP,
    goodsValue: 100,
    $timestamp: TIMESTAMP,
};

const PRIOR_STATE = { $class: STATE, $identifier: CONTRACT_ID, count: 0 };

const VALID_INIT_ANSWER = { state: { $class: STATE, count: 0 } };

const VALID_TRIGGER_ANSWER = {
    result: { $class: RESPONSE, penalty: 2625, buyerMayTerminate: false },
    state: { $class: STATE, count: 1 },
    events: [{ $class: EVENT, penaltyCalculated: true }],
};

/** A result whose `penalty` is a string, although the model declares a Double. */
const MISTYPED_RESULT = { $class: RESPONSE, penalty: '2625', buyerMayTerminate: false };

/** An Obligation event, as an LLM might emit it, without the required `contract`. */
const OBLIGATION_EVENT = { $class: OBLIGATION, $identifier: 'obligation-1', amount: 2625 };

/** Model source declaring {@link OBLIGATION}. */
const OBLIGATION_MODEL = `
import org.accordproject.runtime@0.2.0.Obligation from https://models.accordproject.org/accordproject/runtime@0.2.0.cto

event PenaltyObligation extends Obligation {
  o Double amount
}
`;

const LLM_CONFIG: LLMExecutorConfig = {
    mode: 'force',
    provider: { provider: 'openai', apiKey: 'unused', model: 'unused', retries: 0 },
};

/**
 * Builds a trigger answer from {@link VALID_TRIGGER_ANSWER} with some parts replaced.
 * @param overrides - the parts to replace
 * @returns the trigger answer
 */
function triggerAnswer(overrides: object): object {
    return { ...VALID_TRIGGER_ANSWER, ...overrides };
}

/**
 * Builds a stand-in for the `openai` module whose client answers each chat completion
 * with the next of `answers`, serialized as JSON.
 * @param answers - the parsed LLM answers to return, in order
 * @returns the SDK loaders to inject
 */
function stubbedLLM(answers: unknown[]) {
    const queue = [...answers];
    class FakeOpenAI {
        chat = {
            completions: {
                create: async () => {
                    if (queue.length === 0) throw new Error('The stubbed LLM has no answer left');
                    return { choices: [{ message: { content: JSON.stringify(queue.shift()) } }] };
                },
            },
        };
    }
    return { openai: async () => ({ default: FakeOpenAI }) };
}

/**
 * Creates a processor that always takes the LLM path, answered by a stubbed LLM.
 * @param template - the template to execute
 * @param answer - the parsed LLM answer to return
 * @returns the processor
 */
function llmProcessor(template: Template, answer: unknown): TemplateArchiveProcessor {
    return new TemplateArchiveProcessor(template, LLM_CONFIG, stubbedLLM([answer]));
}

const tempDirs: string[] = [];

/**
 * Copies the late-delivery archive to a temporary directory, adds {@link OBLIGATION_MODEL}
 * to its model and, optionally, makes the data model a Contract.
 * @param asContract - whether `TemplateModel` should extend Contract instead of Clause
 * @returns the loaded template
 */
async function loadObligationTemplate(asContract: boolean): Promise<Template> {
    const root = mkdtempSync(path.join(os.tmpdir(), 'template-engine-llm-'));
    tempDirs.push(root);
    const dir = path.join(root, 'template');
    cpSync(TEMPLATE_DIR, dir, { recursive: true });

    const modelFile = path.join(dir, 'model', 'model.cto');
    let model = replaceOnce(readFileSync(modelFile, 'utf-8'),
        /(import org\.accordproject\.runtime[^\n]*\n)/, `$1${OBLIGATION_MODEL}`);
    if (asContract) {
        model = replaceOnce(model, 'contract@0.2.0.Clause from', 'contract@0.2.0.Contract from');
        model = replaceOnce(model, 'asset TemplateModel extends Clause', 'asset TemplateModel extends Contract');
    }
    writeFileSync(modelFile, model);

    return Template.fromDirectory(dir, { offline: true });
}

/**
 * Replaces `pattern` in `source`, failing loudly if it is not found, so a change to the
 * archive's model can't silently turn these fixtures into something else.
 * @param source - the text to edit
 * @param pattern - what to replace
 * @param replacement - the replacement
 * @returns the edited text
 */
function replaceOnce(source: string, pattern: string | RegExp, replacement: string): string {
    const edited = source.replace(pattern, replacement);
    if (edited === source) throw new Error(`Fixture edit did not apply: ${pattern}`);
    return edited;
}

const HIERARCHY_ERROR = (role: string) => new RegExp(`must be, or extend, the runtime ${role} type`);

const INVALID_INIT_ANSWERS: [string, object, RegExp][] = [
    ['a state field with the wrong type', { state: { $class: STATE, count: '0' } }, /count/],
    ['a state field the model does not declare', { state: { $class: STATE, count: 0, exhausted: false } }, /exhausted/],
    ['a state $class the model does not declare', { state: { $class: `${NS}.InventedState`, count: 0 } }, /InventedState/],
    ['a state whose type is not a runtime State', { state: { $class: EVENT, penaltyCalculated: true } }, HIERARCHY_ERROR('state')],
];

const INVALID_TRIGGER_ANSWERS: [string, object, RegExp][] = [
    ['the corrupted answer from #219', {
        result: { $class: RESPONSE, penalty: '5250.00', buyerMayTerminate: false },
        state: { $class: STATE, count: '1', exhausted: false },
        events: [],
        inventedNote: 'the LLM made this field up',
    }, /exhausted/],
    ['a result field with the wrong type', triggerAnswer({ result: MISTYPED_RESULT }), /penalty/],
    ['a result missing a required field', triggerAnswer({ result: { $class: RESPONSE, penalty: 2625 } }), /buyerMayTerminate/],
    ['a result whose type is not a runtime Response', triggerAnswer({ result: { $class: EVENT, penaltyCalculated: true } }), HIERARCHY_ERROR('response')],
    ['a state field with the wrong type', triggerAnswer({ state: { $class: STATE, count: '2' } }), /count/],
    ['an event field the model does not declare', triggerAnswer({ events: [{ $class: EVENT, penaltyCalculated: true, inventedNote: 'x' }] }), /inventedNote/],
];

let template: Template;
let statelessTemplate: Template;
let contractTemplate: Template;
let clauseTemplate: Template;

beforeAll(async () => {
    [template, statelessTemplate, contractTemplate, clauseTemplate] = await Promise.all([
        Template.fromDirectory(TEMPLATE_DIR, { offline: true }),
        Template.fromDirectory(STATELESS_TEMPLATE_DIR, { offline: true }),
        loadObligationTemplate(true),
        loadObligationTemplate(false),
    ]);
});

afterAll(() => tempDirs.forEach(dir => rmSync(dir, { recursive: true, force: true })));

describe('TemplateArchiveProcessor - LLM output validation', () => {
    describe('init', () => {
        test('accepts a state that matches the model', async () => {
            const { state } = await llmProcessor(template, VALID_INIT_ANSWER).init(DATA);

            expect(state).toEqual({ $class: STATE, $identifier: CONTRACT_ID, count: 0 });
        });

        test.each(INVALID_INIT_ANSWERS)('rejects %s', async (_label, answer, error) => {
            await expect(llmProcessor(template, answer).init(DATA)).rejects.toThrow(error);
        });

        test('accepts the empty placeholder state of a stateless template', async () => {
            await expect(llmProcessor(statelessTemplate, { state: {} }).init(STATELESS_DATA)).resolves.toEqual({ state: {} });
        });

        test('rejects a non-empty state of a stateless template that is not a runtime State', async () => {
            await expect(llmProcessor(statelessTemplate, { state: STATELESS_DATA }).init(STATELESS_DATA))
                .rejects.toThrow(HIERARCHY_ERROR('state'));
        });
    });

    describe('trigger', () => {
        test('accepts a response that matches the model', async () => {
            const output = await llmProcessor(template, VALID_TRIGGER_ANSWER).trigger(DATA, REQUEST, PRIOR_STATE);

            expect(output).toEqual({
                result: { $class: RESPONSE, $timestamp: TIMESTAMP, penalty: 2625, buyerMayTerminate: false },
                state: { $class: STATE, $identifier: CONTRACT_ID, count: 1 },
                events: [{ $class: EVENT, $timestamp: TIMESTAMP, penaltyCalculated: true }],
            });
        });

        test.each(INVALID_TRIGGER_ANSWERS)('rejects %s', async (_label, answer, error) => {
            await expect(llmProcessor(template, answer).trigger(DATA, REQUEST, PRIOR_STATE)).rejects.toThrow(error);
        });
    });

    describe('Obligation events', () => {
        test('fills in a missing contract back-reference before validating', async () => {
            const processor = llmProcessor(contractTemplate, triggerAnswer({ events: [OBLIGATION_EVENT] }));

            const output = await processor.trigger(CONTRACT_DATA, REQUEST, PRIOR_STATE);

            expect(output.events).toEqual([expect.objectContaining({ $class: OBLIGATION, contract: CONTRACT_ID })]);
        });

        test('keeps a contract back-reference the LLM set', async () => {
            const event = { ...OBLIGATION_EVENT, contract: 'another-contract' };
            const processor = llmProcessor(contractTemplate, triggerAnswer({ events: [event] }));

            const output = await processor.trigger(CONTRACT_DATA, REQUEST, PRIOR_STATE);

            expect(output.events).toEqual([expect.objectContaining({ contract: 'another-contract' })]);
        });

        test('rejects the event when the data model is not a Contract', async () => {
            const processor = llmProcessor(clauseTemplate, triggerAnswer({ events: [OBLIGATION_EVENT] }));

            await expect(processor.trigger(DATA, REQUEST, PRIOR_STATE)).rejects.toThrow(/back-reference/);
        });
    });
});

describe('LLMExecutor used directly', () => {
    test('checks only the shape, so an answer that violates the model is returned as is', async () => {
        const executor = new LLMExecutor(template, LLM_CONFIG, stubbedLLM([triggerAnswer({ result: MISTYPED_RESULT })]));

        const output = await executor.trigger(DATA, REQUEST, PRIOR_STATE);

        expect(output.result).toMatchObject({ penalty: '2625' });
    });
});
