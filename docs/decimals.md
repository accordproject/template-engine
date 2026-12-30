# Exact amounts

Status: draft. This is the exact-amounts part of
[#228](https://github.com/accordproject/template-engine/issues/228).

Money in an agreement must come out the same, to the last unit, on every engine and on
replay. A JavaScript `number` can't promise that: it loses precision above 2^53, and
`0.1 + 0.2` is not `0.3`. The [Agreement 1.0 draft](https://docs.accordproject.org/agreement-quarter)
therefore uses `org.accordproject.money@1.0.0.PreciseAmount` for all money, and leaves its
canonical form and arithmetic to #228. This page defines both. The implementation is
`src/stdlib/PreciseAmount.ts`, exported as `preciseAmount`.

## The value

```
concept PreciseAmount {
  o BigInteger unscaledValue   // scalar BigInteger extends String regex=/^(0|-?[1-9][0-9]*)$/
  o Unit unit                  // { code, scheme?, identifier?, scale }
}
```

The value is `unscaledValue × 10^-scale`. USD 1234.50 is
`{ "unscaledValue": "123450", "unit": { "code": "USD", "scheme": "iso4217", "scale": 2 } }`.

## Canonical form

- `unscaledValue` is the only spelling the `BigInteger` regex allows: no leading zeros,
  no `+`, and no `-0`. Zero is `"0"`.
- An amount keeps its unit's scale, so trailing zeros count: USD 1.50 is `"150"` at
  scale 2, never `"15"` at scale 1.
- `canonicalize(amount)` checks an amount and keeps only the fields of the model
  (`$class`, `unscaledValue`, and the unit's `$class`, `code`, `scheme`, `identifier` and
  `scale`). A missing `scheme` becomes the model's default, `iso4217`. Serialised as RFC 8785 JSON, like the rest of a vector, the same amount then
  has the same bytes on every engine.

## Units never mix

Two amounts combine only if their units have the same `code`, `scheme`, `identifier`
and `scale`. Anything else is a `UNIT_MISMATCH` error, including the same code with a
different scheme or token identifier. Converting between currencies takes a rate, which
is a fact from the host, not something the arithmetic guesses.

### Where the default scheme is filled in

The model declares `o String scheme default="iso4217"`, so an amount without a scheme
means `iso4217`. That is filled in at the boundary, never by the arithmetic:

- **Concerto** does it when it validates an amount, so template data, requests and state
  that went through Concerto already have a scheme.
- **`canonicalize`** does the same for an amount Concerto has not seen, such as one built
  in logic. `canonicalize(amount)` equals the canonical form of its Concerto round trip.

Every other operation compares units as they are. Adding an amount without a scheme to a
validated one is a `UNIT_MISMATCH` until it is canonicalized. Spell the scheme in lower
case: `ISO4217` is a different scheme, and `canonicalize` does not change it.

## Rounding

Rounding is never silent. An operation whose exact result does not fit the result's
scale needs a rounding mode, and the mode `UNNECESSARY`, the default where a mode is
optional, throws `ROUNDING_NECESSARY` instead of rounding. Division always names its mode.

The modes are Java's `BigDecimal` modes, which most languages also have:

| Mode | Rounds | 2.5 | -2.5 | 1.6 | -1.1 |
| --- | --- | --- | --- | --- | --- |
| `UP` | away from zero | 3 | -3 | 2 | -2 |
| `DOWN` | towards zero | 2 | -2 | 1 | -1 |
| `CEILING` | towards +∞ | 3 | -2 | 2 | -1 |
| `FLOOR` | towards -∞ | 2 | -3 | 1 | -2 |
| `HALF_UP` | to nearest, ties away from zero | 3 | -3 | 2 | -1 |
| `HALF_DOWN` | to nearest, ties towards zero | 2 | -2 | 2 | -1 |
| `HALF_EVEN` | to nearest, ties to even | 2 | -2 | 2 | -1 |
| `UNNECESSARY` | must be exact | error | error | error | error |

## Operations

| Operation | Result |
| --- | --- |
| `add(a, b)`, `subtract(a, b)` | an amount in the shared unit |
| `negate(a)`, `abs(a)` | an amount |
| `compare(a, b)` | `-1`, `0` or `1` |
| `multiply(a, factor, mode?)` | `a × factor` at a's scale; `factor` is a decimal string such as `"1.05"` |
| `divide(a, divisor, mode)` | `a ÷ divisor` at a's scale |
| `ratio(a, b, scale, mode)` | `a ÷ b` for two amounts in one unit, as a decimal string |
| `rescale(a, scale, mode?)` | the amount at another scale; shrinking the scale rounds |
| `allocate(a, weights)` | parts in proportion to `weights` that add up to `a` exactly |
| `fromDecimalString(text, unit, mode?)` | an amount from a decimal such as `"12.5"` |
| `toDecimalString(a)` | a decimal with exactly `scale` digits after the point |
| `canonicalize(a)` | the amount in canonical form |

`allocate` rounds each part towards zero, then gives the units left over, one each, to
the parts with the largest remainders, with ties going to the earlier part. USD 100.00
split three ways is 33.34, 33.33 and 33.33. Factors, divisors and weights are decimal
strings matching `^-?(0|[1-9][0-9]*)(\.[0-9]+)?$`, never `number`s.

Commas are rejected, not ignored. `12,50` is 12.50 in much of the world, and dropping the
comma would make it 1250.

Every failure is a `PreciseAmountError` with a `code`: `INVALID_AMOUNT`, `UNIT_MISMATCH`,
`ROUNDING_NECESSARY` or `DIVISION_BY_ZERO`. Thrown from template logic, it ends the step
in a Fault, like any other uncaught error.

## The primitive suite

[`test/primitives/precise-amount.json`](../test/primitives/precise-amount.json) is the
decimal suite the Agreement 1.0 draft asks for: engine-independent JSON in which each
case is `{ id, op, args, expect }`, and `expect` is `{ value }` or `{ error }` with an
error code. It covers every rounding mode on the table above (both signs, ties and
exact values), values beyond 2^53 including an 18-decimal amount, every operation and
every error code. Another engine runs it with its own runner, as
`test/primitives/PreciseAmount.test.ts` does here.

## Not covered yet

- **Calling it from template logic.** Logic can't import engine modules today. That
  needs module support in logic (#50) or a prelude the compiler adds, like the
  `TemplateLogic` stub.
- **A lint warning on `Double`** in template data and state, which #228 also proposes.
- **Locale formatting** of amounts (`formatAmount(a, pattern)`), which belongs with the
  locale-formatting part of #228.
