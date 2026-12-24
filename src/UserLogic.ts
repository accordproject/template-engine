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

import type { BindingName, Node } from 'typescript';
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

type TypeScript = typeof import('typescript');

async function loadTypeScript(): Promise<TypeScript> {
    const tsImport = await import('typescript');
    return ('default' in tsImport && tsImport.default ? tsImport.default : tsImport);
}

/**
 * Removes static imports and export syntax from the compiler's ESM output for
 * the internal formula helper prelude. Imported bindings must be supplied by the
 * evaluator. Dynamic import() expressions are left intact. As in the original
 * formula prelude, default-export assignments are discarded, not evaluated;
 * exported declarations (including named default declarations) are retained.
 * Comments, literals and unrelated source text are preserved without printing
 * the AST. This does not sandbox the code or resolve its dependencies.
 * @param {string} js the compiled JavaScript source (ESM)
 * @returns {Promise<string>} JavaScript without static module syntax
 */
export async function stripModuleSyntax(js: string): Promise<string> {
    const ts = await loadTypeScript();
    const sourceFile = ts.createSourceFile('logic.js', js, ts.ScriptTarget.ES2022, false, ts.ScriptKind.JS);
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
        if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement) || ts.isExportAssignment(statement)) {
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
 * Returns the names of the top-level runtime values (functions, classes, enums
 * and const/let/var bindings, including every name bound by a destructuring
 * pattern) declared by a TypeScript source file. Ambient (`declare`)
 * declarations, `const enum` declarations (which the compiler removes) and
 * type-only declarations are ignored.
 * @param {string} source the TypeScript source
 * @returns {Promise<string[]>} the declared names
 */
export async function extractTopLevelSymbols(source: string): Promise<string[]> {
    const ts = await loadTypeScript();
    const sourceFile = ts.createSourceFile('logic.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const names = new Set<string>();
    const addBindingNames = (name: BindingName) => {
        if (ts.isIdentifier(name)) {
            names.add(name.text);
            return;
        }
        for (const element of name.elements) {
            if (!ts.isOmittedExpression(element)) {
                addBindingNames(element.name);
            }
        }
    };
    for (const statement of sourceFile.statements) {
        const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined;
        if (modifiers?.some(m => m.kind === ts.SyntaxKind.DeclareKeyword)) {
            continue;
        }
        if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) {
            names.add(statement.name.text);
        }
        else if (ts.isEnumDeclaration(statement)) {
            if (!modifiers?.some(m => m.kind === ts.SyntaxKind.ConstKeyword)) {
                names.add(statement.name.text);
            }
        }
        else if (ts.isVariableStatement(statement)) {
            for (const declaration of statement.declarationList.declarations) {
                addBindingNames(declaration.name);
            }
        }
    }
    return Array.from(names);
}
