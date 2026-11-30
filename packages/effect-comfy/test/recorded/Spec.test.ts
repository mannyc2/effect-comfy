/**
 * Every request the recordings hold, against ComfyUI's own description of
 * its API: `openapi.yaml` in its source, recorded as `openapi.json`.
 *
 * The report, `__snapshots__/spec-<version>.txt`, lists where ComfyUI and
 * its spec disagree: a route or method the spec does not list, a status it
 * does not document, and a JSON body that does not decode with the schema it
 * gives, keys it does not name included. Each line is a gap in the spec, or a
 * place where the library relies on something the spec does not promise.
 * The schemas are read by Effect's own JSON Schema import
 * (`SchemaRepresentation.fromJsonSchemaDocument`), with every object whose
 * properties the spec names closed to other keys.
 */
import { NodeServices } from "@effect/platform-node"
import { layer } from "@effect/vitest"
import {
  Array,
  Effect,
  JsonPointer,
  JsonSchema,
  Layer,
  Option,
  Order,
  Predicate,
  Record,
  Result,
  Schema,
  SchemaIssue,
  SchemaRepresentation,
  String
} from "effect"
import * as Recording from "./Recording.ts"

// The parts of an OpenAPI document the report reads.
const JsonObject = Schema.Record(Schema.String, Schema.Unknown)
const Media = Schema.Record(Schema.String, Schema.Struct({ schema: Schema.optional(JsonObject) }))
const Operation = Schema.Struct({
  requestBody: Schema.optional(Schema.Struct({ content: Schema.optional(Media) })),
  responses: Schema.Record(Schema.String, Schema.Struct({ content: Schema.optional(Media) }))
})
type Operation = typeof Operation.Type
const OpenApi = Schema.Struct({
  openapi: Schema.String,
  paths: Schema.Record(Schema.String, JsonObject),
  components: Schema.Struct({ schemas: Schema.Record(Schema.String, JsonObject) })
})
type OpenApi = typeof OpenApi.Type
const decodeOperation = Schema.decodeUnknownOption(Operation)

// What merging an `allOf` reads of each part.
const ObjectPart = Schema.Struct({
  properties: JsonObject,
  required: Schema.optional(Schema.Array(Schema.String))
})
const decodeObjectPart = Schema.decodeUnknownOption(ObjectPart)

const segments = (path: string): ReadonlyArray<string> => String.split("/")(path)
const isParameter = (segment: string) => String.startsWith("{")(segment)

// Fewer `{parameter}` segments first, so `/api/jobs/cancel` wins over
// `/api/jobs/{job_id}`.
const byParameters = Order.mapInput(Order.Number, (path: string) =>
  Array.countBy(segments(path), (segment) => isParameter(segment))
)

/**
 * The spec's path for a request's: ComfyUI serves each route at `/x` and at
 * `/api/x`, and the spec lists `/api/x`.
 */
const route = (spec: { readonly paths: OpenApi["paths"] }, path: string): Option.Option<string> => {
  const wanted = segments(String.startsWith("/api/")(path) ? path : `/api${path}`)
  const matches = (template: ReadonlyArray<string>) =>
    template.length === wanted.length &&
    Array.every(Array.zip(template, wanted), ([part, got]) => part === got || (isParameter(part) && got !== ""))
  return Array.head(
    Array.sort(
      Array.filter(Record.keys(spec.paths), (template) => matches(segments(template))),
      byParameters
    )
  )
}

/**
 * Closes every object whose properties the spec names, so a key it does not
 * name fails to decode. An `allOf` of objects becomes one object first:
 * closing its parts one by one would refuse the keys of the others.
 */
const close = (definitions: JsonSchema.Definitions, schema: JsonSchema.JsonSchema): JsonSchema.JsonSchema => {
  const merged = Array.isArray(schema.allOf) && schema.allOf.length > 1 ? mergeAllOf(definitions, schema) : schema
  return Predicate.hasProperty(merged, "properties") && !Predicate.hasProperty(merged, "additionalProperties")
    ? { ...merged, additionalProperties: false }
    : merged
}

// The definition a `#/$defs/<name>` reference names.
const definitionAt = (definitions: JsonSchema.Definitions, ref: string): Option.Option<unknown> =>
  Option.flatMap(Option.fromUndefinedOr(JsonPointer.parseUriFragment(ref)), (path) =>
    path.length === 2 && path[0] === "$defs" ? Record.get(definitions, path[1] ?? "") : Option.none()
  )

const mergeAllOf = (definitions: JsonSchema.Definitions, schema: JsonSchema.JsonSchema): JsonSchema.JsonSchema => {
  const { allOf, ...rest } = schema
  const resolve = (part: unknown): Option.Option<unknown> =>
    Predicate.hasProperty(part, "$ref") && Predicate.isString(part.$ref)
      ? definitionAt(definitions, part.$ref)
      : Option.some(part)
  const parts = Option.all(
    Array.map(Array.isArray(allOf) ? allOf : [], (part) =>
      Option.flatMap(resolve(part), (resolved) => decodeObjectPart(resolved))
    )
  )
  return Option.match(parts, {
    onNone: () => schema,
    onSome: (objects) => ({
      ...rest,
      type: "object",
      properties: Record.fromEntries(Array.flatMap(objects, (part) => Record.toEntries(part.properties))),
      required: Array.dedupe(Array.flatMap(objects, (part) => part.required ?? []))
    })
  })
}

const formatter = SchemaIssue.makeFormatterStandardSchemaV1()

// A path into a body, with every array index as `[]`, so one issue repeated
// down a list is one line.
const showPath = (path: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }>) =>
  Array.join(
    Array.map(path, (segment) => {
      const key = Predicate.hasProperty(segment, "key") ? segment.key : segment
      return Predicate.isNumber(key) ? "[]" : Predicate.isString(key) ? key : key.toString()
    }),
    "."
  )

/**
 * The spec's schemas in JSON Schema Draft 2020-12, which Effect imports: its
 * component schemas converted once, each on its own (OpenAPI 3.0 has no
 * `$defs` to carry them), and a schema of an operation converted beside them.
 */
interface Draft {
  readonly openapi: string
  readonly paths: OpenApi["paths"]
  readonly document: (schema: JsonSchema.JsonSchema) => JsonSchema.Document<"draft-2020-12">
}

// Effect's converters and import throw on what they cannot translate.
const failure = (error: unknown) => (Predicate.isError(error) ? error.message : "an unknown failure")

const toDraft = (spec: OpenApi) =>
  Effect.try({
    try: (): Draft => {
      const convert = String.startsWith("3.0")(spec.openapi)
        ? (schema: JsonSchema.JsonSchema) => JsonSchema.fromSchemaOpenApi3_0(schema).schema
        : (schema: JsonSchema.JsonSchema) => JsonSchema.fromSchemaOpenApi3_1(schema).schema
      const definitions = Record.map(spec.components.schemas, (schema) => convert(schema))
      return {
        openapi: spec.openapi,
        paths: spec.paths,
        document: (schema) => ({ dialect: "draft-2020-12", schema: convert(schema), definitions })
      }
    },
    catch: (error) => `ComfyUI's OpenAPI document could not be converted: ${failure(error)}`
  })

/** Where `value` does not decode with the spec's `schema`, one issue each. */
const mismatches = Effect.fnUntraced(function* (draft: Draft, schema: JsonSchema.JsonSchema, value: unknown) {
  const imported = yield* Effect.try({
    try: () => {
      const document = draft.document(schema)
      return SchemaRepresentation.fromJsonSchemaDocument(document, {
        patterns: "ignore",
        onEnter: (node) => close(document.definitions, node)
      })
    },
    catch: (error) => failure(error)
  }).pipe(Effect.result)
  if (Result.isFailure(imported)) {
    return [`the spec's schema could not be read: ${imported.failure}`]
  }
  const decoded = Schema.decodeUnknownResult(Schema.make<Schema.Codec<unknown>>(imported.success.ast))(value, {
    errors: "all",
    onExcessProperty: "error"
  })
  return Result.match(decoded, {
    onSuccess: () => [],
    onFailure: (error) =>
      Array.map(formatter(error.issue).issues, ({ message, path }) => {
        const at = showPath(path ?? [])
        return at === "" ? message : `${at}: ${message}`
      })
  })
})

const jsonSchemaOf = (content: Operation["responses"][string]["content"]): Option.Option<JsonSchema.JsonSchema> =>
  Option.flatMap(Option.fromUndefinedOr(content), (media) =>
    Option.flatMap(Record.get(media, "application/json"), (json) => Option.fromUndefinedOr(json.schema))
  )

/** How one exchange disagrees with the spec, a line each. */
const disagreements = Effect.fnUntraced(function* (spec: Draft, exchange: Recording.Exchange) {
  const { method } = exchange.request
  const path = Array.headNonEmpty(String.split("?")(exchange.request.url))
  const found = route(spec, path)
  if (Option.isNone(found)) {
    return [`${method} ${path}: no such route in the spec`]
  }
  const at = `${method} ${found.value}`
  const operation = Option.flatMap(Record.get(spec.paths, found.value), (item) =>
    Option.flatMap(Record.get(item, String.toLowerCase(method)), (raw) => decodeOperation(raw))
  )
  if (Option.isNone(operation)) {
    return [`${at}: the spec lists no ${method}`]
  }
  const { status, body } = exchange.response
  const response = Option.orElse(Record.get(operation.value.responses, `${status}`), () =>
    Record.get(operation.value.responses, "default")
  )
  if (Option.isNone(response)) {
    return [`${at}: answered ${status}, which the spec does not document`]
  }
  const answered = Option.match(jsonOf(body), {
    onNone: () => Effect.succeed([]),
    onSome: (value) =>
      Option.match(jsonSchemaOf(response.value.content), {
        onNone: () => Effect.succeed([`${at} ${status}: answered JSON the spec does not describe`]),
        onSome: (schema) =>
          Effect.map(mismatches(spec, schema, value), (lines) => Array.map(lines, (line) => `${at} ${status}: ${line}`))
      })
  })
  const requestSchema = Option.flatMap(Option.fromUndefinedOr(operation.value.requestBody), (requestBody) =>
    jsonSchemaOf(requestBody.content)
  )
  const sent = Option.match(
    Option.all([
      Option.flatMap(Option.fromUndefinedOr(exchange.request.body), (sentBody) => jsonOf(sentBody)),
      requestSchema
    ]),
    {
      onNone: () => Effect.succeed([]),
      onSome: ([value, schema]) =>
        Effect.map(mismatches(spec, schema, value), (lines) => Array.map(lines, (line) => `${at} request: ${line}`))
    }
  )
  return Array.appendAll(yield* answered, yield* sent)
})

// A body kept as parsed JSON, and its value.
const jsonOf = (body: Recording.Body): Option.Option<unknown> =>
  Recording.Body.guards.Json(body) ? Option.some(body.value) : Option.none()

for (const version of Recording.recorded) {
  layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer)))(`ComfyUI ${version} spec`, (it) => {
    it.effect(
      "lists where ComfyUI answers otherwise than its OpenAPI document says",
      ({ expect }) =>
        Effect.gen(function* () {
          const recording = yield* Recording.Recording
          const spec = yield* Schema.decodeUnknownEffect(OpenApi)(yield* recording.spec)
          const draft = yield* toDraft(spec)
          const transcripts = yield* Effect.forEach(recording.manifest.scenarios, (scenario) =>
            recording.transcript(scenario)
          )
          const exchanges = [...recording.http, ...Array.flatMap(transcripts, (transcript) => transcript.exchanges)]
          // The client's WebSocket, which carries every prompt's progress.
          const messageTypes = Array.dedupe(
            Array.flatMap(transcripts, (transcript) =>
              Array.map(transcript.frames, (frame) => Recording.frameType(frame))
            )
          )
          const socket = Option.match(route(draft, "/ws"), {
            onNone: () => [`GET /ws: no such route in the spec (${messageTypes.length} message types received)`],
            onSome: () => []
          })
          const lines = Array.sort(
            Array.dedupe([
              ...socket,
              ...Array.flatten(yield* Effect.forEach(exchanges, (exchange) => disagreements(draft, exchange)))
            ]),
            Order.String
          )
          const report = Array.join(
            [
              `ComfyUI ${version}: OpenAPI ${spec.openapi}, ${Record.size(spec.paths)} paths; ${exchanges.length} exchanges recorded, ${lines.length} disagreements`,
              "",
              ...lines,
              ""
            ],
            "\n"
          )
          yield* Effect.promise(() => expect(report).toMatchFileSnapshot(`./__snapshots__/spec-${version}.txt`))
        }),
      { timeout: 120_000 }
    )
  })
}
