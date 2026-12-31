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

import traverse from 'traverse';
import { TemplateMarkModel } from '@accordproject/markdown-common';
import { ClassDeclaration, ModelManager } from '@accordproject/concerto-core';
import { TypeScriptToJavaScriptCompiler } from './TypeScriptToJavaScriptCompiler';
import { TwoSlashReturn } from '@typescript/twoslash';
import { CodeType, ICode } from './model-gen/org.accordproject.templatemark@0.5.0';
import { getTemplateClassDeclaration, nameUserCode, USER_CODE_INDENT, wrapExpression, writeFunctionToString } from './utils';

const CODE_NODES = [
    `${TemplateMarkModel.NAMESPACE}.FormulaDefinition`,
    `${TemplateMarkModel.NAMESPACE}.ConditionalDefinition`,
    `${TemplateMarkModel.NAMESPACE}.ClauseDefinition`,
];

export type CompilerError = {
    nodeId: string;
    code: string;
    errors:TwoSlashReturn['errors'];
};

/**
 * Thrown when user code in a template fails to compile. The message is a
 * human-readable summary; the full structured diagnostics for every failing
 * node are available on the errors property inherited from AggregateError.
 */
export class TemplateCompilationError extends AggregateError {
    declare errors: CompilerError[];

    /**
     * Creates a new TemplateCompilationError
     * @param {CompilerError[]} errors the compilation errors, one per failing node
     */
    constructor(errors: CompilerError[]) {
        super(errors, errors.map(e => {
            const details = e.errors.map(d => {
                const pos = d.line !== undefined ? ` (line ${d.line}, col ${d.character})` : '';
                return `${d.renderedMessage}${pos}`;
            });
            return `Compilation error in '${e.nodeId}': ${details.join('; ')}`;
        }).join('\n'));
        this.name = 'TemplateCompilationError';
    }

    /**
     * Returns a plain object for JSON.stringify. Error's message and
     * AggregateError's errors are non-enumerable, so they would otherwise
     * be omitted.
     * @returns {object} the name, message and structured compilation errors
     */
    toJSON(): { name: string; message: string; errors: CompilerError[] } {
        return { name: this.name, message: this.message, errors: this.errors };
    }
}

/**
 * Returns true if the TemplateMark JSON contains any user code (formulas,
 * conditions or clause conditions) that needs to be compiled.
 * @param {*} templateJson the TemplateMark JSON object
 * @returns {boolean} true if there is code to compile
 */
export function hasUserCode(templateJson: any): boolean {
    let found = false;
    traverse(templateJson).forEach(function (x) {
        if (x && CODE_NODES.includes(x.$class) && (x.code || x.condition)) {
            found = true;
            this.stop();
        }
    });
    return found;
}

/**
 * Returns the offset at which each line of text starts, using the line breaks
 * that TypeScript counts: \r\n, \r, \n, U+2028 and U+2029.
 * @param {string} text - the text
 * @returns {number[]} the start offset of each line
 */
function getLineStarts(text: string): number[] {
    return [0, ...Array.from(text.matchAll(/\r\n|[\r\n\u2028\u2029]/g), m => m.index + m[0].length)];
}

function checkCode(code:ICode) {
    if(code.type !== CodeType.TYPESCRIPT) {
        throw new Error(`Cannot compile ${code.contents} as it is not Typescript.`);
    }
}

/**
 * Compiles all the Typescript nodes in a TemplateMark JSON
 * to ES_2020 and returns a modified TemplateMark JSON.
 */
export class TemplateMarkToJavaScriptCompiler {
    modelManager:ModelManager;
    compiler: TypeScriptToJavaScriptCompiler;
    templateClass: ClassDeclaration;
    private userCodeLine?: number;

    constructor(modelManager: ModelManager, templateConceptFqn?: string, userLogicSymbols: string[] = []) {
        this.modelManager = modelManager;
        this.compiler = new TypeScriptToJavaScriptCompiler(modelManager,templateConceptFqn,userLogicSymbols);
        this.templateClass = getTemplateClassDeclaration(modelManager,templateConceptFqn);
    }

    async initialize() {
        await this.compiler.initialize();
        this.userCodeLine = undefined;
    }

    /**
     * Returns the line, as reported in diagnostics, on which the user code of a
     * generated function starts. It is measured by compiling a known error, because
     * the number depends on the model and on the lines twoslash strips. The result
     * is cached until initialize is called again.
     * @returns {number|undefined} the first line of user code, if it could be measured
     */
    private getUserCodeLine(): number | undefined {
        if(this.userCodeLine === undefined) {
            const probe = writeFunctionToString(this.templateClass, 'probe', 'any', '__probe__');
            const error = this.compiler.compile(probe).errors.find(e => e.renderedMessage.includes('__probe__'));
            this.userCodeLine = error?.line;
        }
        return this.userCodeLine;
    }

    /**
     * Converts diagnostic positions from the generated TypeScript file to positions
     * in the user's code. A position is removed if it is not inside the user code,
     * or if the start of the user code could not be measured.
     *
     * Coordinates: line is 1-based and character is 0-based, with line breaks as
     * in getLineStarts. start is a 0-based offset into the user code exactly as
     * supplied (CompilerError.code). length is left as the compiler reported it,
     * unless the error is on an inserted `return`: it is then the length of the
     * expression that follows.
     * An error reported after the user code, such as for an unclosed brace, is
     * moved to the end of the code, ignoring trailing whitespace.
     * @param {string} code - the user code
     * @param {any[]} errors - the diagnostics for the generated file
     * @returns {any[]} the diagnostics with positions relative to the user code
     */
    private toUserPositions(code: string, errors: CompilerError['errors']): CompilerError['errors'] {
        const firstLine = this.getUserCodeLine();
        const wrapped = wrapExpression(this.compiler.ts, code);
        const wrappedStarts = getLineStarts(wrapped.code);
        const codeStarts = getLineStarts(code);
        const leading = code.length - code.trimStart().length;

        return errors.map(error => {
            const { line, character } = error;
            if(firstLine === undefined || line === undefined || character === undefined || line < firstLine) {
                return { ...error, start: undefined, line: undefined, character: undefined };
            }
            // offset within the wrapped code; only its first line is indented
            const index = line - firstLine;
            const column = index === 0 ? Math.max(0, character - USER_CODE_INDENT.length) : character;
            let offset = Math.min((wrappedStarts[index] ?? wrapped.code.length) + column, wrapped.code.length);
            // discount any text added by the wrapping
            const { insertedAt, insertedLength, exprLength } = wrapped;
            const onInsertedText = insertedAt !== undefined && insertedLength !== undefined
                && offset >= insertedAt && offset < insertedAt + insertedLength;
            if(insertedAt !== undefined && insertedLength !== undefined && offset > insertedAt) {
                offset = Math.max(insertedAt, offset - insertedLength);
            }
            const start = leading + offset;
            const userLine = codeStarts.filter(lineStart => lineStart <= start).length;
            return {
                ...error,
                length: onInsertedText ? exprLength : error.length,
                start,
                line: userLine,
                character: start - codeStarts[userLine - 1],
            };
        });
    }

    compile(templateJson: any) : any {
        const namedTemplateMark = nameUserCode(templateJson);
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        const that = this;
        const errors = Array<CompilerError>();
        const compiled = traverse(namedTemplateMark).map(function (x) {
            if (x && CODE_NODES.includes(x.$class)) {
                if (x.code) {  // formula
                    checkCode(x.code);
                    const result = that.compiler.compile(writeFunctionToString(that.templateClass, x.name, 'any', x.code.contents, that.compiler.ts));
                    if(result.errors.length === 0) {
                        x.code.contents = result.code;
                        x.code.type = CodeType.ES_2020;
                        this.update(x);
                    }
                    else {
                        errors.push({
                            nodeId: x.name,
                            code: x.code.contents,
                            errors: that.toUserPositions(x.code.contents, result.errors)
                        });
                    }
                }
                else if (x.condition) {  // condition or clause (boolean condition)
                    checkCode(x.condition);
                    const result = that.compiler.compile(writeFunctionToString(that.templateClass, x.functionName, 'boolean', x.condition.contents, that.compiler.ts));
                    if(result.errors.length === 0) {
                        x.condition.contents = result.code;
                        x.condition.type = CodeType.ES_2020;
                        this.update(x);
                    }
                    else {
                        errors.push({
                            nodeId: x.functionName,
                            code: x.condition.contents,
                            errors: that.toUserPositions(x.condition.contents, result.errors)
                        });
                    }
                }
            }
        });

        if(errors.length === 0) {
            return compiled;
        }
        else {
            throw new TemplateCompilationError(errors);
        }
    }
}
