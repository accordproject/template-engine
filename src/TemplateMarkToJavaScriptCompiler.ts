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
import { getTemplateClassDeclaration, nameUserCode, writeFunctionToString } from './utils';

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

    constructor(modelManager: ModelManager, templateConceptFqn?: string, userLogicSymbols: string[] = []) {
        this.modelManager = modelManager;
        this.compiler = new TypeScriptToJavaScriptCompiler(modelManager,templateConceptFqn,userLogicSymbols,true);
        this.templateClass = getTemplateClassDeclaration(modelManager,templateConceptFqn);
    }

    async initialize() {
        await this.compiler.initialize();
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
                            errors: result.errors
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
                            errors: result.errors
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
