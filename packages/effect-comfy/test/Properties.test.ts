/**
 * Properties checked over generated inputs. Each one was seen to fail with a
 * planted bug before it was trusted; the bug is named beside it.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Exit, Option, Record, Schema } from "effect"
import { ComfyEvents, ComfySchema, NodeSpec, Template } from "../src/index.ts"
import { Reaction, react } from "../src/internal/follow.ts"
import * as Wire from "../src/internal/wire.ts"
import { objectInfo } from "./fixtures/objectInfo.ts"

// The fixture is known to decode; a failure there is a broken test, not a result.
const nodeSpecs = Schema.decodeUnknownEffect(ComfySchema.ObjectInfo)(objectInfo).pipe(
  Effect.map(NodeSpec.fromObjectInfo),
  Effect.orDie
)

// API-format nodes over the fixture's classes and one the server lacks, with
// values, links and nonsense mixed in.
const ApiNodes = Schema.Record(
  Schema.String.check(Schema.isMaxLength(3)),
  Schema.Struct({
    class_type: Schema.Literals([...Record.keys(objectInfo), "NotInstalled"]),
    inputs: Schema.Record(
      Schema.String.check(Schema.isMaxLength(12)),
      Schema.Union([Schema.String, Schema.Finite, Schema.Boolean, Schema.Tuple([Schema.String, Schema.Int])])
    )
  })
)

describe("follow.react", () => {
  // Planted bug: ExecutionError without the `ours` check emitted another prompt's failure.
  it.prop(
    "never emits for an event about another prompt",
    { event: ComfyEvents.ServerEvent, followed: ComfySchema.PromptId, previews: Schema.Boolean, own: Schema.Boolean },
    ({ event, followed, previews, own }) => {
      const other = "promptId" in event && event.promptId !== followed
      const reaction = react({ promptId: followed, previews, own }, event, true)
      return !other || !Reaction.$is("Emit")(reaction)
    }
  )

  // Planted bug: `executing` with no node (the prompt finished) was skipped, so the stream never ended.
  it.prop(
    "never skips the end of the followed prompt",
    { event: ComfyEvents.ServerEvent, previews: Schema.Boolean, own: Schema.Boolean },
    ({ event, previews, own }) => {
      const followed = ("promptId" in event ? event.promptId : undefined) ?? ComfySchema.PromptId.make("p")
      const reaction = react({ promptId: followed, previews, own }, event, true)
      const ends =
        ComfyEvents.ServerEvent.isAnyOf(["ExecutionError", "ExecutionInterrupted"])(event) ||
        (ComfyEvents.ServerEvent.guards.Executing(event) && event.node === null)
      return !ends || !Reaction.$is("Skip")(reaction)
    }
  )
})

describe("Template.make", () => {
  // Planted bug: a node's class read from the specs without a lookup died on a class the server lacks.
  it.effect.prop("checks any API-format workflow without dying", { workflow: ApiNodes }, ({ workflow }) =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(Template.make(workflow, yield* nodeSpecs))
      assert.isFalse(Exit.hasDies(exit))
      if (Exit.isSuccess(exit)) {
        for (const parameter of exit.value.parameters) {
          assert.isTrue(Record.has(workflow, parameter.node))
        }
      }
    })
  )
})

const sorted = (entries: ReadonlyArray<ComfySchema.QueueEntry>) =>
  Array.every(Array.zip(entries, Array.drop(entries, 1)), ([a, b]) => a.number <= b.number)

describe("wire", () => {
  // Planted bug: toQueue kept ComfyUI's order, which is not the queue order.
  it.prop("orders the queue by number and finds every queued prompt", { queue: Wire.RawQueue }, ({ queue }) => {
    const ordered = Wire.toQueue(queue)
    return (
      sorted(ordered.pending) &&
      sorted(ordered.running) &&
      Array.every([...queue.queue_running, ...queue.queue_pending], (item) =>
        Option.isSome(Wire.findItem(queue, item[1]))
      )
    )
  })
})
