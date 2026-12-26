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

import {
    getProviderCapabilities,
    isLLMConfigured,
    PROVIDER_CAPABILITIES,
} from '../src/llm/LLMConfig';

const supportedProviders = [
    'groq',
    'openai',
    'anthropic',
    'google',
    'mistral',
    'openrouter',
    'ollama',
    'openai-compatible',
] as const;

const unsupportedProviders = [
    'unknown-provider',
    'constructor',
    'toString',
    '__proto__',
    'hasOwnProperty',
];

describe('LLM provider configuration helpers', () => {
    test.each(supportedProviders)(
        'preserves configuration and capabilities for %s',
        (provider) => {
            expect(isLLMConfigured({
                provider,
                model: 'test-model',
                apiKey: 'test-key',
                customEndpoint: 'http://localhost:1/v1',
            })).toBe(true);

            expect(getProviderCapabilities(provider)).toEqual(
                PROVIDER_CAPABILITIES[provider]
            );
        }
    );

    test('accepts Ollama without an API key', () => {
        expect(isLLMConfigured({
            provider: 'ollama',
            model: 'test-model',
        })).toBe(true);
    });

    test('rejects OpenAI without an API key', () => {
        expect(isLLMConfigured({
            provider: 'openai',
            model: 'test-model',
        })).toBe(false);
    });

    test('rejects custom provider without an endpoint', () => {
        expect(isLLMConfigured({
            provider: 'openai-compatible',
            model: 'test-model',
            apiKey: 'test-key',
        })).toBe(false);
    });

    test('rejects configuration without a model', () => {
        expect(isLLMConfigured({
            provider: 'openai',
            apiKey: 'test-key',
        })).toBe(false);
    });

    test('rejects missing configuration', () => {
        expect(isLLMConfigured(undefined)).toBe(false);
    });

    test.each(unsupportedProviders)(
        'rejects unsupported provider %s',
        (provider) => {
            expect(isLLMConfigured({
                provider,
                model: 'test-model',
                apiKey: 'test-key',
            })).toBe(false);
        }
    );

    test.each(unsupportedProviders)(
        'returns default capabilities for %s',
        (provider) => {
            expect(getProviderCapabilities(provider)).toEqual({
                effort: null,
                temperature: false,
                thinking: false,
                structuredOutput: false,
            });
        }
    );
});
