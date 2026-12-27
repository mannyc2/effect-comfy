/**
 * Values that a caller gives as `unknown` and that are sent as JSON: a node's
 * inputs, `extra_data`, an asset's metadata.
 */
import { Option, Predicate, Schema, SchemaGetter } from "effect"

// The JSON that what is `sent` of a value becomes, held to `json`.
const asWritten = <A>(json: typeof Schema.Json, sent: (value: Option.Option<A>) => Option.Option<unknown>) =>
  Schema.link<A>()(json, {
    decode: SchemaGetter.passthrough({ strict: false }),
    encode: SchemaGetter.compose(
      SchemaGetter.transformOptional((value: Option.Option<A>) => sent(value)),
      SchemaGetter.compose(SchemaGetter.stringifyJson(), SchemaGetter.parseJson())
    )
  })

/**
 * Any value. It becomes JSON as `JSON.stringify` writes it, which is how a client
 * sends it to ComfyUI itself: `null` for a number that is not finite, what
 * `toJSON` gives for a `Date`, and no key for one whose value is `undefined`.
 * `Schema.Unknown` refuses those values, so a call that works with one ComfyUI
 * would fail behind a host, in a recording and in a dry run.
 */
export const JsonValue = Schema.declare((_value: unknown): _value is unknown => true, {
  toCodecJson: () =>
    asWritten<unknown>(Schema.Json, (value) => Option.filter(value, (given) => Predicate.isNotUndefined(given)))
})

/**
 * A value of a call that has the type and the JSON Schema of `schema`, and that
 * the call's handler checks (`checkWorkflow.ts`). A client checks what it is
 * given before the handler sees it, and dies of a value that does not fit with
 * no word on what is wrong; a host's client would get the same as a defect.
 */
export const checkedByHandler = <S extends Schema.Constraint>(schema: S) =>
  Schema.declare((_value: unknown): _value is S["Type"] => true, {
    toCodecJson: () =>
      asWritten<S["Type"]>(
        Schema.Json.check(
          Schema.makeFilter(() => true, { toJsonSchema: () => [Schema.toJsonSchemaDocument(schema).schema, true] })
        ),
        // A host refuses a call that lacks a value before its handler sees it.
        (value) => Option.map(value, (given) => given ?? null)
      )
  })

/** Values by name, each of which becomes JSON as `JSON.stringify` writes it. */
export const JsonRecord = Schema.Record(Schema.String, JsonValue)

const encodeJson = Schema.encodeUnknownOption(Schema.toCodecJson(JsonValue))

/** The JSON that `value` becomes, which a host gets in its place, or `value` when it becomes none. */
export const asJson = (value: unknown): unknown => Option.getOrElse(encodeJson(value), () => value)
