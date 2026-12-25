import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, FileSystem, Option, Path, Schema, Stream, String } from "effect"
import { FakeComfy, Samples } from "effect-comfy/testing"
import { ApiWorkflow, NodeSpec } from "effect-comfy/workflow"
import { Zip } from "effect/encoding"

import { refusalOf } from "../../src/program/refusal.ts"

const Asked = Schema.Struct({ prompt: ApiWorkflow.Nodes })
const Refused = Schema.Struct({
  error: Schema.Struct({
    type: Schema.String,
    message: Schema.String,
    details: Schema.String,
    extra_info: Schema.Record(Schema.String, Schema.Unknown)
  }),
  node_errors: Schema.Record(Schema.String, Schema.Unknown)
})
const Recorded = Schema.Array(
  Schema.Struct({
    name: Schema.String,
    request: Schema.Struct({ body: Schema.optional(Schema.Struct({ value: Schema.optional(Schema.Unknown) })) }),
    response: Schema.Struct({ body: Schema.Struct({ value: Schema.optional(Schema.Unknown) }) })
  })
)

/** What a ComfyUI 0.48.0 has and answered, as the library's own tests keep it. */
const recorded = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const at = (file: string) =>
    path.fromFileUrl(new URL(`../../../../packages/effect-comfy/test/fixtures/comfyui/0.48.0/${file}`, import.meta.url))
  const http = yield* fs.readFileString(yield* at("http.json"))
  const classes = yield* fs.stream(yield* at("recording.zip")).pipe(
    Stream.pipeThroughChannel(Zip.decode()),
    Stream.filter(({ header }) => header.path === "object_info.json"),
    Stream.mapEffect(({ body }) => Stream.mkString(Stream.decodeText(body))),
    Stream.mkString
  )
  return {
    answers: yield* Schema.decodeEffect(Schema.fromJsonString(Recorded))(http),
    classes: yield* Schema.decodeEffect(Schema.fromJsonString(NodeSpec.ObjectInfo))(classes)
  }
})

/** As it goes out to the one who asked, where what was left out is empty. */
const sent = (outcome: Option.Option<FakeComfy.Outcome>) =>
  Option.map(
    Option.filter(outcome, (each) => FakeComfy.Outcome.guards.Reject(each)),
    ({ details = "", errorType, extraInfo = {}, message, nodeErrors = {} }) => ({
      error: { type: errorType, message, details, extra_info: extraInfo },
      node_errors: nodeErrors
    })
  )

// One that links to a node that isn't there makes ComfyUI's own code fail, whose trace nobody could write as it does.
const notOurs = "reject a link to a node that is not there"

layer(NodeServices.layer)("refusalOf", (it) => {
  it.effect("refuses with the words that ComfyUI refused with", () =>
    Effect.gen(function* () {
      const { answers, classes } = yield* recorded
      const refusals = Array.filter(answers, ({ name }) => String.startsWith(name, "reject ") && name !== notOurs)
      assert.lengthOf(refusals, 4)
      for (const { name, request, response } of refusals) {
        const { prompt } = yield* Schema.decodeUnknownEffect(Asked)(request.body?.value)
        const answer = yield* Schema.decodeUnknownEffect(Refused)(response.body.value)
        assert.deepStrictEqual(sent(refusalOf(classes, prompt)), Option.some(answer), name)
      }
    })
  )

  it.effect("takes a workflow as long as one of its outputs can run", () =>
    Effect.gen(function* () {
      const classes = yield* Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(Samples.objectInfo)
      const workflow = yield* Schema.decodeUnknownEffect(ApiWorkflow.Nodes)(Samples.txt2img)
      assert.deepStrictEqual(refusalOf(classes, workflow), Option.none())
      const alone = { class_type: "SaveImage", inputs: { filename_prefix: "alone" } }
      assert.deepStrictEqual(refusalOf(classes, { ...workflow, "20": alone }), Option.none())
      assert.isTrue(Option.isSome(refusalOf(classes, { "20": alone })))
    })
  )
})
