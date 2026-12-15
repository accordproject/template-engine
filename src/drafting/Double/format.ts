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
import {ToWords} from 'to-words';
import { NumberDraftFormat } from '../DraftFormat';
/**
 * Creates a drafter for Double
 * @param {number} value - the double
 * @returns {string} the text
 */
export function draftDoubleIEEE(value:number) : string {
    if (Math.floor(value) === value) {
        return (new Number(value)).toFixed(1); // Make sure there is always decimal point
    } else {
        return '' + value;
    }
}

/**
 * Creates a drafter for a formatted Double
 * @param {number} value - the Double
 * @param {NumberDraftFormat} format - the format
 * @returns {string} formatted double value as string
 */
export function draftDoubleFormat(value:number,format:NumberDraftFormat) : string {
    if(format==='text') {
        const converter:ToWords = new ToWords();
        const res:string=converter.convert(value);
        return res;
    } else {
        return format.replace(/0([^0])(?:0+)([^0])(0+)|0([^0])(0+)|(?<![0-9])0(?![0-9])/gi, function(_a, gSep1, gSep2, gDigits, sSep, sDigits){
            let sep1 = '';
            let sep2 = '';
            let digits = '';
            if (gSep1 !== undefined) {
                sep1 = gSep1;
                sep2 = gSep2;
                digits = gDigits;
            } else if (sSep !== undefined) {
                if (sDigits.length >= 2) {
                    sep2 = sSep;
                    digits = sDigits;
                } else {
                    sep1 = sSep;
                }
            }
            const len = digits ? digits.length : 0;
            const vs = value.toFixed(len);
            let res = '';
            if (sep2) {
                const d = vs.substring(vs.length - len);
                res += sep2 + d;
            }
            let i = vs.substring(0,vs.length - (len === 0 ? 0 : len+1));
            // Group the digits only. Leaving the minus sign in place would let it
            // be counted as a digit, so -123 would be grouped as -,123.
            const sign = i.startsWith('-') ? '-' : '';
            i = i.substring(sign.length);
            if (sep1) {
                while (i.length > 3) {
                    res = sep1 + i.substring(i.length - 3) + res;
                    i = i.substring(0, i.length - 3);
                }
            }
            return sign + i + res;
        });
    }
}