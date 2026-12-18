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

import { DENIED_GLOBALS, DENIED_MATH, DENIED_MODULES } from '../sandbox/policy';

/*
 * A static check of template logic for code that can give different results
 * on different engines or on replay (#228, docs/sandbox.md). In Agreement 1.0,
 * template code keeps to the determinism rules "by convention and lint"; the
 * opt-in sandbox enforces the same rules at run time. Every finding here is a
 * warning: nothing stops a template from running.
 *
 * The check reads the syntax tree only, without type information, so it sees
 * what is written: `Date.now()` and `globalThis.fetch(...)`, but not a denied
 * global reached through an alias such as `const g = globalThis; g.fetch()`.
 * The sandbox catches those at run time.
 */

/**
 * What a finding is about.
 * - `denied-global`: a global that docs/sandbox.md denies, such as `Date` or `fetch`.
 * - `denied-math`: `Math.random` or an implementation-approximated `Math` function.
 * - `denied-module`: an import of a module that template logic may not use, such as `dayjs`.
 * - `locale-dependent`: `Intl`, `toLocale*` or `localeCompare`, whose output depends on
 *   the engine's locale data. Allowed until a major version removes `Intl`.
 * - `dynamic-import`: `import()`, which is I/O.
 */
export type LogicLintRule = 'denied-global' | 'denied-math' | 'denied-module' | 'locale-dependent' | 'dynamic-import';

export type LogicLintWarning = {
    rule: LogicLintRule;
    /** What was used, e.g. `Date`, `Math.random`, `dayjs` or `toLocaleString`. */
    name: string;
    message: string;
    /** The file, e.g. `logic/logic.ts`. */
    file: string;
    /** 1-based. */
    line: number;
    /** 1-based. */
    column: number;
};

const LOCALE_METHODS = new Set(['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString', 'toLocaleUpperCase', 'toLocaleLowerCase', 'localeCompare']);
const GLOBAL_OBJECTS = new Set(['globalThis', 'window', 'self', 'global']);

/** Advice per denied name, where the spec gives one. */
const ADVICE: Record<string, string> = {
    Date: 'take the time from the `now` argument of init and trigger',
    performance: 'take the time from the `now` argument of init and trigger',
    Temporal: 'take the time from the `now` argument of init and trigger',
    dayjs: 'take the time from the `now` argument of init and trigger; dayjs() reads the clock and format() uses the host time zone',
    'Math.random': 'pass any random value in as data or a request',
    crypto: 'pass any random value in as data or a request',
    fetch: 'read facts from the host, in the request or the data',
    XMLHttpRequest: 'read facts from the host, in the request or the data',
    WebSocket: 'read facts from the host, in the request or the data',
    process: 'read configuration from the template data',
};

/**
 * The message for a finding.
 * @param {LogicLintRule} rule - the rule
 * @param {string} name - what was used
 * @returns {string} the message
 */
function messageFor(rule: LogicLintRule, name: string): string {
    switch (rule) {
    case 'denied-math':
        return name === 'Math.random'
            ? `${name} is not deterministic: ${ADVICE[name]}`
            : `${name} may give different results on different engines: use exact arithmetic, or the stdlib on decimals`;
    case 'locale-dependent':
        return `${name} depends on the engine's locale data, so its output can differ between engines; it is unavailable in the sandbox`;
    case 'dynamic-import':
        return 'import() is I/O: template logic may not load modules at run time';
    default: {
        const advice = ADVICE[name];
        return `${name} is denied in template logic (docs/sandbox.md)${advice ? `: ${advice}` : ''}`;
    }
    }
}

/**
 * Checks template logic source for code that breaks the determinism rules.
 * @param {string} source - the TypeScript source of a logic file
 * @param {string} [file] - its path, for the findings
 * @returns {Promise<LogicLintWarning[]>} the findings, in source order
 */
export async function lintLogic(source: string, file = 'logic/logic.ts'): Promise<LogicLintWarning[]> {
    const tsImport: any = await import('typescript');
    const ts = tsImport.default ?? tsImport;
    const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const deniedGlobals = new Set(DENIED_GLOBALS);
    const deniedMath = new Set(DENIED_MATH);
    const deniedModules = new Set(DENIED_MODULES);

    // A name the file declares itself (a variable, parameter, function, class or
    // import binding) shadows the global of that name, so it is not a finding.
    const declared = new Set<string>();
    const collect = (node: any): void => {
        if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isFunctionDeclaration(node)
            || ts.isClassDeclaration(node) || ts.isImportSpecifier(node) || ts.isImportClause(node)
            || ts.isNamespaceImport(node) || ts.isBindingElement(node)) && node.name && ts.isIdentifier(node.name)) {
            declared.add(node.name.text);
        }
        ts.forEachChild(node, collect);
    };
    collect(sourceFile);

    const warnings: LogicLintWarning[] = [];
    const report = (node: any, rule: LogicLintRule, name: string): void => {
        const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        warnings.push({ rule, name, message: messageFor(rule, name), file, line: line + 1, column: character + 1 });
    };

    /**
     * Whether an identifier is a reference to a variable, rather than a
     * property name, a declaration name or a type.
     * @param {any} node - the identifier
     * @returns {boolean} true for a reference
     */
    const isReference = (node: any): boolean => {
        const parent = node.parent;
        if (!parent) return true;
        if ((ts.isPropertyAccessExpression(parent) || ts.isQualifiedName(parent)) && parent.name === node) return false;
        if ((ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent) || ts.isMethodDeclaration(parent)
            || ts.isPropertySignature(parent) || ts.isMethodSignature(parent) || ts.isGetAccessor(parent)
            || ts.isSetAccessor(parent) || ts.isEnumMember(parent)) && parent.name === node) return false;
        if (ts.isTypeReferenceNode(parent) || ts.isExpressionWithTypeArguments(parent) && ts.isHeritageClause(parent.parent)
            && parent.parent.token === ts.SyntaxKind.ImplementsKeyword) return false;
        if (ts.isTypeQueryNode(parent)) return false;
        return true;
    };

    const visit = (node: any): void => {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && deniedModules.has(node.moduleSpecifier.text)) {
            report(node, 'denied-module', node.moduleSpecifier.text);
        } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
            report(node, 'dynamic-import', 'import()');
        } else if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
            const object = node.expression.text;
            const property = node.name.text;
            if (object === 'Math' && !declared.has('Math') && deniedMath.has(property)) {
                report(node, 'denied-math', `Math.${property}`);
            } else if (GLOBAL_OBJECTS.has(object) && !declared.has(object)) {
                if (deniedGlobals.has(property)) report(node, 'denied-global', property);
                else if (property === 'Intl') report(node, 'locale-dependent', 'Intl');
            }
        } else if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression) && ts.isStringLiteralLike(node.argumentExpression)) {
            const object = node.expression.text;
            const property = node.argumentExpression.text;
            if (object === 'Math' && !declared.has('Math') && deniedMath.has(property)) {
                report(node, 'denied-math', `Math.${property}`);
            } else if (GLOBAL_OBJECTS.has(object) && !declared.has(object) && deniedGlobals.has(property)) {
                report(node, 'denied-global', property);
            }
        } else if (ts.isIdentifier(node) && isReference(node) && !declared.has(node.text)) {
            if (deniedGlobals.has(node.text)) report(node, 'denied-global', node.text);
            else if (node.text === 'Intl') report(node, 'locale-dependent', 'Intl');
        }
        if (ts.isPropertyAccessExpression(node) && LOCALE_METHODS.has(node.name.text)) {
            report(node.name, 'locale-dependent', node.name.text);
        }
        ts.forEachChild(node, visit);
    };
    visit(sourceFile);

    return warnings.sort((a, b) => a.line - b.line || a.column - b.column);
}
