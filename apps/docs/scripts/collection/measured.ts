/**
 * The workflows that someone ran and measured, by their names in ComfyUI's gallery.
 *
 * `workflows/measured.json` has the numbers, of 25 December 2026: ComfyUI
 * 0.48.0 on a rented RTX 4090, each workflow as the gallery has it, the second
 * run after its files were read. For `smaller`, other data filled the card until
 * only so many GB were left, so those runs have the speed of an RTX 4090.
 *
 * LTX-2.3's ran in an older version, which reads one more text. That took less
 * than 2 of its 53 seconds.
 */
import { Array, Effect, FileSystem, Number, Option, Order, Record, Schema } from "effect"
import type { ApiWorkflow } from "effect-comfy/workflow"
import type { Cost } from "../../src/data/Collection.ts"
import { GpuId } from "../../src/data/Gpus.ts"
import type { Take } from "../../src/data/RecipePage.ts"

const Node = Schema.Struct({
  class: Schema.String,
  seconds: Schema.Finite,
  /** Of a sampler: how many steps it made, in all its runs, and the seconds of one. */
  steps: Schema.optionalKey(Schema.Int),
  step: Schema.optionalKey(Schema.Finite)
})

const Run = Schema.Struct({
  seconds: Schema.Finite,
  /** Seconds more, the first time. */
  load: Schema.Finite,
  /** The most in use on the card, in GB. */
  memory: Schema.Finite,
  /** The most of the computer's own memory that ComfyUI took, in GB. */
  computer: Schema.Finite,
  /** Seconds with only so many GB left. A size that it has room in is left out. */
  smaller: Schema.Record(Schema.String, Schema.Finite),
  /** The same, where someone stopped it at that time. */
  stopped: Schema.Record(Schema.String, Schema.Finite),
  /** With only so many GB left it ran out of memory. */
  tooSmall: Schema.Array(Schema.Finite),
  /** Seconds on other cards. */
  cards: Schema.Record(Schema.String, Schema.Finite),
  /** What each node took. One that isn't here took no time. */
  nodes: Schema.Record(Schema.String, Node)
})
export type Run = typeof Run.Type

const Runs = Schema.fromJsonString(Schema.Record(Schema.String, Run))

export const runs = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  return yield* Schema.decodeEffect(Runs)(yield* fs.readFileString("workflows/measured.json"))
})

/**
 * The gallery's workflow is no longer the one that was measured, or a card
 * isn't one of the site's. Measure it again, or take it out of `workflows/measured.json`.
 */
export class MeasuredAnother extends Schema.TaggedError<MeasuredAnother, { readonly brand: unique symbol }>()(
  "MeasuredAnother",
  { template: Schema.String, unknown: Schema.Array(Schema.String) }
) {
  override get message(): string {
    return `${this.template} in workflows/measured.json isn't what the gallery has: ${Array.join(this.unknown, ", ")}`
  }
}

/** Fails for a run with nodes that the workflow hasn't. */
export const checked = Effect.fnUntraced(function* (template: string, run: Run, workflow: ApiWorkflow.ApiWorkflow) {
  const unknown = [
    ...Array.map(
      Array.filter(
        Record.toEntries(run.nodes),
        ([node, ran]) => !Option.exists(Record.get(workflow, node), (each) => each.class_type === ran.class)
      ),
      ([node, ran]) => `${ran.class} ${node}`
    ),
    ...Array.filter(Record.keys(run.cards), (card) => !Array.contains(GpuId.literals, card))
  ]
  return yield* Array.isReadonlyArrayEmpty(unknown)
    ? Effect.succeed(run)
    : Effect.fail(new MeasuredAnother({ template, unknown }))
})

const round = (value: number, digits: number): number => Number.round(value, digits)

export const costOf = (run: Run): Cost => {
  const { cards, computer, load, memory, nodes, seconds, smaller, stopped, tooSmall } = run
  const sampling = Array.map(Record.values(nodes), ({ step = 0, steps = 0 }) => ({ steps, seconds: step * steps }))
  const [steps, stepping] = [
    Number.sumAll(Array.map(sampling, (each) => each.steps)),
    Number.sumAll(Array.map(sampling, (each) => each.seconds))
  ]
  // One run is never quite as long as the next, and less memory makes none quicker.
  const times = (took: number): number => Math.max(1, round(took / seconds, 3))
  const sized = (sizes: Readonly<Record<string, number>>) =>
    Array.map(Record.toEntries(sizes), ([size, took]) => ({ memory: globalThis.Number(size), times: times(took) }))
  return {
    load,
    once: round(seconds - stepping, 2),
    step: steps === 0 ? 0 : round(stepping / steps, 4),
    steps,
    memory,
    measured: {
      computer,
      smaller: Array.sortWith(
        [
          ...sized(smaller),
          ...Array.map(sized(stopped), (each) => ({ ...each, isCut: true as const })),
          ...Array.map(tooSmall, (size) => ({ memory: size, times: null }))
        ],
        (each) => each.memory,
        Order.flip(Order.Number)
      ),
      cards: Record.map(cards, (took) => round(took / seconds, 3))
    }
  }
}

/** What each node took, with the files that each reads as they are estimated. */
export const takesOf = ({ nodes }: Run, estimated: ReadonlyArray<Take>): ReadonlyArray<Take> =>
  Array.map(estimated, ({ load, node }) => {
    const own = Record.get(nodes, node)
    return {
      node,
      seconds: Option.match(own, { onNone: () => 0, onSome: ({ seconds }) => seconds }),
      ...(load !== undefined && { load }),
      ...Record.getSomes({
        steps: Option.flatMapNullishOr(own, ({ steps }) => steps),
        step: Option.flatMapNullishOr(own, ({ step }) => step)
      })
    }
  })
