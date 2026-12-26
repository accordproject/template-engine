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

import { Introspector, ModelUtil } from '@accordproject/concerto-core';
import { DraftFormat } from './DraftFormat';
import { drafterKey } from './index';

/**
 * Drafts a value of a custom type.
 * @param {*} value the value from the data, e.g. the JSON of a concept instance
 * @param {string} [format] the format given in the template, e.g. {{address as "short"}}
 * @param {string} [locale] the locale of the {{#join}}, else of the generation options
 * @returns {string} the text to write into the agreement
 */
export type Drafter = (value: any, format?: DraftFormat, locale?: string) => string;

/**
 * Drafters for custom types, keyed by fully-qualified type name. As for the built-in
 * drafters, names are matched on namespace, major version and type name.
 */
export class DrafterRegistry {
    private readonly drafters = new Map<string, Drafter>();

    /**
     * @param {Record<string, Drafter>} [drafters] drafters to register, by type name
     */
    constructor(drafters: Record<string, Drafter> = {}) {
        Object.entries(drafters).forEach(([typeName, drafter]) => this.register(typeName, drafter));
    }

    /** The number of registered drafters */
    get size(): number {
        return this.drafters.size;
    }

    /**
     * Registers a drafter, replacing any earlier one for the same type
     * @param {string} typeName the fully-qualified type name, e.g. org.example@1.0.0.Address
     * @param {Drafter} drafter the drafter
     * @throws {Error} if the type name is not fully-qualified, with a versioned namespace,
     * is one of concerto's own types, or the drafter is not a function
     */
    register(typeName: string, drafter: Drafter): void {
        // a model namespace must have a version, so a name without one could never match
        if (typeof typeName !== 'string' || !typeName || !ModelUtil.getNamespace(typeName).includes('@')) {
            throw new Error(`Cannot register a drafter for '${typeName}': expected a fully-qualified type name, such as 'org.example@1.0.0.Address'.`);
        }
        if (typeof drafter !== 'function') {
            throw new Error(`Cannot register a drafter for '${typeName}': the drafter must be a function.`);
        }
        // every concept and enum extends concerto's Concept, so a drafter for it would
        // also catch enums and the built-in types, and be given values it can't handle
        if (ModelUtil.getNamespace(typeName).startsWith('concerto@')) {
            throw new Error(`Cannot register a drafter for '${typeName}': concerto's own types cannot have a drafter.`);
        }
        this.drafters.set(drafterKey(typeName), drafter);
    }

    /**
     * Finds the drafter for a type, or else for its closest super type
     * @param {Introspector} introspector the introspector used to resolve super types
     * @param {string} typeName the fully-qualified type name
     * @returns {Drafter|undefined} the drafter, if one is registered
     */
    find(introspector: Introspector, typeName: string): Drafter | undefined {
        let name: string | null | undefined = typeName;
        while (name) {
            const drafter = this.drafters.get(drafterKey(name));
            if (drafter) {
                return drafter;
            }
            name = (introspector.getClassDeclaration(name) as any).getSuperType?.();
        }
        return undefined;
    }
}
