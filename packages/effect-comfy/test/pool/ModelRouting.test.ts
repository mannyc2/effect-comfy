/**
 * A pool whose router sends a run to the backend that has its models loaded: by
 * what it knows those, and what it costs to find out.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Order, Record, Ref, Schema, Stream } from "effect"
import { type ComfyClient, ComfySchema } from "../../src/index.ts"
import { ComfyRouter, PoolRouting, PoolSchema, PromptDirectory } from "../../src/pool/index.ts"
import { Template } from "../../src/workflow/index.ts"
import { down } from "../network.ts"
import { gpu0, gpu1, openPool, Platform } from "../pools.ts"
import { node } from "../templates.ts"

type Comfy = ComfyClient.ComfyClient["Service"]
type Pool = Effect.Success<ReturnType<typeof openPool>>

const models = Array.makeBy(8, (n) => `model-${n}.safetensors`)
const loras = Array.makeBy(8, (n) => `lora-${n}.safetensors`)

const classOf = (name: string, required: Readonly<Record<string, unknown>>, output: ReadonlyArray<string>) => ({
  [name]: { name, input: { required }, output, output_node: Array.isReadonlyArrayEmpty(output) }
})

/** A ComfyUI that has these checkpoints, and every LoRA. */
const having = (checkpoints: ReadonlyArray<string>) => ({
  fake: {
    objectInfo: {
      ...classOf("CheckpointLoaderSimple", { ckpt_name: [checkpoints] }, ["MODEL"]),
      ...classOf("LoraLoaderModelOnly", { model: ["MODEL"], lora_name: [loras] }, ["MODEL"]),
      ...classOf("Paint", { model: ["MODEL"] }, []),
      ...classOf("LoadImage", { image: [["cat.png"], { image_upload: true }] }, ["IMAGE"]),
      ...classOf("Show", { image: ["IMAGE"] }, [])
    }
  }
})

const painting = (model: string, lora = "lora-0.safetensors") => ({
  "1": node("CheckpointLoaderSimple", { ckpt_name: model }, "Base"),
  "2": node("LoraLoaderModelOnly", { model: ["1", 0], lora_name: lora }, "Style"),
  "3": node("Paint", { model: ["2", 0] })
})

const alsoShowing = (model: string) => ({
  ...painting(model),
  "4": node("LoadImage", { image: "gone.png" }),
  "5": node("Show", { image: ["4", 0] })
})

const runTemplate = (
  comfy: Comfy,
  model: string,
  options: { readonly settings?: Template.Settings; readonly params?: Readonly<Record<string, string>> } = {}
) =>
  Stream.runDrain(
    comfy("RunTemplate", {
      source: ComfySchema.TemplateSource.cases.Inline.make({ workflow: painting(model) }),
      ...options
    })
  )

const sends = {
  QueuePrompt: (comfy: Comfy, model: string) => Effect.asVoid(comfy("QueuePrompt", { workflow: painting(model) })),
  Run: (comfy: Comfy, model: string) => Stream.runDrain(comfy("Run", { workflow: painting(model) })),
  RunTemplate: (comfy: Comfy, model: string) => runTemplate(comfy, model)
}

const other = models[0]
const given = {
  "its address": (comfy: Comfy, model: string) => runTemplate(comfy, other, { params: { "1.ckpt_name": model } }),
  "its title": (comfy: Comfy, model: string) => runTemplate(comfy, other, { params: { "Base.ckpt_name": model } }),
  "a name of the settings": (comfy: Comfy, model: string) =>
    runTemplate(comfy, other, { settings: { params: { model: { input: "1.ckpt_name" } } }, params: { model } }),
  "the settings' default": (comfy: Comfy, model: string) =>
    runTemplate(comfy, other, { settings: { params: { model: { input: "1.ckpt_name", default: model } } } })
}

const says = {
  "a key of its own": PoolRouting.withAffinity("theirs"),
  "a tag": PoolRouting.withTags(["big"])
}

// However much it has to do, so that only the models count.
const byModel = ComfyRouter.layerConsistentHash({ maxLoadFactor: Number.POSITIVE_INFINITY })

const Painted = Schema.Struct({
  "1": Schema.Struct({ inputs: Schema.Struct({ ckpt_name: Schema.String }) }),
  "2": Schema.Struct({ inputs: Schema.Struct({ lora_name: Schema.String }) })
})

/** The model and the LoRA of each prompt that a backend was sent, `gpu-0` first. */
const loadedBy = ({ fakes }: Pick<Pool, "fakes">) =>
  Effect.forEach(fakes, (fake) =>
    Effect.flatMap(fake.submittedWorkflows, (workflows) =>
      Effect.forEach(workflows, (workflow) =>
        Effect.map(
          Effect.orDie(Schema.decodeUnknownEffect(Painted)(workflow)),
          (nodes) => [nodes["1"].inputs.ckpt_name, nodes["2"].inputs.lora_name] as const
        )
      )
    )
  )

/** That every backend had some of `models`, and each of them but one backend. */
const assertSplit = Effect.fnUntraced(function* (pool: Pool) {
  const split = Array.map(yield* loadedBy(pool), (loaded) => Array.dedupe(Array.map(loaded, ([model]) => model)))
  assert.isTrue(
    Array.every(split, (some) => Array.isReadonlyArrayNonEmpty(some)),
    "every backend has some"
  )
  assert.deepStrictEqual(Array.sort(Array.flatten(split), Order.String), models)
})

layer(Platform)("A pool whose router goes by the models a run loads", (test) => {
  test.effect.each(Record.keys(sends))("has each %s of a model on one backend", (call) =>
    Effect.gen(function* () {
      const pool = yield* openPool([having(models), having(models)], { router: byModel })
      yield* Effect.forEach([...models, ...models], (model) => sends[call](pool.comfy, model))
      yield* assertSplit(pool)
    })
  )

  test.effect.each(Record.keys(given))(
    "has a RunTemplate where a Run of its model is, when that is given by %s",
    (by) =>
      Effect.gen(function* () {
        const pool = yield* openPool([having(models), having(models)], { router: byModel })
        yield* Effect.forEach(models, (model) => sends.Run(pool.comfy, model))
        yield* Effect.forEach(models, (model) => given[by](pool.comfy, model))
        yield* assertSplit(pool)
      })
  )

  test.effect("does so for a template that leaves out an output whose image no backend has", () =>
    Effect.gen(function* () {
      const pool = yield* openPool([having(models), having(models)], { router: byModel })
      yield* Effect.forEach([...models, ...models], (model) =>
        Stream.runDrain(
          pool.comfy("RunTemplate", {
            source: ComfySchema.TemplateSource.cases.Inline.make({ workflow: alsoShowing(model) }),
            outputs: ["3"]
          })
        )
      )
      yield* assertSplit(pool)
    })
  )

  test.effect("does so among the backends that have a run's classes", () =>
    Effect.gen(function* () {
      const router = ComfyRouter.layerCapabilityFilter({ base: byModel })
      const pool = yield* openPool([having(models), having(models)], { router })
      yield* Effect.forEach([...models, ...models], (model) => sends.RunTemplate(pool.comfy, model))
      yield* assertSplit(pool)
    })
  )

  test.effect.each(["Run", "RunTemplate"] as const)("moves a %s for another LoRA only when it is told to", (call) =>
    Effect.gen(function* () {
      const split = Effect.fnUntraced(function* (tiers: ReadonlyArray<"model" | "adapter">) {
        const pool = yield* openPool([having(models), having(models)], { router: byModel, affinity: { tiers } })
        yield* Effect.forEach(loras, (lora) => {
          const workflow = painting(other, lora)
          return call === "Run"
            ? Stream.runDrain(pool.comfy("Run", { workflow }))
            : Stream.runDrain(
                pool.comfy("RunTemplate", { source: ComfySchema.TemplateSource.cases.Inline.make({ workflow }) })
              )
        })
        return Array.filter(yield* loadedBy(pool), (loaded) => loaded.length > 0).length
      })
      assert.strictEqual(yield* split(["model"]), 1)
      assert.strictEqual(yield* split(["model", "adapter"]), 2)
    })
  )

  test.effect.each(Array.cartesian(Record.keys(sends), Record.keys(says)))("has a %s where %s says", ([call, by]) =>
    Effect.gen(function* () {
      const asking = says[by]
      const big = { ...having(models), tags: [PoolSchema.BackendTag.make("big")] }
      const pool = yield* openPool([having(models), big], { router: byModel })
      yield* Effect.forEach(models, (model) => asking(sends[call](pool.comfy, model)))
      assert.deepStrictEqual(
        Array.map(yield* loadedBy(pool), (loaded) => loaded.length),
        [0, 8]
      )
    })
  )
})

/** `router`, and what it is asked, with the key it is given. */
const noting = Effect.fnUntraced(function* (router: Layer.Layer<ComfyRouter.ComfyRouter>) {
  const asked = yield* Ref.make<ReadonlyArray<readonly [procedure: string, key: string | undefined]>>([])
  return {
    asked: Ref.get(asked),
    router: Layer.effect(
      ComfyRouter.ComfyRouter,
      Effect.map(ComfyRouter.ComfyRouter, (inner) =>
        ComfyRouter.ComfyRouter.of({
          ...inner,
          route: (request, candidates) =>
            Effect.andThen(
              Ref.update(asked, (all) => Array.append(all, [request.procedure, request.affinityKey] as const)),
              inner.route(request, candidates)
            )
        })
      )
    ).pipe(Layer.provide(router))
  }
})

// By its key, a run of it goes to `gpu-1`.
const onGpu1 = "model-4.safetensors"

const promptId = ComfySchema.PromptId.make("00000000-0000-4000-8000-000000000001")

layer(Platform)("The models of a template", (test) => {
  test.effect.each<readonly [state: string, checkpoints: ReadonlyArray<string>, isDown: boolean]>([
    ["lacks its model", ["another.safetensors"], false],
    ["can't be reached", models, true]
  ])("are asked of the next backend when the first %s, unseen by PoolHooks", ([, checkpoints, isDown]) =>
    Effect.gen(function* () {
      const { asked, router } = yield* noting(byModel)
      const pool = yield* openPool([having(checkpoints), having(models)], { router })
      // One known to work is asked before one not heard of yet.
      yield* pool.backends.probe(gpu0)
      yield* Effect.when(pool.reach(gpu0, down), Effect.succeed(isDown))
      yield* sends.RunTemplate(pool.comfy, onGpu1)
      assert.deepStrictEqual(yield* asked, [
        ["DescribeTemplate", undefined],
        ["RunTemplate", `model:${onGpu1}`]
      ])
      assert.deepStrictEqual(yield* pool.decisions, [["RunTemplate", gpu1, false]])
      assert.deepStrictEqual(yield* pool.failovers, [])
    })
  )

  test.effect("are left to the backend that runs it when none can tell them", () =>
    Effect.gen(function* () {
      const { asked, router } = yield* noting(byModel)
      const pool = yield* openPool([having(models), having(models)], { router })
      const failed = yield* Effect.flip(runTemplate(pool.comfy, "nowhere.safetensors", { params: { nothing: "x" } }))
      assert.instanceOf(failed, Template.TemplateInvalid)
      assert.deepStrictEqual(yield* asked, [
        ["DescribeTemplate", undefined],
        ["RunTemplate", undefined]
      ])
    })
  )

  test.effect("are not asked for when its prompt has its backend", () =>
    Effect.gen(function* () {
      const { asked, router } = yield* noting(byModel)
      const pool = yield* openPool([having(models), having(models)], { router })
      const workflow = painting(other)
      const source = ComfySchema.TemplateSource.cases.Inline.make({ workflow })
      yield* pool.comfy("QueuePrompt", { workflow, promptId })
      yield* Stream.runDrain(pool.comfy("RunTemplate", { source, promptId }))
      assert.deepStrictEqual(yield* asked, [["QueuePrompt", undefined]])
    })
  )

  test.effect("are asked for when the pool has its prompt's backend no more", () =>
    Effect.gen(function* () {
      const { asked, router } = yield* noting(byModel)
      const directory = Layer.effect(
        PromptDirectory.PromptDirectory,
        Effect.tap(PromptDirectory.PromptDirectory, (memory) =>
          memory.set(promptId, { backendId: PoolSchema.BackendId.make("gpu-9"), uncertain: false })
        )
      ).pipe(Layer.provide(PromptDirectory.layerMemory()))
      const pool = yield* openPool([having(models), having(models)], { router, directory })
      const source = ComfySchema.TemplateSource.cases.Inline.make({ workflow: painting(other) })
      yield* Stream.runDrain(pool.comfy("RunTemplate", { source, promptId }))
      assert.deepStrictEqual(yield* asked, [
        ["DescribeTemplate", undefined],
        ["RunTemplate", `model:${other}`]
      ])
    })
  )

  test.effect.each<
    readonly [when: string, router: Layer.Layer<ComfyRouter.ComfyRouter>, backends: number, key: string | undefined]
  >([
    ["its caller has a key of its own", byModel, 2, "mine"],
    ["there is one backend", byModel, 1, undefined],
    ["the router goes by something else", ComfyRouter.layerLeastLoaded(), 2, undefined]
  ])("are not asked for when %s", ([, inner, backends, key]) =>
    Effect.gen(function* () {
      const { asked, router } = yield* noting(inner)
      const pool = yield* openPool(Array.replicate(having(models), backends), { router })
      const run = sends.RunTemplate(pool.comfy, other)
      yield* key === undefined ? run : PoolRouting.withAffinity(run, key)
      assert.deepStrictEqual(yield* asked, [["RunTemplate", key]])
    })
  )
})
