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
import { LLMExecutor } from '../src/llm/LLMExecutor';

// A stateless executor whose "LLM" always replies with the given text
function executorReplying(content: string): LLMExecutor {
    return Object.assign(Object.create(LLMExecutor.prototype), {
        config: { provider: { retries: 0 } },
        stateless: true,
        template: {},
        roots: {},
        triggerSchema: {},
        reasoner: { complete: async () => ({ content }) },
    });
}

describe('LLMExecutor.trigger response parsing', () => {
    const reply = JSON.stringify({ result: { penalty: 10 }, events: [] });

    test('accepts JSON wrapped in a Markdown code fence', async () => {
        const executor = executorReplying('```json\n' + reply + '\n```');
        const response = await executor.trigger({}, {});
        expect(response.result).toMatchObject({ penalty: 10 });
    });

    test('rejects a reply that is not JSON', async () => {
        const executor = executorReplying('Sorry, I cannot help with that.');
        await expect(executor.trigger({}, {})).rejects.toThrow('LLM did not return valid JSON');
    });

    test('rejects a reply without a result', async () => {
        const executor = executorReplying(JSON.stringify({ events: [] }));
        await expect(executor.trigger({}, {})).rejects.toThrow('missing result');
    });
});
