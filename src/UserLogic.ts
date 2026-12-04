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

import type { Node, SourceFile } from 'typescript';
import { ModelManager } from '@accordproject/concerto-core';
import { TypeScriptToJavaScriptCompiler } from './TypeScriptToJavaScriptCompiler';

/**
 * The result of compiling the user-authored logic.ts that ships
 * with a template archive. Used by TemplateArchiveProcessor.draft
 * to expose helper symbols to formula expressions like
 * {{% helperFn(...) %}}.
 */
export type CompiledUserLogic = {
    /** Raw TypeScript source from logic/logic.ts */
    source: string;
    /** Compiled JavaScript (ESM) output */
    compiledJs: string;
    /**
     * Top-level identifiers (functions, classes, const/let/var bindings)
     * declared by logic.ts. Used to populate `declare const X: any`
     * stubs when compiling inline formulas, so user helper functions
     * type-check.
     */
    symbols: string[];
    /**
     * `compiledJs` with `import`/`export` statements stripped so it can be
     * spliced into a formula function body as a runtime prelude.
     */
    prelude: string;
};

/**
 * Compiles the template's logic/logic.ts to JavaScript, using the same
 * compilation context as TemplateArchiveProcessor.compileLogic (see issue #147).
 * @param {ModelManager} modelManager the template's model manager
 * @param {string} templateConceptFqn the fully qualified name of the template concept
 * @param {string} source the TypeScript source of logic/logic.ts
 * @returns {Promise<CompiledUserLogic>} the compiled user logic
 */
export async function compileUserLogic(
    modelManager: ModelManager,
    templateConceptFqn: string,
    source: string,
): Promise<CompiledUserLogic> {
    const compiler = new TypeScriptToJavaScriptCompiler(modelManager, templateConceptFqn);
    await compiler.initialize();
    const result = compiler.compile(source);
    return toCompiledUserLogic(source, result.code || '');
}

/**
 * Builds a CompiledUserLogic from logic.ts source and its already compiled JavaScript.
 * @param {string} source the TypeScript source of logic/logic.ts
 * @param {string} compiledJs the compiled JavaScript for the source
 * @returns {Promise<CompiledUserLogic>} the compiled user logic
 */
export async function toCompiledUserLogic(source: string, compiledJs: string): Promise<CompiledUserLogic> {
    const prelude = await stripModuleSyntax(compiledJs);
    const symbols = await extractTopLevelSymbols(source);
    return { source, compiledJs, symbols, prelude };
}

/** JavaScript ready for function-body evaluation, and its TemplateLogic subclass. */
export type EvaluableUserLogic = {
    code: string;
    className: string;
};

type TypeScript = typeof import('typescript');

async function loadTypeScript(): Promise<TypeScript> {
    const tsImport = await import('typescript');
    return ('default' in tsImport && tsImport.default ? tsImport.default : tsImport);
}

async function parseCompiledJavaScript(js: string): Promise<{ ts: TypeScript; sourceFile: SourceFile }> {
    const ts = await loadTypeScript();
    const sourceFile = ts.createSourceFile('logic.js', js, ts.ScriptTarget.ES2022, false, ts.ScriptKind.JS);
    return { ts, sourceFile };
}

/**
 * Removes static imports and export syntax from valid compiled JavaScript for
 * evaluation inside a function body. Imported bindings must be supplied by the
 * evaluator. Dynamic import() expressions are left intact. As in the original
 * formula prelude, default-export assignments are discarded, not evaluated;
 * exported declarations (including named default declarations) are retained.
 * Comments, literals and unrelated source text are preserved without printing
 * the AST. This does not sandbox the code or resolve its dependencies.
 * @param {string} js the compiled JavaScript source (ESM)
 * @returns {Promise<string>} JavaScript without static module syntax
 */
export async function stripModuleSyntax(js: string): Promise<string> {
    const { ts, sourceFile } = await parseCompiledJavaScript(js);
    return stripParsedModuleSyntax(js, ts, sourceFile, 'discard');
}

function stripParsedModuleSyntax(
    js: string,
    ts: TypeScript,
    sourceFile: SourceFile,
    defaultExport: 'discard' | 'preserve',
): string {
    const edits: Array<{ start: number; end: number; text: string }> = [];
    const removeToken = (node: Node, text = '') => {
        edits.push({ start: node.getStart(sourceFile), end: node.getEnd(), text });
    };
    const tokens = (node: Node): Node[] => {
        // getChildren() includes parsed JSDoc metadata. None of its descendants
        // are executable tokens, and editing them would corrupt the comment.
        if (ts.isJSDoc(node)) {
            return [];
        }
        return ts.isToken(node) ? [node] : node.getChildren(sourceFile).flatMap(tokens);
    };

    for (const statement of sourceFile.statements) {
        if (ts.isExportAssignment(statement) && !statement.isExportEquals && defaultExport === 'preserve') {
            // Retain the expression for consumers such as the playground. The
            // separator prevents joining the preceding statement; parentheses
            // also make object literals valid expression statements.
            for (const token of statement.getChildren(sourceFile)) {
                if (token.kind === ts.SyntaxKind.ExportKeyword) {
                    removeToken(token, ';(');
                }
                else if (token.kind === ts.SyntaxKind.DefaultKeyword) {
                    removeToken(token);
                }
            }
            const end = statement.expression.end;
            const hasSemicolon = statement.getLastToken(sourceFile)?.kind === ts.SyntaxKind.SemicolonToken;
            edits.push({ start: end, end, text: hasSemicolon ? ')' : ');' });
        }
        else if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement) || ts.isExportAssignment(statement)) {
            // getStart() excludes leading trivia, including JSDoc. Anchor the
            // separator to the actual module keyword, never to comment tokens.
            const start = statement.getStart(sourceFile);
            for (const token of tokens(statement)) {
                removeToken(token, token.getStart(sourceFile) === start ? ';' : '');
            }
        }
        else if (ts.canHaveModifiers(statement)) {
            const modifiers = ts.getModifiers(statement);
            for (const modifier of modifiers || []) {
                if (modifier.kind === ts.SyntaxKind.ExportKeyword || modifier.kind === ts.SyntaxKind.DefaultKeyword) {
                    removeToken(modifier);
                }
            }
            if ((ts.isClassDeclaration(statement) || ts.isFunctionDeclaration(statement)) && !statement.name &&
                modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.DefaultKeyword)) {
                // An anonymous default declaration needs expression parentheses
                // once its export/default modifiers have been removed.
                const keyword = statement.getChildren(sourceFile).find(node =>
                    node.kind === ts.SyntaxKind.ClassKeyword || node.kind === ts.SyntaxKind.FunctionKeyword);
                // Include async in the parentheses for anonymous async functions.
                const start = modifiers.find(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword)?.getStart(sourceFile)
                    ?? keyword!.getStart(sourceFile);
                edits.push({ start, end: start, text: ';(' });
                edits.push({ start: statement.end, end: statement.end, text: ');' });
            }
        }
    }
    for (const { start, end, text } of edits.sort((a, b) => b.start - a.start)) {
        js = js.slice(0, start) + text + js.slice(end);
    }
    return js;
}

/**
 * Prepares compiled JavaScript for an evaluator such as
 * `new Function(code + "\\nreturn " + className + ";")`. Requires exactly one
 * named top-level class directly extending TemplateLogic (or namespace.TemplateLogic).
 * The emitted runtime base class and other dependencies must already be present
 * in the code or supplied by the caller. Default-export expressions are retained
 * for execution by the evaluator, unlike formula preludes from stripModuleSyntax.
 * No code is executed by this helper.
 * @param {string} compiledJs valid JavaScript emitted by the template compiler
 * @returns {Promise<EvaluableUserLogic>} evaluation-ready code and the class name
 * @throws {Error} if the subclass is missing, anonymous or ambiguous
 */
export async function prepareUserLogicForEvaluation(compiledJs: string): Promise<EvaluableUserLogic> {
    const { ts, sourceFile } = await parseCompiledJavaScript(compiledJs);
    const candidates = sourceFile.statements.filter(statement => ts.isClassDeclaration(statement) &&
        statement.heritageClauses?.some(clause => clause.token === ts.SyntaxKind.ExtendsKeyword &&
            clause.types.some(type => {
                const expression = type.expression;
                return (ts.isIdentifier(expression) && expression.text === 'TemplateLogic') ||
                    (ts.isPropertyAccessExpression(expression) && expression.name.text === 'TemplateLogic');
            })));
    if (candidates.length === 0) {
        throw new Error('No top-level class extending TemplateLogic found in compiled JavaScript.');
    }
    if (candidates.length > 1) {
        throw new Error('Multiple top-level classes extending TemplateLogic found in compiled JavaScript.');
    }
    const candidate = candidates[0];
    if (!ts.isClassDeclaration(candidate) || !candidate.name) {
        throw new Error('The TemplateLogic subclass must have a name.');
    }
    return { code: stripParsedModuleSyntax(compiledJs, ts, sourceFile, 'preserve'), className: candidate.name.text };
}

/**
 * Returns the names of the top-level runtime values (functions, classes and
 * const/let/var bindings) declared by a TypeScript source file. Ambient
 * (`declare`) declarations and type-only declarations are ignored.
 * @param {string} source the TypeScript source
 * @returns {Promise<string[]>} the declared names
 */
export async function extractTopLevelSymbols(source: string): Promise<string[]> {
    const ts = await loadTypeScript();
    const sourceFile = ts.createSourceFile('logic.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const names = new Set<string>();
    for (const statement of sourceFile.statements) {
        const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined;
        if (modifiers?.some(m => m.kind === ts.SyntaxKind.DeclareKeyword)) {
            continue;
        }
        if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) {
            names.add(statement.name.text);
        }
        else if (ts.isVariableStatement(statement)) {
            for (const declaration of statement.declarationList.declarations) {
                if (ts.isIdentifier(declaration.name)) {
                    names.add(declaration.name.text);
                }
            }
        }
    }
    return Array.from(names);
}
