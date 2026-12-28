/**
 * A close look at a few steps of a run: every operation that the GPU ran in them.
 *
 * A run is looked at only when it asks for it, as `comfy run --profile` does with the
 * `extraData` that `asking` gives. ComfyUI's add-on (`comfyui/effect-comfy-bridge`, from 0.4.0)
 * then has PyTorch's own profiler on for two steps of the first sampler, after the step that the
 * model comes in with, or for one when a step goes through the model many times. What it saw is in
 * the run's notes, as `profile` (`RunInside`).
 *
 * `step` says where the time of one step went, and `means` what follows from it.
 *
 * @since 0.0.16
 */
import { Array, Effect, Match, Number, Option, Order, Predicate, Schema, String } from "effect"

const Ms = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))

/**
 * What a prompt's `extraData` has in it to be looked at closely. A ComfyUI without the add-on
 * takes no notice of it.
 *
 * @since 0.0.16
 * @category constants
 */
export const asking = { effect_comfy_profile: 2 } as const

/**
 * Why a run that asked for a close look has none.
 *
 * - `steps`: no sampler took more than one step.
 * - `gpu`: there is no NVIDIA GPU.
 * - `busy`: PyTorch's profiler was on already.
 * - `memory`: the computer had too little memory free.
 * - `large`: a step went through the model more often than is looked at.
 * - `stopped`: the sampler ended in the middle of it, or another began within it.
 * - `unread`: ComfyUI was not done reading it when the run was over.
 * - `failed`: ComfyUI's log says why.
 *
 * @since 0.0.16
 * @category models
 */
export const Missing = Schema.Struct({
  missing: Schema.Literals(["steps", "gpu", "busy", "memory", "large", "stopped", "unread", "failed"]).pipe(
    Schema.catchDecoding(() => Effect.succeedSome("failed" as const))
  )
})

/**
 * @since 0.0.16
 * @category models
 */
export type Missing = typeof Missing.Type

/**
 * What the GPU did in `steps` steps of a node, from `at` on, for `ms`. Times are in milliseconds.
 *
 * - `computes`: how long it computed. `moves`: how long it did nothing but copy to or from the computer's
 *   memory. `waits`: how long it did nothing. Together they are `ms`.
 * - `arrives`: how long data came from the computer's memory, which can go on while it computes. `stalls`: the
 *   part of that in which it computed nothing.
 * - `ops`: each operation as PyTorch calls it, how often it ran, and how long that took. Copies are among them,
 *   most of which can go on while it computes.
 * - `each`: every single one in turn: which operation, as a place in `names`, when it began, in microseconds
 *   after `at`, and how many it took. `more` were left out.
 *
 * Of several GPUs, it is the one that computed the longest.
 *
 * @since 0.0.16
 * @category models
 */
export const Looked = Schema.Struct({
  node: Schema.String,
  steps: Schema.Finite.check(Schema.isGreaterThan(0)),
  at: Ms,
  ms: Ms,
  computes: Ms,
  moves: Ms,
  waits: Ms,
  arrives: Ms,
  stalls: Ms,
  ops: Schema.Array(Schema.Tuple([Schema.String, Schema.Int, Ms])),
  names: Schema.Array(Schema.String),
  each: Schema.Array(Schema.Tuple([Schema.Int, Schema.Finite, Ms])),
  more: Schema.Int
})

/**
 * @since 0.0.16
 * @category models
 */
export type Looked = typeof Looked.Type

/**
 * One that can't be read counts as failed, and costs a run none of its other notes.
 *
 * @since 0.0.16
 * @category models
 */
export const Profile = Schema.Union([Missing, Looked]).pipe(
  Schema.catchDecoding(() => Effect.succeedSome({ missing: "failed" as const }))
)

/**
 * @since 0.0.16
 * @category models
 */
export type Profile = typeof Profile.Type

/**
 * @since 0.0.16
 * @category guards
 */
export const isLooked = (profile: Profile): profile is Looked => !Predicate.hasProperty(profile, "missing")

/**
 * What kind of work an operation is.
 *
 * - `matrices`: multiplies them, which is what the layers of a model mostly are.
 * - `elements`: reckons with each number by itself: activations, scaling, adding.
 * - `rewriting`: copies or converts numbers within the GPU, such as from one precision to another.
 * - `copies`: to the GPU, or from it.
 * - `compiled`: what `torch.compile` made out of several.
 *
 * @since 0.0.16
 * @category models
 */
export const Kind = Schema.Literals([
  "attention",
  "matrices",
  "convolution",
  "normalization",
  "elements",
  "rewriting",
  "copies",
  "compiled",
  "other"
])

/**
 * @since 0.0.16
 * @category models
 */
export type Kind = typeof Kind.Type

// By the name behind the `::`, the first that fits.
const kinds: ReadonlyArray<readonly [name: RegExp, kind: Kind]> = [
  [/^copy (?:to|from) the GPU$/, "copies"],
  [/^(?:copy|copy_|to|_to_copy|cat|stack|index\w*|gather|scatter\w*|repeat\w*|clone|contiguous)$/, "rewriting"],
  [/^compiled$/, "compiled"],
  [/^other$/, "other"],
  [/attention|attn|^sage/i, "attention"],
  [/conv(?:olution|_?[123]d|_transpose|_depthwise)/, "convolution"],
  [/norm(?!al)|adaln/, "normalization"],
  [/^_?(?:mm|bmm|addmm|baddbmm|addbmm|matmul|linear|mv|addmv)$|gemm|gemv|scaled_mm|(?:^|_)linear(?:_|$)/, "matrices"]
]

/**
 * What kind of work an operation is, by its name.
 *
 * **Example** (Operations of PyTorch and of ComfyUI)
 *
 * ```ts import.meta.vitest
 * import { RunProfile } from "effect-comfy/records"
 *
 * RunProfile.kindOf("aten::addmm") // => "matrices"
 * RunProfile.kindOf("aten::_scaled_dot_product_flash_attention") // => "attention"
 * RunProfile.kindOf("aten::tanh") // => "elements"
 * ```
 *
 * @since 0.0.16
 * @category getters
 */
export const kindOf = (operation: string): Kind => {
  const name = Option.getOrElse(Array.last(String.split(operation, "::")), () => operation)
  return Option.match(
    Array.findFirst(kinds, ([pattern]) => pattern.test(name)),
    { onNone: () => "elements", onSome: ([, kind]) => kind }
  )
}

/**
 * An operation of one step, as PyTorch calls it, and how often it ran.
 *
 * @since 0.0.16
 * @category models
 */
export interface Operation {
  readonly name: string
  readonly count: number
  readonly ms: number
}

/**
 * Where the time of one step went, on average over those that were looked at, the longest first.
 *
 * - `kinds`: what the GPU computed, with the operations. Copies to and from the GPU are not among them.
 *
 * @since 0.0.16
 * @category models
 */
export interface Step {
  readonly ms: number
  readonly computes: number
  readonly moves: number
  readonly waits: number
  readonly arrives: number
  readonly stalls: number
  readonly kinds: ReadonlyArray<{
    readonly kind: Kind
    readonly ms: number
    readonly operations: ReadonlyArray<Operation>
  }>
}

const longestFirst = Order.mapInput(Order.flip(Order.Number), ({ ms }: { readonly ms: number }) => ms)

const sumOf = (all: ReadonlyArray<{ readonly ms: number }>): number => Number.sumAll(Array.map(all, ({ ms }) => ms))

/**
 * Where the time of one step went.
 *
 * **Example** (A model that does not fit on the GPU)
 *
 * ```ts import.meta.vitest
 * import { RunProfile } from "effect-comfy/records"
 *
 * const step = RunProfile.step({
 *   node: "3",
 *   steps: 2,
 *   at: 900,
 *   ms: 800,
 *   computes: 600,
 *   moves: 180,
 *   waits: 20,
 *   arrives: 360,
 *   stalls: 180,
 *   ops: [
 *     ["aten::mm", 420, 500],
 *     ["copy to the GPU", 200, 360],
 *     ["aten::mul", 800, 100]
 *   ],
 *   names: [],
 *   each: [],
 *   more: 0
 * })
 *
 * step.kinds[0] // => { kind: "matrices", ms: 250, operations: [{ name: "aten::mm", count: 210, ms: 250 }] }
 * step.arrives // => 180
 * step.moves // => 90
 * ```
 *
 * @since 0.0.16
 * @category getters
 */
export const step = ({ arrives, computes, moves, ms, ops, stalls, steps, waits }: Looked): Step => {
  const all = Array.sort(
    Array.map(ops, ([name, count, took]) => ({ name, count: count / steps, ms: took / steps })),
    longestFirst
  )
  return {
    ms: ms / steps,
    computes: computes / steps,
    moves: moves / steps,
    waits: waits / steps,
    arrives: arrives / steps,
    stalls: stalls / steps,
    kinds: Array.sort(
      Array.flatMap(Kind.literals, (kind) => {
        const operations = Array.filter(all, ({ name }) => kind !== "copies" && kindOf(name) === kind)
        return Array.isReadonlyArrayNonEmpty(operations) ? [{ kind, ms: sumOf(operations), operations }] : []
      }),
      longestFirst
    )
  }
}

// From these parts of a step on, a person can gain something from what held the GPU up. Data that arrives while it
// computes takes time too: the GPU then prepares it, and leaves less of its memory's speed to the rest.
const muchMoving = 0.05
const muchArriving = 0.1
const muchWaiting = 0.1

const percent = (part: number): string => `${Math.round(100 * part)}%`

// `28 of 392 ms of a step`
const outOf = (part: number, whole: number): string => `${Math.round(part)} of ${Math.round(whole)} ms of a step`

/**
 * What limits a step, and so what can make it faster, in a sentence or two.
 *
 * **Example** (The GPU is the limit)
 *
 * ```ts import.meta.vitest
 * import { RunProfile } from "effect-comfy/records"
 *
 * RunProfile.means({ ms: 345, computes: 339, moves: 0, waits: 6, arrives: 0, stalls: 0, kinds: [] }) // => "The GPU computed 98% of the time, so it is what limits a step. A smaller picture or a lighter version of the model makes one faster, more memory does not."
 * ```
 *
 * @since 0.0.16
 * @category getters
 */
export const means = ({ arrives, computes, moves, ms, stalls, waits }: Step): string => {
  const coming =
    arrives >= ms * muchArriving || stalls >= ms * muchMoving
      ? [
          `Data was copied to the GPU for ${outOf(arrives, ms)}, and for ${Math.round(stalls)} ms of that the GPU computed nothing. ` +
            "Most likely not all of the model fits there: a lighter version of it, or more of the GPU's memory free, makes a step faster."
        ]
      : []
  const leaving =
    moves - stalls >= ms * muchMoving
      ? [`The GPU stood still for ${outOf(moves - stalls, ms)} while data was copied from it.`]
      : []
  const waiting =
    waits >= ms * muchWaiting
      ? [
          `The GPU had nothing to do for ${outOf(waits, ms)}: it waited for the rest of the computer, such as its processor, its disk, or a preview being drawn. A faster GPU would not shorten that.`
        ]
      : []
  const held = [...coming, ...leaving, ...waiting]
  return Array.isReadonlyArrayNonEmpty(held)
    ? Array.join(held, " ")
    : `The GPU computed ${percent(computes / ms)} of the time, so it is what limits a step. A smaller picture or a lighter version of the model makes one faster, more memory does not.`
}

/**
 * Why there is no close look at a run that asked for one, as a sentence.
 *
 * **Example** (ComfyUI on a Mac)
 *
 * ```ts import.meta.vitest
 * import { RunProfile } from "effect-comfy/records"
 *
 * RunProfile.why({ missing: "gpu" }) // => "It needs an NVIDIA GPU."
 * ```
 *
 * @since 0.0.16
 * @category getters
 */
export const why = ({ missing }: Missing): string =>
  Match.value(missing).pipe(
    Match.withReturnType<string>(),
    Match.when(
      "steps",
      () =>
        "None of ComfyUI's own samplers ran for more than one step, and the first one is left out: the model comes in with it. " +
        "A run with the same settings as one before takes its result from the cache. With another seed the sampler runs."
    ),
    Match.when("gpu", () => "It needs an NVIDIA GPU."),
    Match.when("busy", () => "PyTorch's profiler was on already, for something else."),
    Match.when("memory", () => "The computer had less than 1.5 GB of memory free."),
    Match.when(
      "large",
      () =>
        "One step went through the model more than 16 times, as with tiles or a long video, which is too much to look at."
    ),
    Match.when("stopped", () => "The sampler ended in the middle of it, or another one began within it."),
    Match.when("unread", () => "ComfyUI was still reading what it saw when the run was over."),
    Match.when("failed", () => "ComfyUI's log says why."),
    Match.exhaustive
  )
