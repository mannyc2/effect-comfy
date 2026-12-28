/**
 * Values that a caller gives as `unknown` and that are sent as JSON: a node's
 * inputs, `extra_data`, an asset's metadata.
 */
import { Option, Predicate, Schema, SchemaGetter } from "effect"

// The JSON that a value becomes. `JSON.stringify` leaves a key out when it has no
// word for its value: `undefined`, a function, a symbol, or what has a `toJSON`
// that gives one. The value is `none` then.
const asWritten = (none: Option.Option<null>) => ({
  decode: SchemaGetter.passthrough<unknown, Schema.Json>({ strict: false }),
  encode: SchemaGetter.transform((value: unknown) => ({ value })).pipe(
    SchemaGetter.compose(SchemaGetter.stringifyJson()),
    SchemaGetter.compose(SchemaGetter.parseJson()),
    SchemaGetter.compose(
      SchemaGetter.transformOptional((written: Option.Option<unknown>) =>
        Option.flatMap(written, (keyed) => (Predicate.hasProperty(keyed, "value") ? Option.some(keyed.value) : none))
      )
    ),
    SchemaGetter.compose(SchemaGetter.passthrough<Schema.Json, unknown>({ strict: false }))
  )
})

/**
 * Any value. It becomes JSON as `JSON.stringify` writes it, which is how a client
 * sends it to ComfyUI itself: `null` for a number that is not finite, what
 * `toJSON` gives for a `Date`, and no key for one whose value is `undefined` or a function.
 * `Schema.Unknown` refuses those values, so a call that works with one ComfyUI
 * would fail behind a host, in a recording and in a dry run.
 */
export const JsonValue = Schema.declare((_value: unknown): _value is unknown => true, {
  toCodecJson: () => Schema.link<unknown>()(Schema.Json, asWritten(Option.none()))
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
      Schema.link<S["Type"]>()(
        Schema.Json.check(
          Schema.makeFilter(() => true, { toJsonSchema: () => [Schema.toJsonSchemaDocument(schema).schema, true] })
        ),
        // A host refuses a call that lacks a value before its handler sees it.
        asWritten(Option.some(null))
      )
  })

/** Values by name, each of which becomes JSON as `JSON.stringify` writes it. */
export const JsonRecord = Schema.Record(Schema.String, JsonValue)

const given = asWritten(Option.some(null))

/**
 * Values by the name of what they are for, which the call's handler checks. One that
 * JSON has no word for is `null`, which the handler refuses: without its key, the
 * call would go on as if nothing had been given. Only `undefined` means that.
 */
export const GivenRecord = Schema.Record(
  Schema.String,
  Schema.declare((_value: unknown): _value is unknown => true, {
    toCodecJson: () =>
      Schema.link<unknown>()(Schema.Json, {
        decode: given.decode,
        encode: SchemaGetter.transformOptional((value: Option.Option<unknown>) =>
          Option.filter(value, (it) => Predicate.isNotUndefined(it))
        ).pipe(SchemaGetter.compose(given.encode))
      })
  })
)

const encodeJson = Schema.encodeUnknownOption(Schema.toCodecJson(JsonValue))

/** The JSON that `value` becomes, which a host gets in its place, or `value` when it becomes none. */
export const asJson = (value: unknown): unknown => Option.getOrElse(encodeJson(value), () => value)
