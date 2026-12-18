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

import { Temporal as TemporalPolyfill } from '@js-temporal/polyfill';

/**
 * The Temporal classes that formulas and conditions can use. `Now` is left
 * out: it reads the host clock and ignores the `now` generation option, so
 * formulas use `temporalNow` instead (#228).
 */
export type FormulaTemporal = Pick<typeof TemporalPolyfill,
    'Instant' | 'ZonedDateTime' | 'PlainDate' | 'PlainTime' | 'PlainDateTime' |
    'PlainYearMonth' | 'PlainMonthDay' | 'Duration'>;

/**
 * The TC39 Temporal API that is exposed to template formulas and conditions as
 * `Temporal`. It is always the pinned @js-temporal/polyfill, never the runtime's
 * built-in implementation, so that every host runs the same Temporal code
 * (built-in implementations still differ in small ways). Results for a named
 * time zone still depend on the host's time-zone data, which the polyfill reads
 * through `Intl.DateTimeFormat`. The object is
 * frozen and lists its classes one by one: spreading the namespace would not
 * work, because a built-in namespace's properties are not enumerable.
 */
export const Temporal: FormulaTemporal = Object.freeze({
    Instant: TemporalPolyfill.Instant,
    ZonedDateTime: TemporalPolyfill.ZonedDateTime,
    PlainDate: TemporalPolyfill.PlainDate,
    PlainTime: TemporalPolyfill.PlainTime,
    PlainDateTime: TemporalPolyfill.PlainDateTime,
    PlainYearMonth: TemporalPolyfill.PlainYearMonth,
    PlainMonthDay: TemporalPolyfill.PlainMonthDay,
    Duration: TemporalPolyfill.Duration,
});
