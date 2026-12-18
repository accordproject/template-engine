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

import { draftDoubleFormat } from '../Double/format';
import { NumberDraftFormat } from '../DraftFormat';

/**
 * Creates a drafter for Integer
 * @param {number} value - the integer
 * @returns {string} the text
 */
export function draftInteger(value:number) : string {
    return '' + value;
}

/**
 * Creates a drafter for a formatted Integer
 * @param {number} value - the Integer
 * @param {NumberDraftFormat} format - the format
 * @returns {string} formatted integer value as string
 */
export function draftIntegerFormat(value:number,format:NumberDraftFormat) : string {
    return draftDoubleFormat(value, format);
}