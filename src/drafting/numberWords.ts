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
 * Returns the main region of a language, so that a locale to-words does not
 * support resolves to the language's usual spelling instead of whichever
 * variant happens to be listed first. For fr that is FR, which keeps fr-CA on
 * Soixante-dix rather than the Belgian Septante.
 * @param {string} language a language subtag, e.g. fr
 * @returns {string|undefined} the region subtag, e.g. FR
 */
function mainRegion(language:string) : string|undefined {
    try {
        return new Intl.Locale(language).maximize().region;
    } catch {
        return undefined;
    }
}

/**
 * Normalises the case of a locale so case variants such as en-in resolve to
 * the same to-words locale as en-IN. A locale Intl.Locale rejects is returned
 * unchanged, so the existing fallback and unsupported-locale error handle it.
 * @param {string} locale a locale code, e.g. en-in
 * @returns {string} the canonical locale code, e.g. en-IN
 */
function normalizeLocale(locale:string) : string {
    try {
        return new Intl.Locale(locale).toString();
    } catch {
        return locale;
    }
}

/**
 * Picks the to-words locale used to draft a number as words.
 *
 * An exact match wins, ignoring case, so en-in resolves like en-IN. A locale
 * that to-words does not support, such as fr-CA, falls back to the supported
 * locale for the same language in the language's main region, and to the first
 * supported locale for the language when there is none. A language to-words has
 * no locale for, such as de or ja, throws instead of drafting in the default
 * locale, so an unsupported locale never produces words in a language the
 * caller did not ask for.
 * @param {string} [locale] the generation locale, e.g. en-US
 * @returns {string} a locale code that to-words supports
 * @throws {Error} when to-words has no locale for the language of the locale
 */
export function resolveNumberWordsLocale(locale?:string) : string {
    if (!locale) {
        return DefaultNumberWordsLocale;
    }
    const normalized = normalizeLocale(locale);
    if (supportedLocales.includes(normalized)) {
        return normalized;
    }
    const language = normalized.split(/[-_]/)[0].toLowerCase();
    const sameLanguage = supportedLocales.filter(
        (supported) => supported.split('-')[0].toLowerCase() === language
    );
    if (sameLanguage.length === 0) {
        throw new Error(
            `Unsupported number words locale '${locale}': to-words has no locale for the language '${language}'. Supported locales are: ${supportedLocales.join(', ')}.`
        );
    }
    const region = mainRegion(language);
    if (region) {
        const mainVariant = sameLanguage.find(
            (supported) => (supported.split('-')[1] || '').toUpperCase() === region
        );
        if (mainVariant) {
            return mainVariant;
        }
    }
    return sameLanguage[0];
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
