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

import { LOCALES, ToWords } from 'to-words';

/**
 * The locale used to draft numbers as words when no locale is supplied.
 * to-words defaults to this one, and the engine has always drafted in it.
 */
export const DefaultNumberWordsLocale = 'en-IN';

const supportedLocales:string[] = Object.keys(LOCALES);
const converters:Map<string, ToWords> = new Map<string, ToWords>();

/**
 * Picks the to-words locale used to draft a number as words.
 *
 * An exact match wins. A locale that to-words does not support, such as
 * fr-CA, falls back to a supported locale for the same language so that the
 * number is still drafted in that language. Anything else keeps the default.
 * @param {string} [locale] the generation locale, e.g. en-US
 * @returns {string} a locale code that to-words supports
 */
export function resolveNumberWordsLocale(locale?:string) : string {
    if (!locale) {
        return DefaultNumberWordsLocale;
    }
    if (supportedLocales.includes(locale)) {
        return locale;
    }
    const language = locale.split(/[-_]/)[0].toLowerCase();
    const sameLanguage = supportedLocales.find(
        (supported) => supported.split('-')[0].toLowerCase() === language
    );
    return sameLanguage || DefaultNumberWordsLocale;
}

/**
 * Returns a number to words converter for a locale, reusing the converter
 * once it has been created.
 * @param {string} [locale] the generation locale, e.g. en-US
 * @returns {ToWords} the converter
 */
export function getNumberWordsConverter(locale?:string) : ToWords {
    const localeCode = resolveNumberWordsLocale(locale);
    let converter = converters.get(localeCode);
    if (!converter) {
        converter = new ToWords({ localeCode });
        converters.set(localeCode, converter);
    }
    return converter;
}
