/**
 * Properties checked over generated inputs. Each one was seen to fail with a
 * planted bug before it was trusted; the bug is named beside it.
 */
import { assert, describe, it } from "@effect/vitest"
import { Arbitrary, Array, Effect, Exit, Option, Order, Record, Result, Schema } from "effect"
import { ComfyEvents, ComfySchema } from "../src/index.ts"
import { NodeCodegen } from "../src/graph/index.ts"
import { NodeSpec, Template } from "../src/workflow/index.ts"
import { Reaction, react } from "../src/internal/follow.ts"
import * as Wire from "../src/internal/wire.ts"
import { objectInfo } from "../src/testing/Samples.ts"

// The fixture is known to decode; a failure there is a broken test, not a result.
const nodeSpecs = Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(objectInfo).pipe(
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

// Names that are easy to get wrong as object keys, identifiers or export
// names, mixed with any string.
const name = Arbitrary.schema(
  Schema.Union([
    Schema.Literals([
      "__proto__",
      "toString",
      "constructor",
      "delete",
      "default",
      "Graph",
      "generatedFrom",
      "a b",
      'say "hi"',
      "\\",
      "1st",
      "",
      "\ud800"
    ]),
    Schema.String
  ])
)

// Node classes keyed by class type, with those names as class and input names.
const nodeClasses = Arbitrary.map(
  Arbitrary.array(
    Arbitrary.all({
      spec: Arbitrary.schema(NodeSpec.NodeSpec),
      classType: name,
      inputs: Arbitrary.array(name, { maxLength: 4 })
    }),
    { maxLength: 6 }
  ),
  (classes) =>
    Record.fromEntries(
      Array.map(classes, ({ classType, inputs, spec }) => [
        classType,
        { ...spec, classType, inputs: Array.zipWith(spec.inputs, inputs, (slot, input) => ({ ...slot, name: input })) }
      ])
    )
)

const GeneratedNode = Schema.Struct({
  classType: Schema.String,
  inputs: Schema.Record(Schema.String, Schema.Unknown)
})

const GeneratedModule = Schema.Record(Schema.String, Schema.Unknown)

const Metadata = Schema.Struct({ hashes: Schema.Record(Schema.String, Schema.String) })

// Runs a generated module, with `Graph` from this package, and reads its exports.
const load = (source: string) =>
  Effect.promise(
    (): Promise<unknown> => import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(source)}`)
  ).pipe(
    Effect.flatMap((module) => Schema.decodeUnknownEffect(GeneratedModule)(module)),
    Effect.orDie
  )

const importFrom = new URL("../src/graph/index.ts", import.meta.url).href

// A class is exported under its real name too, unless that is the metadata's
// name or not one a module can export (a lone surrogate).
const exportedAs = (classType: string): boolean => classType !== "generatedFrom" && !/\p{Surrogate}/u.test(classType)

describe("NodeCodegen", () => {
  // Planted bug: the hash entry read only bare and quoted keys, so `["__proto__"]` was dropped.
  it.prop("reads back the hash it records for every class", { specs: nodeClasses }, ({ specs }) => {
    const generated = NodeCodegen.generate(specs)
    assert.deepStrictEqual(NodeCodegen.recordedHashes(generated.source), Option.some(generated.hashes))
  })

  // Planted bug: a key written as plain `__proto__` set the prototype, so the input was lost.
  // It also found that a class name with a lone surrogate was exported under that name, which no module can load.
  it.effect.prop(
    "writes a module that runs and exports every class with its inputs",
    { specs: nodeClasses },
    ({ specs }) =>
      Effect.gen(function* () {
        const generated = NodeCodegen.generate(specs, { importFrom })
        const exports = yield* load(generated.source)
        const metadata = yield* Schema.decodeUnknownEffect(Metadata)(exports["generatedFrom"])
        assert.deepStrictEqual(metadata.hashes, generated.hashes)
        const nodes = Array.filterMap(Record.values(exports), (value) =>
          Result.fromOption(Schema.decodeUnknownOption(GeneratedNode)(value), () => undefined)
        )
        for (const spec of Record.values(specs)) {
          const node = Array.findFirst(nodes, (candidate) => candidate.classType === spec.classType)
          assert.isTrue(Option.isSome(node), spec.classType)
          if (Option.isSome(node)) {
            assert.deepStrictEqual(
              Array.sort(Record.keys(node.value.inputs), Order.String),
              Array.sort(Array.dedupe(Array.map(spec.inputs, (slot) => slot.name)), Order.String)
            )
          }
          if (exportedAs(spec.classType)) {
            const named = Option.flatMap(Record.get(exports, spec.classType), (value) =>
              Schema.decodeUnknownOption(GeneratedNode)(value)
            )
            assert.deepStrictEqual(
              Option.map(named, (found) => found.classType),
              Option.some(spec.classType)
            )
          }
        }
      })
  )
})
