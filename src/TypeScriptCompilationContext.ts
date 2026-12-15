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
import { ClassDeclaration, ModelManager } from '@accordproject/concerto-core';
import { CodeGen } from '@accordproject/concerto-codegen';
import { InMemoryWriter } from '@accordproject/concerto-util';
import {
    getTemplateClassDeclaration,
    getAssignableConcreteTypes,
    RUNTIME_STATE_FQN,
    RUNTIME_REQUEST_FQN,
    RUNTIME_RESPONSE_FQN,
    BASE_EVENT_FQN,
} from './utils';
import { SMART_LEGAL_CONTRACT_SOURCE } from './runtime/smartLegalContract';

/** The TypeScript types that stand for each runtime base in one template's compilation. */
export type RuntimeBounds = {
    state: string;
    request: string;
    response: string;
    event: string;
};

const RUNTIME_BOUNDS_BLOCK = /^\/\/ @runtime-bounds-start$[\s\S]*?^\/\/ @runtime-bounds-end$/m;

/**
 * Turns the source of src/slc/SmartLegalContract.ts into the declarations that
 * template logic is compiled against: the runtime bounds block is replaced by the
 * given types, comments are dropped, and so are `export` keywords, because the
 * declarations are inlined into the template's own module and must not become
 * part of its exports. The concrete types assignable to each runtime base (the base
 * itself, when concrete, plus its subclasses; never when the base is absent) are
 * used as the state type-parameter bound, the request parameter, the result type
 * and the emitted event type: a type that is structurally incompatible with the
 * base (e.g. a plain concept lacking $timestamp used as a response/event) fails to
 * compile. State is enforced nominally at runtime instead.
 * @param {string} source the source of src/slc/SmartLegalContract.ts
 * @param {RuntimeBounds} bounds the types to use for each runtime base
 * @returns {string} the declarations, as a TypeScript source string
 */
export function toRuntimeDeclarations(source: string, bounds: RuntimeBounds): string {
    if (!RUNTIME_BOUNDS_BLOCK.test(source.replace(/\r\n?/g, '\n'))) {
        throw new Error('SmartLegalContract.ts has no @runtime-bounds-start/@runtime-bounds-end block');
    }
    const runtimeBounds = [
        `type RuntimeState = ${bounds.state};`,
        `type RuntimeRequest = ${bounds.request};`,
        `type RuntimeResponse = ${bounds.response};`,
        `type RuntimeEvent = ${bounds.event};`,
    ].join('\n');
    // Normalize line endings first: on a CRLF checkout the patterns below would not
    // consume the \r before each \n, so comments would be kept.
    return source
        .replace(/\r\n?/g, '\n')
        .replace(RUNTIME_BOUNDS_BLOCK, () => runtimeBounds)
        .replace(/^\s*\/\*[\s\S]*?\*\/[ \t]*\n/gm, '')
        .replace(/^\s*\/\/.*\n/gm, '')
        .replace(/^export /gm, '')
        .replace(/\n{2,}/g, '\n')
        .trim();
}

/**
 * This class creates the typescript types
 * required to compile Typescript expressions (used in
 * formulae, conditions and clauses) to JavaScript. It uses
 * these to create a compilation context for '@typescript/twoslash'
 * which is used to compile the typescript code.
 */
export class TypeScriptCompilationContext {

    modelManager:ModelManager;
    templateClass:ClassDeclaration;
    userLogicSymbols: string[];
    formulas: boolean;

    /**
     * @param {ModelManager} modelManager the model manager
     * @param {string} [templateConceptFqn] the template concept
     * @param {string[]} [userLogicSymbols] top-level symbols of the template logic
     * @param {boolean} [formulas] whether the context is for formulas and conditions,
     * which can use `Temporal`. Template logic cannot: it runs as a module that has
     * no binding for it.
     */
    constructor(modelManager:ModelManager,templateConceptFqn?: string, userLogicSymbols: string[] = [], formulas = false) {
        this.modelManager = modelManager;
        this.templateClass = getTemplateClassDeclaration(this.modelManager, templateConceptFqn);
        this.userLogicSymbols = userLogicSymbols;
        this.formulas = formulas;
    }

    getTypeScriptFiles() : Record<string,string> {
        const result:Record<string,string> = {};

        const visitor = new CodeGen.TypescriptVisitor();
        const writer = new InMemoryWriter();

        const params = {
            fileWriter: writer
        };
        this.modelManager.accept(visitor, params);
        writer.getFilesInMemory().forEach( (value: string, key: string) => {
            result[key] = value;
        });
        return result;
    }

    /**
     * Builds a TypeScript union type over the concrete types assignable to a runtime
     * base type (the base itself, when concrete, plus its subclasses), along with the
     * imports required to reference them. Because the base is included, using the bare
     * base type or any subclass type-checks. A plain concept that does not extend the
     * base is still rejected structurally where the base carries a distinguishing member
     * (Response/Event require `$timestamp`); State carries only `$identifier`, so a
     * concept-shaped state is admitted here and instead enforced nominally at runtime
     * (see TemplateArchiveProcessor.assertRuntimeHierarchy). When the base type is absent
     * the union is `never`.
     * @param {string} baseFqn the fully-qualified name of the runtime base type
     * @param {string} aliasPrefix a unique prefix for the imported type aliases
     * @returns {{imports: string, union: string}} the import statements and union type
     */
    private buildRuntimeUnion(baseFqn: string, aliasPrefix: string) : {imports: string, union: string} {
        const types = getAssignableConcreteTypes(this.modelManager, baseFqn);
        if (types.length === 0) {
            return { imports: '', union: 'never' };
        }
        const imports:string[] = [];
        const members:string[] = [];
        types.forEach((decl, index) => {
            const alias = `${aliasPrefix}${index}`;
            imports.push(`import type { I${decl.getName()} as ${alias} } from './generated/${decl.getNamespace()}';`);
            members.push(alias);
        });
        return { imports: imports.join('\n'), union: members.join(' | ') };
    }

    /**
     * Emits the runtime SmartLegalContract declarations (IConcept, TemplateLogic, etc.)
     * with the State / Request / Response / Event type positions bound to the model-derived
     * Runtime* unions (the concrete base type plus its subclasses; see buildRuntimeUnion).
     * Because the concrete base is included, using the bare base type or a subclass
     * type-checks. Types that are structurally incompatible with the base still fail here
     * (Response/Event require `$timestamp`); State carries only `$identifier`, so a
     * concept-shaped state type-checks and is instead enforced nominally at runtime (see
     * TemplateArchiveProcessor.assertRuntimeHierarchy).
     * @returns {string} the runtime declarations, as a TypeScript source string
     */
    private getRuntimeDeclarations() : string {
        const state = this.buildRuntimeUnion(RUNTIME_STATE_FQN, '__RtState');
        const request = this.buildRuntimeUnion(RUNTIME_REQUEST_FQN, '__RtRequest');
        const response = this.buildRuntimeUnion(RUNTIME_RESPONSE_FQN, '__RtResponse');
        const event = this.buildRuntimeUnion(BASE_EVENT_FQN, '__RtEvent');

        return `
${state.imports}
${request.imports}
${response.imports}
${event.imports}

// Runtime declarations injected by the template engine: src/slc/SmartLegalContract.ts,
// with the Runtime* types derived from the template's Concerto model so that the type
// checker enforces the runtime State / Request / Response / Event class hierarchies.
${toRuntimeDeclarations(SMART_LEGAL_CONTRACT_SOURCE, {
        state: state.union,
        request: request.union,
        response: response.union,
        event: event.union,
    })}
`;
    }

    getCompilationContext() : string {
        const files = this.getTypeScriptFiles();

        let result = '';

        // Emit the generated model files under a `generated/` folder so that the
        // template logic's own `./generated/<namespace>` imports resolve inside the
        // twoslash virtual filesystem. Without this the model types resolve to `any`
        // and no type checking (including the State/Obligation hierarchy) can occur.
        Object.keys(files).forEach( key => {
            const content = files[key];
            result += `
// @filename: generated/${key}
${content}
`;
        });

        result += `
// @filename: code.ts
import * as TemplateModel from './generated/${this.templateClass.getNamespace()}';
import dayjs from 'dayjs';
import jp from 'jsonpath';
${this.getRuntimeDeclarations()}
type GenerationOptions = {
    now?:string,
    locale?:string
}
`;
        // Formulas are called with Temporal as an argument (userFunction.ts), so
        // they need only its type. An import here would be emitted into the
        // compiled code, which the data: URL module loader cannot resolve.
        if (this.formulas) {
            // the same classes as src/temporal.ts exposes, without Temporal.Now
            result += 'declare const Temporal: Pick<typeof import(\'@js-temporal/polyfill\').Temporal, ' +
                '\'Instant\' | \'ZonedDateTime\' | \'PlainDate\' | \'PlainTime\' | \'PlainDateTime\' | ' +
                '\'PlainYearMonth\' | \'PlainMonthDay\' | \'Duration\'>;\n';
        }
        // Ambient declarations for top-level symbols in the template's
        // logic/logic.ts so formula expressions like {{% helperFn(...) %}}
        // type-check. At runtime the formula evaluator prepends the
        // compiled logic JS, so the same symbols resolve to real values.
        if (this.userLogicSymbols.length > 0) {
            result += '\n';
            this.userLogicSymbols.forEach(name => {
                result += `declare const ${name}: any;\n`;
            });
        }
        return result;
    }
}
