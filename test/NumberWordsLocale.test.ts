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

import { ModelManager } from '@accordproject/concerto-core';
import { LOCALES } from 'to-words';
import { TemplateMarkTransformer } from '@accordproject/markdown-template';
import { TemplateMarkInterpreter } from '../src';

const MODEL = `namespace test@1.0.0
import org.accordproject.money@0.3.0.MonetaryAmount

@template
concept Data {
  o Integer count
  o Long total
  o Double price
  o MonetaryAmount fee
}`;

const MONEY = `namespace org.accordproject.money@0.3.0
concept MonetaryAmount {
  o Double doubleValue
  o String currencyCode
}`;

const DATA = {
    $class: 'test@1.0.0.Data',
    count: 1000000,
    total: 1000000,
    price: 1000000,
    fee: {
        $class: 'org.accordproject.money@0.3.0.MonetaryAmount',
        doubleValue: 1000000,
        currencyCode: 'USD',
    },
};

const SMALL = {
    $class: 'test@1.0.0.Data',
    count: 70,
    total: 95,
    price: 70,
    fee: {
        $class: 'org.accordproject.money@0.3.0.MonetaryAmount',
        doubleValue: 70,
        currencyCode: 'USD',
    },
};

function collectText(node: any): string {
    if (!node || typeof node !== 'object') {
        return '';
    }
    let text = typeof node.text === 'string' ? node.text : '';
    if (typeof node.value === 'string') {
        text += node.value;
    }
    if (Array.isArray(node.nodes)) {
        text += node.nodes.map(collectText).join('');
    }
    return text;
}

async function draft(variable: string, locale?: string, data: any = DATA): Promise<string> {
    const modelManager = new ModelManager();
    modelManager.addCTOModel(MONEY, 'money.cto', true);
    modelManager.addCTOModel(MODEL, 'model.cto');
    const template = `{{${variable} as "text"}}\n`;
    const templateMark = new TemplateMarkTransformer().fromMarkdownTemplate(
        { content: template },
        modelManager,
        'contract',
        { verbose: false }
    );
    const engine = new TemplateMarkInterpreter(modelManager, {});
    const options = locale ? { locale } : {};
    const result = await engine.generate(templateMark, data, options);
    return collectText(result).trim();
}

describe('number words locale', () => {
    test('defaults to Indian English when no locale is supplied', async () => {
        expect(await draft('count')).toBe('Ten Lakh');
        expect(await draft('total')).toBe('Ten Lakh');
        expect(await draft('price')).toBe('Ten Lakh');
        expect(await draft('fee')).toBe('Ten Lakh');
    });

    test('uses the locale of the generation options', async () => {
        expect(await draft('count', 'en-US')).toBe('One Million');
        expect(await draft('total', 'en-US')).toBe('One Million');
        expect(await draft('price', 'en-US')).toBe('One Million');
        expect(await draft('fee', 'en-US')).toBe('One Million');
    });

    test('supports other English and non-English locales', async () => {
        expect(await draft('count', 'en-GB')).toBe('One Million');
        expect(await draft('count', 'fr-FR')).toBe('Un Million');
    });

    test('matches locales regardless of case', async () => {
        expect(await draft('count', 'en-in')).toBe('Ten Lakh');
        expect(await draft('count', 'EN-IN')).toBe('Ten Lakh');
        expect(await draft('count', 'En-In')).toBe('Ten Lakh');
        expect(await draft('count', 'fr-be', SMALL)).toBe('Septante');
        expect(await draft('count', 'FR-BE', SMALL)).toBe('Septante');
        // an unsupported locale still falls back through its language
        expect(await draft('count', 'fr-ca', SMALL)).toBe('Soixante-dix');
    });

    test('throws the unsupported locale error for a malformed locale', async () => {
        await expect(draft('count', 'not a locale')).rejects.toThrow(
            /Unsupported number words locale 'not a locale'/
        );
    });

    test('falls back to the language when the exact locale is unsupported', async () => {
        expect(await draft('count', 'fr-CA')).toBe('Un Million');
    });

    test('throws for a language the library has no locale for', async () => {
        await expect(draft('count', 'de-DE')).rejects.toThrow(
            /Unsupported number words locale 'de-DE'/
        );
        await expect(draft('count', 'ja-JP')).rejects.toThrow(
            /Unsupported number words locale 'ja-JP'/
        );
    });

    test('throws for a regional variant of an unsupported language', async () => {
        await expect(draft('count', 'de')).rejects.toThrow(/Unsupported number words locale 'de'/);
        await expect(draft('count', 'ja-JP', SMALL)).rejects.toThrow(
            /Unsupported number words locale 'ja-JP'/
        );
    });

    test('still drafts when no locale is supplied, and for a supported variant', async () => {
        expect(await draft('count')).toBe('Ten Lakh');
        expect(await draft('count', 'fr-CA')).toBe('Un Million');
        expect(await draft('count', 'en-AU')).toBe('One Million');
    });

    test('supports every locale the library lists', async () => {
        const locales = Object.keys(LOCALES);
        expect(locales.length).toBeGreaterThan(20);
        for (const locale of locales) {
            const words = await draft('count', locale);
            expect(words.length).toBeGreaterThan(0);
            expect(words).not.toMatch(/Unsupported/);
        }
    });

    test('falls back to the main region of the language, not its first variant', async () => {
        // fr-BE comes before fr-FR in LOCALES, and 70 and 95 are where the two
        // spellings differ, so these fail if the fallback takes the first one.
        expect(await draft('count', 'fr', SMALL)).toBe('Soixante-dix');
        expect(await draft('count', 'fr-CA', SMALL)).toBe('Soixante-dix');
        expect(await draft('total', 'fr-CA', SMALL)).toBe('Quatre-Vingt-Quinze');
        expect(await draft('price', 'fr', SMALL)).toBe('Soixante-dix');
        // an exact match for a variant still wins over the main region
        expect(await draft('count', 'fr-BE', SMALL)).toBe('Septante');
    });
});
