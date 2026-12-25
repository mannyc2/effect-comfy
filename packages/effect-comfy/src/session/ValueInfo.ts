/**
 * What a value ComfyUI holds is, as `NodeSession`'s `inspect` tells it.
 *
 * @since 0.0.7
 */
import { Array, Record, Schema } from "effect"

const leaves = {
  Text: { value: Schema.String },
  Integer: { value: Schema.BigInt },
  // oxlint-disable-next-line effecttsgo/schema-number -- a node can give NaN or an infinity, which is worth knowing
  Number: { value: Schema.Number },
  Boolean: { value: Schema.Boolean },
  Nothing: {},
  Tensor: {
    /** The Python type, such as `torch.Tensor`. */
    type: Schema.String,
    shape: Schema.Array(Schema.Finite),
    /** Such as `float32`. */
    dtype: Schema.String,
    /** Such as `cpu` or `cuda:0`. */
    device: Schema.String,
    range: Schema.UndefinedOr(Schema.Struct({ min: Schema.Finite, max: Schema.Finite })),
    hasNaN: Schema.UndefinedOr(Schema.Boolean),
    hasInfinity: Schema.UndefinedOr(Schema.Boolean)
  },
  Network: { type: Schema.String, parameters: Schema.Finite, dtypes: Schema.Array(Schema.String) }
}

const Leaf = Schema.TaggedUnion(leaves)

/**
 * A tensor: a picture, a mask, a latent's samples, a text's embedding.
 *
 * `range` is over its finite numbers, and `undefined` when it has none.
 * `hasNaN` and `hasInfinity` are `undefined` for the few kinds the add-on
 * does not look into, such as complex numbers.
 *
 * @since 0.0.7
 * @category models
 */
export type Tensor = typeof Leaf.cases.Tensor.Type

/**
 * Anything with named parts. For a Python `dict`, such as a `LATENT`, all of
 * them; for another object, such as a `MODEL`, only the tensors and networks
 * it holds. `more` counts the parts left out of a large or deep one.
 *
 * @since 0.0.7
 * @category models
 */
export interface Parts {
  readonly _tag: "Object"
  readonly type: string
  readonly entries: Readonly<Record<string, ValueInfo>>
  readonly more: number
}

/**
 * A Python list or tuple, such as a `CONDITIONING`. `more` counts the items
 * left out of a long or deep one.
 *
 * @since 0.0.7
 * @category models
 */
export interface Items {
  readonly _tag: "List"
  readonly type: string
  readonly items: ReadonlyArray<ValueInfo>
  readonly more: number
}

/**
 * More than one value for one output, or none, as from a node that gives a
 * list. A node that reads it runs once for each.
 *
 * @since 0.0.7
 * @category models
 */
export interface Several {
  readonly _tag: "Several"
  readonly items: ReadonlyArray<ValueInfo>
  readonly more: number
}

const Inner = Schema.suspend((): Schema.Codec<ValueInfo> => ValueInfo)

/**
 * What a value is.
 *
 * - `Text`, `Integer`, `Number`, `Boolean`, `Nothing`: the value itself. An
 *   integer is a `bigint`, since a seed can be more than a `number` holds.
 * - `Tensor`: see `Tensor`.
 * - `Network`: a neural network, with how many `parameters` it has and in
 *   which `dtypes`.
 * - `Object`, `List`, `Several`: see `Parts`, `Items` and `Several`.
 *
 * @since 0.0.7
 * @category models
 */
export const ValueInfo = Schema.TaggedUnion({
  ...leaves,
  Object: { type: Schema.String, entries: Schema.Record(Schema.String, Inner), more: Schema.Finite },
  List: { type: Schema.String, items: Schema.Array(Inner), more: Schema.Finite },
  Several: { items: Schema.Array(Inner), more: Schema.Finite }
})

/**
 * @since 0.0.7
 * @category models
 */
export type ValueInfo = Items | Parts | Several | typeof Leaf.Type

/**
 * Every tensor in a value, however deep.
 *
 * **Example** (Reading the shape of a latent)
 *
 * ```ts import.meta.vitest
 * import { ValueInfo } from "effect-comfy/session"
 *
 * const samples = ValueInfo.ValueInfo.cases.Tensor.make({
 *   type: "torch.Tensor",
 *   shape: [1, 4, 64, 64],
 *   dtype: "float32",
 *   device: "cpu",
 *   range: { min: -3.5, max: 4 },
 *   hasNaN: false,
 *   hasInfinity: false
 * })
 * const latent = ValueInfo.ValueInfo.cases.Object.make({ type: "dict", entries: { samples }, more: 0 })
 *
 * ValueInfo.tensors(latent).map((tensor) => tensor.shape) // => [[1, 4, 64, 64]]
 * ValueInfo.hasNaN(latent) // => false
 * ```
 *
 * @since 0.0.7
 * @category getters
 */
export const tensors = (info: ValueInfo): ReadonlyArray<Tensor> => {
  if (ValueInfo.guards.Tensor(info)) {
    return [info]
  }
  if (ValueInfo.guards.Object(info)) {
    return Array.flatMap(Record.values(info.entries), (entry) => tensors(entry))
  }
  return ValueInfo.guards.List(info) || ValueInfo.guards.Several(info)
    ? Array.flatMap(info.items, (item) => tensors(item))
    : []
}

/**
 * Whether any tensor in a value has NaN, which is what a picture that comes
 * out black often is. Only the tensors that `tensors` gives count: not what
 * `more` left out, and not a network's own weights.
 *
 * @since 0.0.7
 * @category predicates
 */
export const hasNaN = (info: ValueInfo): boolean => Array.some(tensors(info), (tensor) => tensor.hasNaN === true)
