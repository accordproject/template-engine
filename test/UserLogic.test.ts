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

import { compileUserLogic, extractTopLevelSymbols, stripModuleSyntax, toCompiledUserLogic } from '../src/UserLogic';

import { ModelManager } from '@accordproject/concerto-core';
import { prepareUserLogicForEvaluation, stripModuleSyntax as publicStripModuleSyntax, TemplateMarkInterpreter, TemplateMarkTransformer } from '../src';
import { TypeScriptToJavaScriptCompiler } from '../src/TypeScriptToJavaScriptCompiler';

describe('user logic', () => {
    test('should extract only top-level runtime declarations', async () => {
        const symbols = await extractTopLevelSymbols(`
import { IFoo } from './generated/foo';
declare const ambient: number;
interface IBar { x: number }
type Baz = string;
export function helper(input: number): number {
    const local = input * 2;
    return local;
}
const RATE = 2.5, OTHER = 1;
let { destructured } = { destructured: 1 };
class Logic {
    method() { const inner = 1; return inner; }
}
export default Logic;
`);
        expect(symbols.sort()).toEqual(['Logic', 'OTHER', 'RATE', 'helper']);
    });

    test('should strip module syntax', async () => {
        const js = await stripModuleSyntax(`import dayjs from 'dayjs';
export function helper() { return 1; }
export class Logic {}
export default Logic;
`);
        expect(js).not.toMatch(/\bimport\b|\bexport\b/);
        expect(js).toContain('function helper()');
        expect(js).toContain('class Logic {}');
    });
});


describe('module syntax preservation', () => {
    const message = 'First line — 文 😀\nimport something from "example";\nexport default Example;\nexport class FakeClass {}\nexport {};\nLast line';

    test('preserves multiline literal bytes when the helper is executed', async () => {
        const js = 'export function message() { return `' + message + '`; }';
        const { prelude } = await toCompiledUserLogic('', js);
        expect(new Function(`${prelude}\nreturn message();`)()).toBe(message);
    });

    test.each([
        ['single and double quoted strings', `const a = 'export default "example";'; const b = "import 'example';";`],
        ['continued single quoted string', "const a = 'first" + String.fromCharCode(92) + "\nexport default Example;';"],
        ['continued double quoted string', 'const a = "first' + String.fromCharCode(92) + '\nexport class Fake {}";'],
        ['escaped quotes', String.raw`const a = 'export class \'Fake\' {}'; const b = "import \"example\";";`],
        ['escaped backticks and interpolation', 'const a = `escaped ' + String.fromCharCode(92) + '` tick ${1 + 2}`;'],
        ['nested template literals', 'const a = `outer ${`inner\nexport default Example;\n${1 + 2}`} end`;'],
        ['line comments', '// import something from "example";\n// export default Example;\nconst a = 1;'],
        ['block comments', '/* example\nimport something from "example";\nexport default Example;\nexport class Fake {}\nexport {};\n*/\nconst a = 1;'],
        ['regular expressions', String.raw`const a = /export\s+default|import\s+something/g;`],
        ['dynamic imports', 'const load = () => import("example");'],
        ['empty source', ''],
    ])('leaves %s unchanged', async (_label, js) => {
        expect(() => new Function(js)).not.toThrow();
        expect(await stripModuleSyntax(js)).toBe(js);
    });

    test('removes multiline and side-effect imports without losing unrelated source', async () => {
        const js = `import {
    value,
    other
} from 'example';
import 'side-effect';
const answer = 42;`;
        const code = await stripModuleSyntax(js);
        expect(new Function(`${code}\nreturn answer;`)()).toBe(42);
        expect(code).toContain('const answer = 42;');
    });

    test('preserves declarations and strips all export forms', async () => {
        const code = await stripModuleSyntax(`export const answer = 42;
export let count = 1;
export var total = 2;
export async function helper() { return answer; }
export class Other {}
export default class Logic { value() { return answer; } }
export { answer, Logic };
export {};
export { external } from 'example';
export * from 'example';
export * as namespace from 'example';`);
        expect(new Function(`${code}\nreturn new Logic().value();`)()).toBe(42);
        expect(code).toContain('async function helper()');
    });

    test('keeps comments inside removed statements and between modifiers', async () => {
        const code = await stripModuleSyntax(`/* before */ import /* import comment */ { foo } from 'example';
export /* export comment */ default /* default comment */ class Logic {}
export { /* list comment */ Logic };
export default /* assignment comment */ Logic;
// after`);
        for (const comment of ['before', 'import comment', 'export comment', 'default comment', 'list comment', 'assignment comment']) {
            expect(code).toContain(`/* ${comment} */`);
        }
        expect(code.endsWith('// after')).toBe(true);
        expect(new Function(`${code}\nreturn Logic.name;`)()).toBe('Logic');
    });

    test('continues to discard default export expressions without evaluating them', async () => {
        const code = await stripModuleSyntax(`let calls = 0;
export default (() => { calls++; return 1; })();`);
        expect(new Function(`${code}\nreturn calls;`)()).toBe(0);
    });

    test('retains a statement boundary when removing semicolon-free exports', async () => {
        const code = await stripModuleSyntax(`const answer = 42
export {}
(function () { return 1; })()`);
        expect(new Function(`${code}\nreturn answer;`)()).toBe(42);
    });

    test('preserves literals through the real TypeScript compilation path', async () => {
        const modelManager = new ModelManager();
        modelManager.addCTOModel('namespace test@1.0.0\n@template\nconcept TemplateData { o String name }');
        const source = 'export function message(): string { return `' + message + '`; }';
        const compiled = await compileUserLogic(modelManager, 'test@1.0.0.TemplateData', source);
        expect(compiled.symbols).toContain('message');
        expect(new Function(`${compiled.prelude}\nreturn message();`)()).toBe(message);
    });
});


describe('public evaluation helper', () => {
    test.each([
        'class Logic extends TemplateLogic {}',
        'export class Logic extends TemplateLogic {}',
        'export default class Logic extends TemplateLogic {}',
        'class Logic extends TemplateLogic {}\nexport default Logic;',
        'class Logic extends runtime.TemplateLogic {}',
    ])('identifies and evaluates %s', async (declaration) => {
        const { code, className } = await prepareUserLogicForEvaluation(declaration);
        expect(className).toBe('Logic');
        class TemplateLogic {}
        const Logic = new Function('TemplateLogic', 'runtime', `${code}\nreturn ${className};`)(TemplateLogic, { TemplateLogic });
        expect(new Logic()).toBeInstanceOf(TemplateLogic);
    });

    test('ignores apparent declarations in comments, literals and nested scopes', async () => {
        const js = '// class Fake extends TemplateLogic {}\n' +
            'const text = `class Fake extends TemplateLogic {}`;\n' +
            'function nested() { class Fake extends TemplateLogic {} }\n' +
            'class Other {}\nclass Actual extends TemplateLogic {}';
        expect((await prepareUserLogicForEvaluation(js)).className).toBe('Actual');
    });

    test.each([
        ['', 'No top-level class'],
        ['const value = 1;', 'No top-level class'],
        ['class Other {}', 'No top-level class'],
        ['class Other extends NotTemplateLogic {}', 'No top-level class'],
        ['const Logic = class extends TemplateLogic {};', 'No top-level class'],
        ['function outer() { class Logic extends TemplateLogic {} }', 'No top-level class'],
        ['class A extends TemplateLogic {}\nclass B extends TemplateLogic {}', 'Multiple top-level classes'],
        ['export default class extends TemplateLogic {}', 'must have a name'],
        ['class A extends TemplateLogic {}\nexport default class extends TemplateLogic {}', 'Multiple top-level classes'],
    ])('rejects missing or ambiguous subclasses: %s', async (js, error) => {
        await expect(prepareUserLogicForEvaluation(js)).rejects.toThrow(error);
    });

    test('exports the module transformation at the package root', async () => {
        expect(await publicStripModuleSyntax('export const value = 1;')).toBe(' const value = 1;');
    });

    test.each([
        'export default class { static value = 42; }',
        'export default function () { return 42; }',
        'export default async function () { return 42; }',
        'export default function* () { yield 42; }',
    ])('keeps anonymous default declarations valid: %s', async (js) => {
        const code = await publicStripModuleSyntax(js);
        expect(() => new Function(code)()).not.toThrow();
    });

    test('keeps anonymous defaults separate from preceding expressions', async () => {
        const code = await publicStripModuleSyntax('const value = 42\nexport default class {}');
        expect(new Function(`${code}\nreturn value;`)()).toBe(42);
    });

    test('retains side effects in anonymous default class declarations', async () => {
        const code = await publicStripModuleSyntax('let value = 0;\nexport default class { static { value = 42; } }');
        expect(new Function(`${code}\nreturn value;`)()).toBe(42);
    });

    test('executes the real emitted class and exposes the same literal to formulas', async () => {
        const modelManager = new ModelManager();
        modelManager.addCTOModel('namespace test@1.0.0\n@template\nconcept TemplateData { o String name }');
        const message = 'First line — 文 😀\nimport something from "example";\nexport default Example;\nexport class FakeClass {}\nexport {};\nLast line';
        const source = 'export function message(): string { return `' + message + '`; }\n' +
            'export default class ActualLogic extends TemplateLogic<TemplateData> {\n' +
            '    message(): string { return message(); }\n' +
            '    async trigger(): Promise<never> { throw new Error("unused"); }\n}';
        const compiler = new TypeScriptToJavaScriptCompiler(modelManager, 'test@1.0.0.TemplateData');
        await compiler.initialize();
        const result = compiler.compile(source);
        expect(result.errors).toEqual([]);
        const { code, className } = await prepareUserLogicForEvaluation(result.code!);
        expect(className).toBe('ActualLogic');
        const Logic = new Function(`${code}\nreturn ${className};`)() as new () => { message(): string };
        expect(new Logic().message()).toBe(message);

        const userLogic = await toCompiledUserLogic(source, result.code!);
        const templateMark = new TemplateMarkTransformer().fromMarkdownTemplate({ content: '{{% message() %}}' }, modelManager, 'contract');
        const agreement = await new TemplateMarkInterpreter(modelManager, {}, 'test@1.0.0.TemplateData', userLogic)
            .generate(templateMark, { $class: 'test@1.0.0.TemplateData', name: 'World' });
        expect(agreement.nodes[0].nodes[0].nodes[0].value).toBe(JSON.stringify(message));
    });
});


describe('JSDoc preservation and evaluation defaults', () => {
    const documentation = `/**
 * @example import example from "example";
 * export default ActualLogic;
 * export class Fake {}
 * @param {string} value documentation
 * @returns {string} documentation
 */`;
    const declarations = 'class TemplateLogic {}\nclass ActualLogic extends TemplateLogic { static message() { return 42; } }\n';

    test.each([
        'import unused from "example";',
        'export {};',
        'export { ActualLogic };',
        'export default ActualLogic;',
    ])('preserves tagged JSDoc preceding %s in both modes', async (moduleStatement) => {
        for (const newline of ['\n', '\r\n']) {
            const comment = documentation.split('\n').join(newline);
            const js = declarations + comment + newline + moduleStatement;
            const outputs = [await stripModuleSyntax(js), (await prepareUserLogicForEvaluation(js)).code];
            for (const code of outputs) {
                expect(code).toContain(comment);
                expect(new Function(`${code}\nreturn ActualLogic.message();`)()).toBe(42);
            }
        }
    });

    test('preserves adjacent documentation and ordinary comments', async () => {
        const comments = '/** @example first */\n/* ordinary block */\n' +
            '/** @param {string} value documentation */\n// ordinary line\n' + documentation + '\n';
        const js = declarations + comments + 'export { ActualLogic }';
        for (const code of [await stripModuleSyntax(js), (await prepareUserLogicForEvaluation(js)).code]) {
            expect(code).toContain(comments);
            expect(new Function(`${code}\nreturn ActualLogic.message();`)()).toBe(42);
        }
    });

    test('preserves the exact JSDoc statement-boundary regression', async () => {
        const js = `const answer = 42
/** @example keep this documentation */
export {};
(function () {})();`;
        const stripped = await stripModuleSyntax(js);
        expect(new Function(`${stripped}\nreturn answer;`)()).toBe(42);
        expect(stripped).toContain('/** @example keep this documentation */');

        const { code } = await prepareUserLogicForEvaluation(js + '\n' + declarations);
        expect(new Function(`${code}\nreturn answer;`)()).toBe(42);
        expect(code).toContain('/** @example keep this documentation */');
    });

    test('preserves boundaries around semicolon-free imports and exports with JSDoc', async () => {
        for (const statement of ['import unused from "example"', 'export {}', 'export { ActualLogic }']) {
            const js = declarations + 'const answer = 42\n' + documentation + '\n' + statement + '\n(function () {})();';
            for (const code of [await stripModuleSyntax(js), (await prepareUserLogicForEvaluation(js)).code]) {
                expect(new Function(`${code}\nreturn answer;`)()).toBe(42);
                expect(code).toContain(documentation);
            }
        }
        // A following declaration ends a semicolon-free default expression;
        // a following '(' would instead be part of that expression in the input.
        const js = declarations + 'const answer = 42\n' + documentation + '\nexport default ActualLogic\nconst value = answer';
        for (const code of [await stripModuleSyntax(js), (await prepareUserLogicForEvaluation(js)).code]) {
            expect(new Function(`${code}\nreturn value;`)()).toBe(42);
            expect(code).toContain(documentation);
        }
    });

    test.each([
        ['ActualLogic', 'before'],
        ['configure(ActualLogic)', 'after'],
        ['(marker = "after", ActualLogic)', 'after'],
        ['{ logic: configure(ActualLogic) }', 'after'],
    ])('retains default expression %s only for evaluation', async (expression, expected) => {
        const js = `class TemplateLogic {}
let marker = "before";
function configure(logic) { marker = "after"; return logic; }
export class ActualLogic extends TemplateLogic { static message() { return marker; } }
export { ActualLogic };
export {};
${documentation}
export /* export comment */ default /* default comment */ ${expression};`;
        const { code, className } = await prepareUserLogicForEvaluation(js);
        const Logic = new Function(`${code}\nreturn ${className};`)() as { message(): string };
        expect(className).toBe('ActualLogic');
        expect(Logic.message()).toBe(expected);
        expect(code).toContain(documentation);
        expect(code).toContain('/* export comment */');
        expect(code).toContain('/* default comment */');

        const { prelude } = await toCompiledUserLogic('', js);
        expect(new Function(`${prelude}\nreturn ActualLogic.message();`)()).toBe('before');
        expect(prelude).toContain(documentation);
    });

    test('preserves default-expression execution and documentation with real compiler output', async () => {
        const modelManager = new ModelManager();
        modelManager.addCTOModel('namespace test@1.0.0\n@template\nconcept TemplateData { o String name }');
        const source = `let marker = "before";
function configure<T>(logic: T): T { marker = "after"; return logic; }
export class ActualLogic extends TemplateLogic<TemplateData> {
    static message(): string { return marker; }
    async trigger(): Promise<never> { throw new Error("unused"); }
}
${documentation}
export default configure(ActualLogic);`;
        const compiler = new TypeScriptToJavaScriptCompiler(modelManager, 'test@1.0.0.TemplateData');
        await compiler.initialize();
        const compiled = compiler.compile(source);
        expect(compiled.errors).toEqual([]);
        expect(compiled.code).toContain(documentation);
        const { code, className } = await prepareUserLogicForEvaluation(compiled.code!);
        const Logic = new Function(`${code}\nreturn ${className};`)() as { message(): string };
        expect(className).toBe('ActualLogic');
        expect(Logic.message()).toBe('after');
        expect(code).toContain(documentation);
        const { prelude } = await toCompiledUserLogic(source, compiled.code!);
        expect(new Function(`${prelude}\nreturn ActualLogic.message();`)()).toBe('before');
        expect(prelude).toContain(documentation);
    });
});
