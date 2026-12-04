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

import { test, expect, Page } from '@playwright/test';
import * as path from 'path';

const BUNDLE = path.resolve(__dirname, '../../umd/template-engine.js');

/**
 * Loads about:blank and injects the UMD bundle, then waits for the global.
 * @param page - the Playwright page
 */
async function inject(page: Page): Promise<void> {
    await page.goto('about:blank');
    await page.addScriptTag({ path: BUNDLE });
    await page.waitForFunction(() => typeof (window as any)['template-engine'] !== 'undefined');
}

/**
 * Records the network requests the page makes. The bundle is injected inline, so a
 * request means the engine fetched something at runtime (such as TypeScript lib files).
 * @param page - the Playwright page
 * @returns the requested URLs, updated as requests are made
 */
function trackNetworkRequests(page: Page): string[] {
    const urls: string[] = [];
    page.on('request', request => {
        const { protocol } = new URL(request.url());
        if (protocol === 'http:' || protocol === 'https:') {
            urls.push(request.url());
        }
    });
    return urls;
}

test.describe('@accordproject/template-engine UMD', () => {
    test('prepares compiled logic without changing module-like literal content', async ({ page }) => {
        const requests = trackNetworkRequests(page);
        await inject(page);
        const result = await page.evaluate(async () => {
            const engine = (window as any)['template-engine'];
            const message = 'First line\nimport example from "example";\nexport default Example;\nexport class Fake {}\nexport {};\nLast line';
            const documentation = '/** @example keep this documentation */';
            const compiledJs = 'class TemplateLogic {}\nlet marker = "before";\n' +
                'function configure(logic) { marker = "after"; return logic; }\n' +
                'export class Actual extends TemplateLogic { message() { return `' + message + '`; } state() { return marker; } }\n' +
                documentation + '\nexport default configure(Actual);';
            const { code, className } = await engine.prepareUserLogicForEvaluation(compiledJs);
            const Logic = new Function(`${code}\nreturn ${className};`)();
            const prelude = await engine.stripModuleSyntax(compiledJs);
            const PreludeLogic = new Function(`${prelude}\nreturn Actual;`)();
            return {
                className, message: new Logic().message(), expected: message,
                state: new Logic().state(), preludeState: new PreludeLogic().state(),
                documentationPreserved: code.includes(documentation) && prelude.includes(documentation),
            };
        });
        expect(result.className).toBe('Actual');
        expect(result.message).toBe(result.expected);
        expect(result.state).toBe('after');
        expect(result.preludeState).toBe('before');
        expect(result.documentationPreserved).toBe(true);
        expect(requests).toEqual([]);
    });

    test('exposes the public API on the global', async ({ page }) => {
        await inject(page);
        const api = await page.evaluate(() => {
            const m = (window as any)['template-engine'];
            return {
                interpreter: typeof m.TemplateMarkInterpreter,
                processor: typeof m.TemplateArchiveProcessor,
                modelManager: typeof m.ModelManager,
                transformer: typeof m.TemplateMarkTransformer,
            };
        });
        expect(api.interpreter).toBe('function');
        expect(api.processor).toBe('function');
        expect(api.modelManager).toBe('function');
        expect(api.transformer).toBe('function');
    });

    // Browser flow for a template without code: parse -> type-check -> generate. There is
    // nothing to compile, so the TypeScript compiler is not used.
    test('generates an agreement in the browser', async ({ page }) => {
        const requests = trackNetworkRequests(page);
        await inject(page);
        const json = await page.evaluate(async () => {
            const { ModelManager, TemplateMarkTransformer, TemplateMarkInterpreter } =
                (window as any)['template-engine'];
            const MODEL = 'namespace test@1.0.0\n@template\nconcept TemplateData {\n  o String name\n}';
            const mm = new ModelManager();
            mm.addCTOModel(MODEL, undefined, true);
            const tmt = new TemplateMarkTransformer();
            const templateMark = tmt.fromMarkdownTemplate(
                { content: 'Hello {{name}}!' }, mm, 'contract', { verbose: false });
            const engine = new TemplateMarkInterpreter(mm, {});
            const result = await engine.generate(
                templateMark,
                { $class: 'test@1.0.0.TemplateData', name: 'World' },
                { now: '2023-03-17T00:00:00.000Z' });
            return JSON.stringify(result.toJSON());
        });
        expect(json).toContain('Hello ');
        expect(json).toContain('World');
        expect(requests).toEqual([]);
    });

    // Full browser flow: parse -> type-check -> compile the template's TypeScript logic to
    // JS (twoslash, using the bundled TypeScript and lib files) -> evaluate, all in headless
    // Chromium, without any network requests.
    test('compiles template formulas in the browser without network requests', async ({ page }) => {
        const requests = trackNetworkRequests(page);
        await inject(page);
        const results = await page.evaluate(async () => {
            const { ModelManager, TemplateMarkTransformer, TemplateMarkInterpreter } =
                (window as any)['template-engine'];
            const MODEL = 'namespace test@1.0.0\n@template\nconcept TemplateData {\n  o String name\n}';
            const mm = new ModelManager();
            mm.addCTOModel(MODEL, undefined, true);
            const tmt = new TemplateMarkTransformer();
            const templateMark = tmt.fromMarkdownTemplate(
                { content: 'Hello {{name}}! Your name is {{% return name.length %}} characters long.' },
                mm, 'contract', { verbose: false });
            const data = { $class: 'test@1.0.0.TemplateData', name: 'World' };
            const options = { now: '2023-03-17T00:00:00.000Z' };
            const engine = new TemplateMarkInterpreter(mm, {});
            const first = await engine.generate(templateMark, data, options);
            const second = await engine.generate(templateMark, data, options);
            // template-playground creates a new interpreter on every render
            const third = await new TemplateMarkInterpreter(mm, {}).generate(templateMark, data, options);
            return [first, second, third].map(result => JSON.stringify(result.toJSON()));
        });
        expect(results[0]).toContain('"value":"5"');
        expect(results[1]).toBe(results[0]);
        expect(results[2]).toBe(results[0]);
        expect(requests).toEqual([]);
    });
});
