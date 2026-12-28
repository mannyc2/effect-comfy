/** A pool whose ComfyUIs do not have the same models and node packs. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Option, Record, Schema, Stream, String } from "effect"
import { ComfyError, ComfySchema } from "../../src/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { Template } from "../../src/workflow/index.ts"
import { answers, only, proxyError, up } from "../network.ts"
import { type Gpu, gpu0, gpu1, openPool, Platform } from "../pools.ts"
import { node } from "../templates.ts"
import { queuedOn } from "../uploads.ts"

type Client = Effect.Success<ReturnType<typeof openPool>>["pool"]

const { Default, Reject } = FakeComfy.Outcome.cases

const classOf = (name: string, required: Readonly<Record<string, unknown>>, output: ReadonlyArray<string>) => ({
  [name]: { name, input: { required }, output, output_node: Array.isReadonlyArrayEmpty(output) }
})

const paintInputs = { model: ["MODEL"], seed: ["INT", { min: 0 }] }
const paint = classOf("Paint", paintInputs, [])

const painting = (ckpt_name: string, seed = 1) => ({
  "1": node("CheckpointLoaderSimple", { ckpt_name }),
  "2": node("Paint", { model: ["1", 0], seed })
})

const decodeInputs = Schema.decodeUnknownEffect(
  Schema.Struct({
    "1": Schema.Struct({ inputs: Schema.Struct({ ckpt_name: Schema.String }) }),
    "2": Schema.Struct({ inputs: Schema.Struct({ seed: Schema.Finite }) })
  })
)

const issue = (type: string, input_name: string, received_value: unknown) => ({
  errors: [{ type, message: "Refused", details: input_name, extra_info: { input_name, received_value } }],
  dependent_outputs: ["2"],
  class_type: "Any"
})

/** A ComfyUI with these checkpoints. It refuses any other as ComfyUI does, and a seed below 0. */
const withModels = (...models: ReadonlyArray<string>): Gpu => ({
  fake: {
    objectInfo: { ...paint, ...classOf("CheckpointLoaderSimple", { ckpt_name: [models] }, ["MODEL"]) },
    onPrompt: ({ workflow }) =>
      Effect.map(Effect.orDie(decodeInputs(workflow)), (inputs) => {
        const { ckpt_name } = inputs["1"].inputs
        const { seed } = inputs["2"].inputs
        const nodeErrors = Record.getSomes({
          "1": Array.contains(models, ckpt_name)
            ? Option.none()
            : Option.some(issue("value_not_in_list", "ckpt_name", ckpt_name)),
          "2": seed < 0 ? Option.some(issue("value_smaller_than_min", "seed", seed)) : Option.none()
        })
        return Record.isEmptyRecord(nodeErrors)
          ? Default.make({})
          : Reject.make({ errorType: "prompt_outputs_failed_validation", message: "Refused", nodeErrors })
      })
  }
})

/** The same, with a newer version of the node that paints. */
const withDetail = (...models: ReadonlyArray<string>): Gpu => {
  const { fake } = withModels(...models)
  const newer = classOf("Paint", { ...paintInputs, detail: ["INT", {}] }, [])
  return { fake: { ...fake, objectInfo: { ...fake?.objectInfo, ...newer } } }
}

const withoutLoader: Gpu = {
  fake: {
    objectInfo: paint,
    onPrompt: () =>
      Effect.succeed(
        Reject.make({
          errorType: "missing_node_type",
          message: "Node 'Load Checkpoint' not found.",
          extraInfo: { node_id: "1", class_type: "CheckpointLoaderSimple" }
        })
      )
  }
}

const inline = (workflow: ReturnType<typeof painting>) => ({
  source: ComfySchema.TemplateSource.cases.Inline.make({ workflow })
})

const sends = {
  QueuePrompt: (pool: Client, model: string) => Effect.asVoid(pool("QueuePrompt", { workflow: painting(model) })),
  Run: (pool: Client, model: string) => Stream.runDrain(pool("Run", { workflow: painting(model) })),
  RunTemplate: (pool: Client, model: string) => Stream.runDrain(pool("RunTemplate", inline(painting(model))))
}

layer(Platform)("A model that only one ComfyUI of a pool has", (test) => {
  test.effect.each(Record.keys(sends))("%s goes on to that one", (call) =>
    Effect.gen(function* () {
      const opened = yield* openPool([withModels("base.st"), withModels("base.st", "ink.st")], { order: [gpu0, gpu1] })
      yield* sends[call](opened.pool, "ink.st")
      assert.deepStrictEqual(yield* queuedOn(opened), [0, 1])
      const passedOn = Array.filter(yield* opened.failovers, ([procedure]) => procedure === call)
      assert.deepStrictEqual(
        Array.map(passedOn, ([, from, to]) => [from, to]),
        [["gpu-0", "gpu-1"]]
      )
      yield* sends[call](opened.pool, "base.st")
      assert.deepStrictEqual(yield* queuedOn(opened), [1, 1])
    })
  )

  test.effect("is run by that one, with a value for an input that only its version of the node has", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([withModels("base.st"), withDetail("ink.st")], { order: [gpu0, gpu1] })
      const run = (params: Readonly<Record<string, number>>) =>
        Stream.runDrain(opened.pool("RunTemplate", { ...inline(painting("ink.st")), params }))
      yield* run({ "2.detail": 5 })
      assert.deepStrictEqual(yield* queuedOn(opened), [0, 1])
      const error = yield* Effect.flip(run({ "2.detial": 5 }))
      assert.include(error.message, 'Did you mean "2.detail"?')
      assert.notInclude(error.message, "ink.st")
    })
  )

  test.effect("is described by that one", () =>
    Effect.gen(function* () {
      const { pool } = yield* openPool([withModels("base.st"), withModels("ink.st")], { order: [gpu0, gpu1] })
      yield* pool("DescribeTemplate", inline(painting("ink.st")))
    })
  )
})

layer(Platform)("A prompt that no ComfyUI of a pool takes", (test) => {
  test.effect.each(Record.keys(sends))("by %s is refused with what the first of them says", (call) =>
    Effect.gen(function* () {
      const opened = yield* openPool([withModels("base.st"), withoutLoader], { order: [gpu0, gpu1] })
      const error = yield* Effect.flip(sends[call](opened.pool, "bas.st"))
      if (Schema.is(Template.TemplateInvalid)(error)) {
        assert.include(error.message, "base.st")
      } else {
        assert.instanceOf(error, ComfyError.PromptValidationError)
        assert.lengthOf(ComfyError.invalidChoices(error), 1)
      }
      assert.lengthOf(yield* opened.failovers, 1)
      assert.deepStrictEqual(yield* queuedOn(opened), [0, 0])
    })
  )

  test.effect("is refused at once for what each of them would refuse", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([withModels(), withModels("ink.st")], { order: [gpu0, gpu1] })
      yield* Effect.flip(opened.pool("QueuePrompt", { workflow: painting("ink.st", -1) }))
      assert.deepStrictEqual(yield* opened.failovers, [])
    })
  )
})

layer(Platform)("A gallery template of a node pack that only one ComfyUI of a pool has", (test) => {
  const source = ComfySchema.TemplateSource.cases.Gallery.make({
    name: ComfySchema.GalleryName.make("scale-photo"),
    module: ComfySchema.GalleryName.make("comfyui-scaler")
  })
  const promptId = ComfySchema.PromptId.make("4f9a2c1e-6d1b-4c55-9a4e-7a8f2b1c0d23")

  const calls = {
    DescribeTemplate: (pool: Client) => Effect.asVoid(pool("DescribeTemplate", { source })),
    RunTemplate: (pool: Client) => Stream.runDrain(pool("RunTemplate", { source, promptId }))
  }

  test.effect.each(Record.keys(calls))("%s takes from that one, and says that there is none when none has it", (call) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], { order: [gpu0, gpu1] })
      const lacksIt = {
        ...up,
        http: only("/api/workflow_templates/comfyui-scaler/scale-photo.json", answers({}, 404))
      }
      const hasIt = {
        ...up,
        http: only("/api/workflow_templates/comfyui-scaler/scale-photo.json", answers(Samples.upscale))
      }
      yield* opened.reach(gpu0, lacksIt)
      yield* opened.reach(gpu1, lacksIt)
      const error = yield* Effect.flip(calls[call](opened.pool))
      assert.instanceOf(error, ComfyError.ComfyRequestError)
      assert.isTrue(String.includes(error.message, "scale-photo"))
      // Nothing keeps the prompt's id from being sent again.
      yield* opened.reach(gpu1, hasIt)
      yield* calls[call](opened.pool)
    })
  )

  test.effect("is not run twice when a proxy answers 404 for the prompt that ComfyUI has queued", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], { order: [gpu0, gpu1] })
      const template = only("/api/workflow_templates/comfyui-scaler/scale-photo.json", answers(Samples.upscale))
      yield* opened.reach(gpu0, {
        ...up,
        http: (request) => (request.path === "/api/prompt" ? proxyError(404, { reaches: true }) : template(request))
      })
      yield* opened.reach(gpu1, { ...up, http: template })
      yield* Effect.flip(calls.RunTemplate(opened.pool))
      assert.deepStrictEqual(yield* queuedOn(opened), [1, 0])
    })
  )
})
