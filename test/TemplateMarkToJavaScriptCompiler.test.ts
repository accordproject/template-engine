import { ModelManager } from '@accordproject/concerto-core';
import { TemplateMarkTransformer } from '@accordproject/markdown-template';
import { readFileSync } from 'fs';
import traverse from 'traverse';
import { jest } from '@jest/globals';
import { TemplateCompilationError, TemplateMarkToJavaScriptCompiler } from '../src/TemplateMarkToJavaScriptCompiler';

describe('templatemark to javascript compiler', () => {
    test('should compile templatemark containing typescript to javascript', async () => {

        const modelManager = new ModelManager();
        modelManager.addCTOModel( readFileSync('./test/templates/good/full/model.cto', 'utf-8'), 'model.cto');
        const compiler = new TemplateMarkToJavaScriptCompiler(modelManager);
        await compiler.initialize();

        const templateMd = readFileSync('./test/templates/good/full/template.md', 'utf-8');
        const templateMarkTransformer = new TemplateMarkTransformer();
        const templateMarkJson = templateMarkTransformer.fromMarkdownTemplate({ content: templateMd }, modelManager, 'contract', { verbose: false });

        const results = compiler.compile(templateMarkJson);
        expect(results).toMatchSnapshot();
    });

    test('should throw an Error object with diagnostics and errors array on compilation failure', async () => {
        const modelManager = new ModelManager();
        modelManager.addCTOModel(readFileSync('./test/templates/bad/formula-no-method/model.cto', 'utf-8'), 'model.cto');
        const compiler = new TemplateMarkToJavaScriptCompiler(modelManager);
        await compiler.initialize();

        const templateMd = readFileSync('./test/templates/bad/formula-no-method/template.md', 'utf-8');
        const templateMarkTransformer = new TemplateMarkTransformer();
        const templateMarkJson = templateMarkTransformer.fromMarkdownTemplate({ content: templateMd }, modelManager, 'contract', { verbose: false });

        let thrown: unknown;
        try {
            compiler.compile(templateMarkJson);
        } catch (err) {
            thrown = err;
        }

        expect(thrown).toBeInstanceOf(TemplateCompilationError);
        expect(thrown).toBeInstanceOf(AggregateError);
        expect(thrown).toBeInstanceOf(Error);
        const err = thrown as TemplateCompilationError;
        expect(err.name).toBe('TemplateCompilationError');
        expect(err.message).toMatch(/Compilation error in 'formula_/);
        expect(err.message).toContain("Property 'missing' does not exist on type 'string'. (line 1, col 16)");
        expect(Array.isArray(err.errors)).toBe(true);
        expect(err.errors.length).toBe(1);
        expect(err.errors[0].nodeId).toMatch(/^formula_/);
        expect(err.errors[0].code).toBe(' return message.missing() ');
        expect(err.errors[0].errors[0].renderedMessage).toBe("Property 'missing' does not exist on type 'string'.");
        expect(err.errors[0].errors[0].line).toBe(1);
        expect(err.errors[0].errors[0].character).toBe(16);

        expect(JSON.parse(JSON.stringify(err))).toEqual({
            name: 'TemplateCompilationError',
            message: err.message,
            errors: err.errors,
        });
    });

    test.each([
        ['one line', 'return name.missing()', 1, 12],
        ['leading space', ' return name.missing() ', 1, 13],
        ['second line', 'const a = 1;\nreturn name.missing()', 2, 12],
        ['leading newline', '\n  return name.missing()', 2, 14],
        ['bare expression', 'name.missing()', 1, 5],
        ['third line of several', 'const a = 1;\nconst b = 2;\n  return name.missing()', 3, 14],
        ['after a comment', 'const a = 1; // one\nname.missing()', 2, 5],
    ])('should report positions relative to the user code: %s', async (_name, code, line, character) => {
        const modelManager = new ModelManager();
        modelManager.addCTOModel('namespace test@1.0.0\n@template concept D { o String name }', 'model.cto');
        const compiler = new TemplateMarkToJavaScriptCompiler(modelManager);
        await compiler.initialize();
        const templateMarkJson = new TemplateMarkTransformer().fromMarkdownTemplate(
            { content: `{{% ${code} %}}` }, modelManager, 'contract', { verbose: false });

        let thrown: unknown;
        try {
            compiler.compile(templateMarkJson);
        } catch (err) {
            thrown = err;
        }

        const { code: source, errors: [error] } = (thrown as TemplateCompilationError).errors[0];
        // the parser may keep the padding inside {{% %}}, so compare by location
        expect(source.slice(error.start!, error.start! + error.length!)).toBe('missing');
        const at = source.indexOf(code);
        // fail loudly if the parser rewrote the code, rather than doing maths with -1
        expect(at).toBeGreaterThanOrEqual(0);
        expect(error.line).toBe(line + source.slice(0, at).split('\n').length - 1);
        expect(error.character).toBe(line === 1 ? at + character : character);
    });

    // the markdown parser may normalise line breaks, so set the code on the parsed template
    test.each([
        ['explicit return', 'const a = 1;\r\nconst b = 2;\r\nreturn name.missing()', 3, 12],
        ['bare expression', '\r\nconst a = 1;\r\n  name.missing()', 3, 7],
        ['leading blank lines', '\r\n\r\n  return name.missing()', 3, 14],
        ['mixed line breaks', '\r\n\n\rconst a = 1;\rconst b = 2;\n\r\n  name.missing()', 7, 7],
        ['Unicode line separators', 'const a = 1;\u2028const b = 2;\u2029name.missing()', 3, 5],
    ])('should report positions in code with CRLF line breaks: %s', async (_name, code, line, character) => {
        const modelManager = new ModelManager();
        modelManager.addCTOModel('namespace test@1.0.0\n@template concept D { o String name }', 'model.cto');
        const compiler = new TemplateMarkToJavaScriptCompiler(modelManager);
        await compiler.initialize();
        const templateMarkJson = new TemplateMarkTransformer().fromMarkdownTemplate(
            { content: '{{% placeholder %}}' }, modelManager, 'contract', { verbose: false });
        traverse(templateMarkJson).forEach(x => {
            if (x?.$class?.endsWith('.FormulaDefinition')) {
                x.code.contents = code;
            }
        });

        let thrown: unknown;
        try {
            compiler.compile(templateMarkJson);
        } catch (err) {
            thrown = err;
        }

        const { errors: [error] } = (thrown as TemplateCompilationError).errors[0];
        expect(error).toMatchObject({ line, character, length: 'missing'.length });
        expect(error.start).toBe(code.indexOf('missing'));
        expect(code.slice(error.start!, error.start! + error.length!)).toBe('missing');
    });

    test.each([
        ['nothing after', 'if (true) { return name'],
        ['trailing whitespace', 'if (true) { return name   \n\n'],
        ['trailing CRLF', 'if (true) { return name\r\n\r\n'],
    ])('should move errors past the user code to its end: %s', async (_name, code) => {
        const modelManager = new ModelManager();
        modelManager.addCTOModel('namespace test@1.0.0\n@template concept D { o String name }', 'model.cto');
        const compiler = new TemplateMarkToJavaScriptCompiler(modelManager);
        await compiler.initialize();
        const templateMarkJson = new TemplateMarkTransformer().fromMarkdownTemplate(
            { content: '{{% placeholder %}}' }, modelManager, 'contract', { verbose: false });
        traverse(templateMarkJson).forEach(x => {
            if (x?.$class?.endsWith('.FormulaDefinition')) {
                x.code.contents = code;
            }
        });

        let thrown: unknown;
        try {
            compiler.compile(templateMarkJson);
        } catch (err) {
            thrown = err;
        }

        const end = code.trimEnd().length;
        expect((thrown as TemplateCompilationError).errors[0].errors[0])
            .toMatchObject({ line: 1, character: end, start: end });
    });

    test('should report positions relative to a condition', async () => {
        const modelManager = new ModelManager();
        modelManager.addCTOModel('namespace test@1.0.0\n@template concept D { o String name }', 'model.cto');
        const compiler = new TemplateMarkToJavaScriptCompiler(modelManager);
        await compiler.initialize();
        const templateMarkJson = new TemplateMarkTransformer().fromMarkdownTemplate(
            { content: '{{#if name condition="return name.missing()"}}text{{/if}}' }, modelManager, 'contract', { verbose: false });

        let thrown: unknown;
        try {
            compiler.compile(templateMarkJson);
        } catch (err) {
            thrown = err;
        }

        const { code, errors: [error] } = (thrown as TemplateCompilationError).errors[0];
        expect(error.line).toBe(1);
        expect(code.slice(error.start!, error.start! + error.length!)).toBe('missing');
    });

    test.each([
        ['a short condition', 'name'],
        ['a condition longer than return', 'name.toUpperCase()'],
        ['a condition over two lines', 'name\n  .trim()'],
    ])('should report the length of the expression for an error on the generated return: %s', async (_name, condition) => {
        const modelManager = new ModelManager();
        modelManager.addCTOModel('namespace test@1.0.0\n@template concept D { o String name }', 'model.cto');
        const compiler = new TemplateMarkToJavaScriptCompiler(modelManager);
        await compiler.initialize();
        const templateMarkJson = new TemplateMarkTransformer().fromMarkdownTemplate(
            { content: '{{#if name condition="placeholder"}}text{{/if}}' }, modelManager, 'contract', { verbose: false });
        traverse(templateMarkJson).forEach(x => {
            if (x?.condition) {
                x.condition.contents = condition;
            }
        });

        let thrown: unknown;
        try {
            compiler.compile(templateMarkJson);
        } catch (err) {
            thrown = err;
        }

        const { code, errors: [error] } = (thrown as TemplateCompilationError).errors[0];
        expect(error).toMatchObject({ start: 0, length: condition.length });
        expect(code.slice(error.start!, error.start! + error.length!)).toBe(condition);
    });

    test('should measure the start of user code only once', async () => {
        const modelManager = new ModelManager();
        modelManager.addCTOModel('namespace test@1.0.0\n@template concept D { o String name }', 'model.cto');
        const compiler = new TemplateMarkToJavaScriptCompiler(modelManager);
        await compiler.initialize();
        const compile = jest.spyOn(compiler.compiler, 'compile');
        const templateMarkJson = new TemplateMarkTransformer().fromMarkdownTemplate(
            { content: '{{% name.missing() %}} {{% name.absent() %}}' }, modelManager, 'contract', { verbose: false });

        expect(() => compiler.compile(templateMarkJson)).toThrow(TemplateCompilationError);
        expect(() => compiler.compile(templateMarkJson)).toThrow(TemplateCompilationError);

        const probes = () => compile.mock.calls.filter(([source]) => source.includes('__probe__')).length;
        // two formulas compiled twice, plus a single probe
        expect(compile).toHaveBeenCalledTimes(5);
        expect(probes()).toBe(1);
    });

    test('should omit positions if the start of user code cannot be measured', async () => {
        const modelManager = new ModelManager();
        modelManager.addCTOModel('namespace test@1.0.0\n@template concept D { o String name }', 'model.cto');
        const compiler = new TemplateMarkToJavaScriptCompiler(modelManager);
        await compiler.initialize();
        const original = compiler.compiler.compile.bind(compiler.compiler);

        jest.spyOn(compiler.compiler, 'compile').mockImplementation(source => {
            const result = original(source);
            return source.includes('__probe__') ? { ...result, errors: [] } : result;
        });

        const templateMarkJson = new TemplateMarkTransformer().fromMarkdownTemplate(
            { content: '{{% name.missing() %}}' }, modelManager, 'contract', { verbose: false });

        let thrown: unknown;
        try {
            compiler.compile(templateMarkJson);
        } catch (error) {
            thrown = error;
        }

        expect(thrown).toBeInstanceOf(TemplateCompilationError);

        const diagnostic = (thrown as TemplateCompilationError).errors[0].errors[0];

        expect(diagnostic.renderedMessage).toBe("Property 'missing' does not exist on type 'string'.");
        expect(diagnostic.line).toBeUndefined();
        expect(diagnostic.character).toBeUndefined();
        expect(diagnostic.start).toBeUndefined();
});
});
