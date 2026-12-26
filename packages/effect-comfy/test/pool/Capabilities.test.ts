/** A pool whose router goes by the node classes each ComfyUI has. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Equal, Formatter, Record } from "effect"
import { ComfyRouter, PoolError } from "../../src/pool/index.ts"
import { Samples } from "../../src/testing/index.ts"
import { gpu0, gpu1, openPool, Platform } from "../pools.ts"
import { workflow } from "../runs.ts"
import { queuedOn } from "../uploads.ts"

layer(Platform)("A pool that knows which classes its backends have", (test) => {
  test.effect("sends a workflow to one that has all of its own, and nowhere when none has", () =>
    Effect.gen(function* () {
      const { objectInfo } = Samples
      const opened = yield* openPool(
        [{ fake: { objectInfo: Record.remove(objectInfo, "KSampler") } }, { fake: { objectInfo } }],
        { probeCapabilities: true, router: ComfyRouter.layerCapabilityFilter() }
      )
      yield* Effect.forEach([gpu0, gpu1], (id) => opened.backends.probe(id))
      const queue = (classType: string) => opened.pool("QueuePrompt", { workflow: workflow(classType) })
      yield* Effect.forEach(Array.replicate("KSampler", 3), (classType) => queue(classType))
      assert.deepStrictEqual(yield* queuedOn(opened), [0, 3])
      const refused = yield* Effect.flip(queue("NobodyHasIt"))
      const expected = new PoolError.NoAvailableBackend({
        reason: PoolError.NoBackendReason.cases.NoMatchingCapabilities.make({ missingNodeClasses: ["NobodyHasIt"] }),
        backendIds: [gpu0, gpu1]
      })
      assert.isTrue(Equal.equals(refused, expected), Formatter.format(refused))
      assert.deepStrictEqual(yield* queuedOn(opened), [0, 3])
    })
  )
})
