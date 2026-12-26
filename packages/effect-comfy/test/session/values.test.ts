/** What a program does with the values a session holds: looks at them, brings its own, lets go, and makes a workflow. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Predicate, Record, Stream } from "effect"
import { Graph } from "../../src/graph/index.ts"
import { SessionError, ValueInfo } from "../../src/session/index.ts"
import type { ApiWorkflow } from "../../src/workflow/index.ts"
import { held, openSession } from "./FakeBridge.ts"
import { Add, Decode, Describe, Loader, Odd, Paint, Sample, Save } from "./nodes.ts"

const png = new Uint8Array([0x89])
const { guards } = ValueInfo.ValueInfo
const released = new SessionError.ValueNotHeld({ reason: "Released" })

describe("inspect", () => {
  it.effect.each<readonly [seed: number, hasNaN: boolean]>([
    [1, false],
    [13, true]
  ])("says of what shape the samples of seed %i are, and whether they have NaN", ([seed, hasNaN]) =>
    Effect.gen(function* () {
      const { session } = yield* openSession()
      const info = yield* session.inspect(
        yield* session.run(Sample({ model: Loader({ name: "a.safetensors" }).MODEL, seed }))
      )
      assert.strictEqual(ValueInfo.hasNaN(info), hasNaN)
      assert.deepStrictEqual(
        Array.map(ValueInfo.tensors(info), ({ shape }) => shape),
        [[1, 4, 8, 8]]
      )
    })
  )

  it.effect("says what a model holds, and how many values an output gave", () =>
    Effect.gen(function* () {
      const { session } = yield* openSession()
      const model = yield* session.inspect(yield* session.run(Loader({ name: "a.safetensors" }).MODEL))
      assert.isTrue(guards.Object(model) && Record.some(model.entries, (entry) => guards.Network(entry)))
      const several = yield* session.inspect(yield* session.hold(Odd({ gives: "several" })))
      assert.isTrue(guards.Several(several) && several.items.length === 2)
    })
  )
})

describe("pictures", () => {
  it.effect("gives each picture of a batch", () =>
    Effect.gen(function* () {
      const { session } = yield* openSession()
      const pictures = yield* Stream.runCollect(session.pictures(yield* session.run(Paint({ count: 3 }))))
      // The fake puts the number of the picture behind the first byte of a PNG.
      assert.deepStrictEqual(pictures, [
        new Uint8Array([0x89, 0]),
        new Uint8Array([0x89, 1]),
        new Uint8Array([0x89, 2])
      ])
    })
  )
})

describe("give", () => {
  it.effect("holds a picture that nodes read, and no node ran for", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const image = yield* session.give("IMAGE", png)
      assert.strictEqual((yield* session.run(Describe({ image }))).width, 512)
      assert.deepStrictEqual((yield* fake.state).runs, { Describe: 1 })
    })
  )

  it.effect("has a name of its own for each picture that was given none", () =>
    Effect.gen(function* () {
      const { session } = yield* openSession()
      const [one, two] = [yield* session.give("IMAGE", png), yield* session.give("IMAGE", png)]
      const { workflow } = Graph.compile({ one: Save({ image: one }), two: Save({ image: two }) })
      const names = Array.map(["1", "3"], (id) => workflow[id]?.inputs["image"])
      assert.notStrictEqual(names[0], names[1])
      assert.match(String(names[0]), /^[0-9a-f-]{36}\.png$/)
    })
  )

  it.effect("refuses a file that is no picture", () =>
    Effect.gen(function* () {
      const { session } = yield* openSession()
      const error = yield* Effect.flip(session.give("MASK", new Uint8Array([1])))
      assert.isTrue(Predicate.isTagged(error, "NotAPicture"))
    })
  )
})

describe("release", () => {
  it.effect("lets go of the values it is given, once or twice, and of no other", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const [model, clip, vae] = yield* session.run(Loader({ name: "a.safetensors" }))
      yield* session.release(model, vae)
      yield* session.release(model)
      assert.deepStrictEqual(
        Array.map(held(yield* fake.state), (names) => names.length),
        [1]
      )
      assert.isTrue(guards.Object(yield* session.inspect(clip)))
      assert.deepStrictEqual(yield* Effect.flip(session.inspect(model)), released)
    })
  )
})

const nodesOf = (workflow: Readonly<Record<string, ApiWorkflow.ApiNode>>) =>
  Array.map(Record.values(workflow), (node) => [node.class_type, node.inputs])

describe("a workflow of what was found", () => {
  it.effect("has the nodes that the held values came from", () =>
    Effect.gen(function* () {
      const { session } = yield* openSession()
      const [model] = yield* session.run(Loader({ name: "a.safetensors" }))
      const seed = yield* session.run(Add({ a: 20, b: 22 }))
      const latent = yield* session.run(Sample({ model, seed }))
      const { workflow } = Graph.compile({ saved: Save({ image: Decode({ latent }) }) })
      assert.deepStrictEqual(nodesOf(workflow), [
        ["Loader", { name: "a.safetensors" }],
        ["Sample", { model: ["1", 0], seed: 42 }],
        ["Decode", { latent: ["2", 0] }],
        ["Save", { image: ["3", 0] }]
      ])
    })
  )

  it.effect("loads the pictures that were given, by their names", () =>
    Effect.gen(function* () {
      const { session } = yield* openSession()
      const image = yield* session.give("IMAGE", png, { name: "cat.png" })
      const mask = yield* session.give("MASK", png, { name: "cat-mask.png" })
      const { workflow } = Graph.compile({ saved: Save({ image }), masked: Graph.unchecked("UseMask", { mask }) })
      assert.deepStrictEqual(nodesOf(workflow), [
        ["LoadImage", { image: "cat.png" }],
        ["Save", { image: ["1", 0] }],
        // The channel that the add-on made the mask of.
        ["LoadImageMask", { image: "cat-mask.png", channel: "red" }],
        ["UseMask", { mask: ["3", 0] }]
      ])
    })
  )
})
