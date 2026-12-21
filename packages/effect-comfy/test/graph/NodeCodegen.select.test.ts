import { assert, describe, it } from "@effect/vitest"
import { Effect, Exit, Record, Ref, Schema } from "effect"
import { NodeCodegen } from "../../src/graph/index.ts"
import { NodeSpec } from "../../src/workflow/index.ts"
import { objectInfo } from "../../src/testing/Samples.ts"

// The fixture is known to decode; a failure there is a broken test, not a result.
const definitions = Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(objectInfo).pipe(Effect.orDie)

const specs = Effect.map(definitions, (all) => NodeSpec.fromObjectInfo(all))

// A server's answer to `GET /object_info/{class}`: the class, or `{}`.
const answer = (all: NodeSpec.ObjectInfo, nodeClass: string): NodeSpec.ObjectInfo =>
  Record.has(all, nodeClass) ? Record.filter(all, (_, name) => name === nodeClass) : {}

class Unreachable extends Schema.TaggedError<Unreachable, { readonly brand: unique symbol }>()("Unreachable", {
  nodeClass: Schema.String
}) {}

describe("NodeCodegen.selectClasses", () => {
  it.effect("gives exactly the classes asked for, each once, in the order asked", () =>
    Effect.gen(function* () {
      const all = yield* specs
      const picked = yield* NodeCodegen.selectClasses(all, ["SaveImage", "KSampler", "SaveImage"])
      assert.deepStrictEqual(Record.keys(picked), ["SaveImage", "KSampler"])
      assert.strictEqual(picked["KSampler"], all["KSampler"])
      assert.deepStrictEqual(yield* NodeCodegen.selectClasses(all, []), {})
    })
  )

  it.effect("names every class it lacks, with the nearest by class name or display name", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        NodeCodegen.selectClasses(yield* specs, ["KSamplr", "SaveImage", "Load Checkpoint", "MadeUp"])
      )
      assert.instanceOf(error, NodeCodegen.MissingNodeClasses)
      assert.deepStrictEqual(error.missing, [
        { classType: "KSamplr", closest: ["KSampler"] },
        { classType: "Load Checkpoint", closest: ["CheckpointLoaderSimple"] },
        { classType: "MadeUp", closest: [] }
      ])
      assert.strictEqual(
        error.message,
        "the node classes have no KSamplr (did you mean KSampler?), Load Checkpoint (did you mean CheckpointLoaderSimple?) or MadeUp"
      )
    })
  )

  it("says what is missing in a sentence, for one class or two", () => {
    const one = new NodeCodegen.MissingNodeClasses({ missing: [{ classType: "MadeUp", closest: [] }] })
    assert.strictEqual(one.message, "the node classes have no MadeUp")
    const two = new NodeCodegen.MissingNodeClasses({
      missing: [
        { classType: "Sampler", closest: ["KSampler", "SamplerCustom"] },
        { classType: "MadeUp", closest: [] }
      ]
    })
    assert.strictEqual(
      two.message,
      "the node classes have no Sampler (did you mean KSampler or SamplerCustom?) or MadeUp"
    )
  })
})

describe("NodeCodegen.fetchClasses", () => {
  it.effect("asks for each class once, a few at a time, and reads it as a spec", () =>
    Effect.gen(function* () {
      const all = yield* definitions
      const asked = yield* Ref.make<ReadonlyArray<string>>([])
      const running = yield* Ref.make(0)
      const most = yield* Ref.make(0)
      const fetch = (nodeClass: string) =>
        Effect.gen(function* () {
          yield* Ref.update(asked, (names) => [...names, nodeClass])
          const now = yield* Ref.updateAndGet(running, (count) => count + 1)
          yield* Ref.update(most, (highest) => Math.max(highest, now))
          // Let the others start before this one answers.
          yield* Effect.yieldNow
          yield* Effect.yieldNow
          yield* Ref.update(running, (count) => count - 1)
          return answer(all, nodeClass)
        })
      const classes = Record.keys(all)
      assert.isAbove(classes.length, 4)

      const fetched = yield* NodeCodegen.fetchClasses([...classes, ...classes], (nodeClass) => fetch(nodeClass))
      assert.deepStrictEqual(fetched, NodeSpec.fromObjectInfo(all))
      assert.deepStrictEqual(Record.keys(fetched), classes)
      assert.deepStrictEqual(yield* Ref.get(asked), classes)
      assert.strictEqual(yield* Ref.get(most), 4)

      yield* Ref.set(most, 0)
      yield* NodeCodegen.fetchClasses(classes, (nodeClass) => fetch(nodeClass), { concurrency: 2 })
      assert.strictEqual(yield* Ref.get(most), 2)
    })
  )

  it.effect("fails with every class the server answered with nothing, rather than writing it empty", () =>
    Effect.gen(function* () {
      const all = yield* definitions
      const error = yield* Effect.flip(
        NodeCodegen.fetchClasses(["KSampler", "MadeUp", "KSamplr"], (nodeClass) =>
          Effect.succeed(answer(all, nodeClass))
        )
      )
      // The server names no other class, so the nearest is one asked for.
      assert.deepStrictEqual(error.missing, [
        { classType: "MadeUp", closest: [] },
        { classType: "KSamplr", closest: ["KSampler"] }
      ])
    })
  )

  it.effect("reads only the class asked for from what the server answers", () =>
    Effect.gen(function* () {
      const all = yield* definitions
      const fetched = yield* NodeCodegen.fetchClasses(["KSampler"], () => Effect.succeed(all))
      assert.deepStrictEqual(Record.keys(fetched), ["KSampler"])
      const misnamed = yield* Effect.exit(
        NodeCodegen.fetchClasses(["KSampler"], () =>
          Effect.succeed(Record.filter(all, (_, name) => name !== "KSampler"))
        )
      )
      assert.isTrue(Exit.isFailure(misnamed))
    })
  )

  it.effect("fails as the fetch fails, and asks for nothing after it", () =>
    Effect.gen(function* () {
      const all = yield* definitions
      const asked = yield* Ref.make<ReadonlyArray<string>>([])
      const error = yield* Effect.flip(
        NodeCodegen.fetchClasses(
          ["KSampler", "Broken", "SaveImage", "LoadImage"],
          (nodeClass) =>
            Effect.gen(function* () {
              yield* Ref.update(asked, (names) => [...names, nodeClass])
              return nodeClass === "Broken" ? yield* new Unreachable({ nodeClass }) : answer(all, nodeClass)
            }),
          { concurrency: 1 }
        )
      )
      assert.deepStrictEqual(error, new Unreachable({ nodeClass: "Broken" }))
      assert.deepStrictEqual(yield* Ref.get(asked), ["KSampler", "Broken"])
    })
  )
})
