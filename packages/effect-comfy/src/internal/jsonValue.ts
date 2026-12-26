/**
 * Values that a caller gives as `unknown` and that are sent as JSON: a node's
 * inputs, `extra_data`, an asset's metadata.
 */
import { Option, Predicate, Schema, SchemaGetter } from "effect"

/**
 * Any value. It becomes JSON as `JSON.stringify` writes it, which is how a client
 * sends it to ComfyUI itself: `null` for a number that is not finite, what
 * `toJSON` gives for a `Date`, and no key for one whose value is `undefined`.
 * `Schema.Unknown` refuses those values, so a call that works with one ComfyUI
 * would fail behind a host, in a recording and in a dry run.
 */
export const JsonValue = Schema.declare((_value: unknown): _value is unknown => true, {
  toCodecJson: () =>
    Schema.link<unknown>()(Schema.Json, {
      decode: SchemaGetter.passthrough({ strict: false }),
      encode: SchemaGetter.compose(
        SchemaGetter.transformOptional((value: Option.Option<unknown>) =>
          Option.filter(value, (given) => Predicate.isNotUndefined(given))
        ),
        SchemaGetter.compose(SchemaGetter.stringifyJson(), SchemaGetter.parseJson())
      )
    })
})

/** Values by name, each of which becomes JSON as `JSON.stringify` writes it. */
export const JsonRecord = Schema.Record(Schema.String, JsonValue)

const encodeJson = Schema.encodeUnknownOption(Schema.toCodecJson(JsonValue))

/** The JSON that `value` becomes, which a host gets in its place, or `value` when it becomes none. */
export const asJson = (value: unknown): unknown => Option.getOrElse(encodeJson(value), () => value)
