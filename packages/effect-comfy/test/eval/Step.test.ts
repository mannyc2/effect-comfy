import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { assert, describe, layer } from "@effect/vitest"
import { Array, Context, Effect, Exit, Fiber, FileSystem, Latch, Layer, Ref, Schema, Stream, String } from "effect"
import { Decision, DecisionModel, LanguageModel, Model, Prompt } from "effect/ai"
import { KeyValueStore } from "effect/persistence"
import { Artifact, EvalError, Step } from "../../src/eval/index.ts"
import { OnStepCall } from "../../src/eval/internal/records.ts"
import { newRun, withLayer } from "./runs.ts"

const counted = (runs: Ref.Ref<number>, version = 1) =>
  Step.make("shout", {
    version,
    payload: { text: Schema.String, by: Schema.optional(Schema.Record(Schema.String, Schema.Finite)) },
    success: Schema.String,
    run: ({ text }) =>
      Effect.as(
        Ref.update(runs, (n) => n + 1),
        `${text}!`
      )
  })

describe("Step", () => {
  layer(KeyValueStore.layerMemory)((it) => {
    it.effect("runs once for equal payloads, in this run and the next", () =>
      Effect.gen(function* () {
        const runs = yield* Ref.make(0)
        const shout = counted(runs)
        const answers = yield* newRun(
          Effect.forEach(Array.range(1, 10), () => shout({ text: "a cat" }), { concurrency: 10 })
        )
        assert.deepStrictEqual(Array.dedupe(answers), ["a cat!"])
        assert.strictEqual(yield* Ref.get(runs), 1)

        assert.strictEqual(yield* newRun(shout({ text: "a cat" })), "a cat!")
        // Written again elsewhere, it is the same step.
        assert.strictEqual(yield* newRun(counted(runs)({ text: "a cat" })), "a cat!")
        assert.strictEqual(yield* Ref.get(runs), 1)
      })
    )

    it.effect("runs again for another payload or version, whatever the order of keys", () =>
      Effect.gen(function* () {
        const runs = yield* Ref.make(0)
        const shout = counted(runs)
        yield* newRun(shout({ text: "a dog", by: { a: 1, b: 2 } }))
        yield* newRun(shout({ by: { b: 2, a: 1 }, text: "a dog" }))
        assert.strictEqual(yield* Ref.get(runs), 1)
        yield* newRun(shout({ text: "a dog", by: { a: 1, b: 3 } }))
        assert.strictEqual(yield* Ref.get(runs), 2)
        yield* newRun(counted(runs, 2)({ text: "a dog", by: { a: 1, b: 2 } }))
        assert.strictEqual(yield* Ref.get(runs), 3)
      })
    )

    it.effect("keeps no failure, and fails with the step's own error", () =>
      Effect.gen(function* () {
        const runs = yield* Ref.make(0)
        const flaky = Step.make("flaky", {
          version: 1,
          payload: { text: Schema.String },
          success: Schema.String,
          run: ({ text }) =>
            Effect.flatMap(
              Ref.updateAndGet(runs, (n) => n + 1),
              (n) => (n === 1 ? Effect.fail("busy" as const) : Effect.succeed(text))
            )
        })
        assert.strictEqual(yield* newRun(Effect.flip(flaky({ text: "a" }))), "busy")
        assert.strictEqual(yield* newRun(flaky({ text: "a" })), "a")
        assert.strictEqual(yield* newRun(flaky({ text: "a" })), "a")
        assert.strictEqual(yield* Ref.get(runs), 2)
      })
    )

    it.effect("fails with a StoreError for a result that does not fit its schema", () =>
      Effect.gen(function* () {
        const odd = Step.make("odd", {
          version: 1,
          payload: { n: Schema.Finite },
          success: Schema.Finite.check(Schema.isGreaterThan(0)),
          run: ({ n }) => Effect.succeed(-n)
        })
        const error = yield* newRun(Effect.flip(odd({ n: 1 })))
        assert.instanceOf(error, EvalError.StoreError)
        assert.include(error.message, "step odd")
      })
    )

    it.effect("tells the eval what was made and what was kept", () =>
      Effect.gen(function* () {
        const calls = yield* Ref.make<ReadonlyArray<Step.StepCall>>([])
        const inner = Step.make("inner", {
          version: 1,
          payload: {},
          success: Schema.Finite,
          run: () => Effect.as(Step.annotate("cost", 0.5), 1)
        })
        const outer = Step.make("outer", {
          version: 1,
          payload: {},
          success: Schema.Finite,
          run: () =>
            Step.annotate("server", "1.2").pipe(
              Effect.andThen(Step.annotate("cost", 0.25)),
              Effect.andThen(Step.annotate("tokens", Number.NaN)),
              Effect.andThen(inner({}))
            )
        })
        const seen = Effect.provideService(outer({}), OnStepCall, (call) =>
          Ref.update(calls, (all) => Array.append(all, call))
        )
        yield* newRun(seen)
        yield* newRun(seen)
        const [within, made, kept] = yield* Ref.get(calls)
        assert.deepStrictEqual(
          [made?.step, made?.kept, made?.notes],
          ["outer", false, { server: "1.2", cost: 0.25, tokens: "NaN" }]
        )
        // How it was made is kept with it, so the two differ in nothing else.
        assert.deepStrictEqual(kept, made && { ...made, kept: true })
        // The call it made itself is listed with it, and not when it is read back, which makes none.
        assert.deepStrictEqual(
          [within?.step, within?.kept, within?.notes, within?.within],
          ["inner", false, { cost: 0.5 }, made?.key]
        )
        assert.strictEqual((yield* Ref.get(calls)).length, 3)
      })
    )

    it.effect("lists what a step made before it failed", () =>
      Effect.gen(function* () {
        const calls = yield* Ref.make<ReadonlyArray<Step.StepCall>>([])
        const paid = Step.make("paid", {
          version: 1,
          payload: {},
          success: Schema.Finite,
          run: () => Effect.as(Step.annotate("cost", 0.5), 1)
        })
        const chain = Step.make("chain", {
          version: 1,
          payload: {},
          success: Schema.Finite,
          run: () => Effect.andThen(paid({}), Effect.fail("busy" as const))
        })
        const seen = Effect.provideService(chain({}), OnStepCall, (call) =>
          Ref.update(calls, (all) => Array.append(all, call))
        )
        assert.strictEqual(yield* newRun(Effect.flip(seen)), "busy")
        assert.deepStrictEqual(
          Array.map(yield* Ref.get(calls), ({ kept, notes, step }) => [step, kept, notes]),
          [["paid", false, { cost: 0.5 }]]
        )
      })
    )

    it.effect("lists a call as made for the one that waited, when the one that started it was interrupted", () =>
      newRun(
        Effect.gen(function* () {
          const calls = yield* Ref.make<ReadonlyArray<Step.StepCall>>([])
          const [started, joined, gate] = yield* Effect.all([Latch.make(), Latch.make(), Latch.make()])
          const slow = Step.make("slow", {
            version: 1,
            payload: {},
            success: Schema.Finite,
            run: () =>
              Step.annotate("cost", 0.25).pipe(Effect.andThen(started.open), Effect.andThen(gate.await), Effect.as(7))
          })
          const seen = Effect.provideService(slow({}), OnStepCall, (call) =>
            Ref.update(calls, (all) => Array.append(all, call))
          )
          const first = yield* Effect.forkChild(seen)
          yield* started.await
          // The last thing a call does before it joins the run is to ask for the step's cache.
          const cache = yield* Step.StepCache
          const waits = Step.StepCache.of({ ...cache, once: (built) => Effect.tap(cache.once(built), joined.open) })
          const second = yield* Effect.forkChild(Effect.provideService(seen, Step.StepCache, waits))
          yield* joined.await
          yield* Fiber.interrupt(first)
          yield* gate.open
          assert.strictEqual(yield* Fiber.join(second), 7)
          assert.deepStrictEqual(
            Array.map(yield* Ref.get(calls), ({ kept, notes, step }) => [step, kept, notes]),
            [["slow", false, { cost: 0.25 }]]
          )
        })
      )
    )
  })

  layer(Layer.provideMerge(NodeFileSystem.layer, NodePath.layer))((it) => {
    it.effect("fails with a StoreError for a file cut short, rather than count it as a miss", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const directory = yield* fs.makeTempDirectoryScoped()
        const files = KeyValueStore.layerFileSystem(directory)
        const runs = yield* Ref.make(0)
        const call = newRun(counted(runs)({ text: "a cat" }))
        yield* withLayer(call, files)
        const [name] = yield* fs.readDirectory(directory)
        const path = `${directory}/${name}`
        yield* fs.writeFileString(path, String.slice(yield* fs.readFileString(path), 0, 20))
        const error = yield* Effect.flip(withLayer(call, files))
        assert.instanceOf(error, EvalError.StoreError)
        assert.strictEqual(yield* Ref.get(runs), 1)
      })
    )
  })
})

describe("Step with a language model", () => {
  const Written = Schema.Struct({ positive: Schema.String })
  class Asked extends Context.Service<Asked, Ref.Ref<number>>()("effect-comfy/test/eval/Asked") {}

  const writer = (name: string) =>
    Model.make(
      "fake",
      name,
      Layer.effect(
        LanguageModel.LanguageModel,
        Effect.flatMap(Asked, (asked) =>
          LanguageModel.make({
            generateText: () =>
              Effect.as(
                Ref.update(asked, (n) => n + 1),
                [{ type: "text" as const, text: `{"positive":"by ${name}"}` }]
              ),
            streamText: () => Stream.empty
          })
        )
      )
    )

  const write = Step.make("write", {
    version: 1,
    payload: { model: Schema.String, prompt: Prompt.Prompt },
    success: Written,
    run: ({ model, prompt }) =>
      withLayer(
        Effect.map(LanguageModel.generateObject({ prompt, schema: Written }), (response) => response.value),
        writer(model)
      )
  })

  const ask = (system: string, model: string) =>
    newRun(
      write({
        model,
        prompt: Prompt.concat(Prompt.make([{ role: "system", content: system }]), "a cat")
      })
    )

  layer(Layer.mergeAll(KeyValueStore.layerMemory, Layer.effect(Asked, Ref.make(0))))((it) => {
    it.effect("writes again when the system message or the model changes, with no version to change", () =>
      Effect.gen(function* () {
        const asked = yield* Asked
        assert.deepStrictEqual(yield* ask("Write a prompt.", "m1"), { positive: "by m1" })
        yield* ask("Write a prompt.", "m1")
        assert.strictEqual(yield* Ref.get(asked), 1)
        yield* ask("Write a SHORT prompt.", "m1")
        assert.strictEqual(yield* Ref.get(asked), 2)
        assert.deepStrictEqual(yield* ask("Write a prompt.", "m2"), { positive: "by m2" })
        assert.strictEqual(yield* Ref.get(asked), 3)
      })
    )
  })
})

describe("Artifact", () => {
  const png = new Uint8Array([1, 2, 3])

  layer(KeyValueStore.layerMemory)((it) => {
    it.effect("keeps bytes by their hash", () =>
      Effect.gen(function* () {
        const artifact = yield* newRun(Artifact.put(png, "image/png"))
        assert.deepStrictEqual(
          artifact,
          new Artifact.Artifact({
            hash: "039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81",
            mediaType: "image/png",
            size: 3
          })
        )
        assert.deepStrictEqual(yield* newRun(Artifact.get(artifact)), png)
      })
    )

    it.effect("fails for one that is gone or cut short, and makes it whole when it is put again", () =>
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore
        const artifact = yield* newRun(Artifact.put(png, "image/png"))
        yield* store.set(`artifact-${artifact.hash}`, png.slice(0, 1))
        assert.include((yield* newRun(Effect.flip(Artifact.get(artifact)))).message, "1 of its 3 bytes")
        yield* newRun(Artifact.put(png, "image/png"))
        assert.deepStrictEqual(yield* newRun(Artifact.get(artifact)), png)
        yield* store.remove(`artifact-${artifact.hash}`)
        assert.include((yield* newRun(Effect.flip(Artifact.get(artifact)))).message, "not in the store")
      })
    )

    it.effect("gives a judge the bytes, and a kept grade back without them", () =>
      Effect.gen(function* () {
        const sent = yield* Ref.make<ReadonlyArray<unknown>>([])
        const Judge = Layer.effect(
          DecisionModel.DecisionModel,
          DecisionModel.make({
            supportsImages: true,
            decide: ({ images }) =>
              Effect.as(
                Ref.update(sent, (all) => Array.append(all, images?.[0]?.image)),
                {
                  answers: { adherence: { _tag: "Probability" as const, probability: 0.9 } },
                  usage: { inputTokens: undefined, outputTokens: undefined }
                }
              )
          })
        )
        const rubric = Decision.make({
          input: Schema.Struct({ request: Schema.String, image: Artifact.Image }),
          decisions: { adherence: Decision.probability({ instructions: "The image shows it all" }) }
        })
        const judge = Step.make("judge", {
          version: 1,
          payload: rubric.input.fields,
          success: Schema.Finite,
          run: (input) =>
            withLayer(
              Effect.map(DecisionModel.decide(rubric, { input }), ({ answers }) => answers.adherence.probability),
              Judge
            )
        })
        const image = yield* newRun(Artifact.put(png, "image/png"))
        assert.strictEqual(yield* newRun(judge({ request: "a cat", image })), 0.9)
        assert.deepStrictEqual(yield* Ref.get(sent), [{ mediaType: "image/png", data: "AQID" }])

        const store = yield* KeyValueStore.KeyValueStore
        yield* store.remove(`artifact-${image.hash}`)
        assert.strictEqual(yield* newRun(judge({ request: "a cat", image })), 0.9)
        assert.strictEqual((yield* Ref.get(sent)).length, 1)

        // Asked about a picture that is gone, it ends the eval instead of failing the cell.
        const gone = yield* newRun(Effect.exit(judge({ request: "a dog", image })))
        assert.isTrue(Exit.hasDies(gone))
      })
    )
  })
})
