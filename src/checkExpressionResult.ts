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

/**
 * Rejects the result of a formula or condition that JSON would silently change:
 * a promise becomes {}, and NaN or Infinity become null.
 * @param {unknown} result the value returned by the expression
 * @throws {Error} if the result is a promise or a non-finite number
 */
export function checkExpressionResult(result: unknown): void {
    const promise = result as PromiseLike<unknown> | null | undefined;
    if (typeof promise?.then === 'function') {
        // handle a rejection, so that it cannot end the process
        promise.then(undefined, () => undefined);
        throw new Error('A formula or condition returned a Promise. Formulas and conditions must be synchronous.');
    }
    if (typeof result === 'number' && !Number.isFinite(result)) {
        throw new Error(`A formula or condition returned ${result}, which is not a finite number.`);
    }
}
