/**
 * What the add-on answers, as it writes it, and what this library makes of
 * it. `effect-comfy-bridge`'s `bridge/routes.py` and `bridge/describe.py`
 * write these.
 */
import { Array, Match, Record, Schema } from "effect"
import { ValueInfo } from "../ValueInfo.ts"

/** The protocol this library speaks, which the add-on's `PROTOCOL` must be. */
export const protocol = 1

/** `sessions/open`. */
export const Opened = Schema.Struct({
  key: Schema.RedactedFromValue(Schema.String),
  /** In seconds, as the add-on set it: at least 10, at most a day. */
  lease: Schema.Finite
})

/** A refusal: `type` tells which, and `version` and `protocol` come with `wrong_protocol`. */
export const Refusal = Schema.Struct({
  error: Schema.Struct({
    type: Schema.String,
    message: Schema.String,
    version: Schema.optional(Schema.String),
    protocol: Schema.optional(Schema.Finite)
  })
})

// JSON has no word for these numbers, so the add-on writes them as text.
const PlainNumber = Schema.Union([Schema.Finite, Schema.Literals(["NaN", "Infinity", "-Infinity"])])

const plainKinds = [
  Schema.Struct({ kind: Schema.Literal("text"), text: Schema.String }),
  // As text, since a seed can be more than a JavaScript number holds.
  Schema.Struct({ kind: Schema.Literal("integer"), integer: Schema.BigIntFromString }),
  Schema.Struct({ kind: Schema.Literal("number"), number: PlainNumber }),
  Schema.Struct({ kind: Schema.Literal("boolean"), boolean: Schema.Boolean }),
  Schema.Struct({ kind: Schema.Literal("nothing") })
] as const

/** One value of a step: itself when it is plain, or else only its Python type. */
export const Summary = Schema.Union([
  ...plainKinds,
  Schema.Struct({ kind: Schema.Literal("other"), type: Schema.String })
])

export type Summary = typeof Summary.Type

const some = <S extends Schema.Constraint>(item: S) => Schema.Struct({ items: Schema.Array(item), more: Schema.Finite })

/** What one output gave: a list, which holds one value unless the node gives several. */
export const Kept = some(Summary)

export type Kept = typeof Kept.Type

/** `steps/collect`. */
export const Collected = Schema.Struct({
  arrived: Schema.Boolean,
  finished: Schema.Boolean,
  closed: Schema.Boolean,
  values: Schema.Record(Schema.String, Kept)
})

export type Collected = typeof Collected.Type

const Range = Schema.Struct({ min: Schema.Finite, max: Schema.Finite })

const Tensor = Schema.Struct({
  kind: Schema.Literal("tensor"),
  type: Schema.String,
  shape: Schema.Array(Schema.Finite),
  dtype: Schema.String,
  device: Schema.String,
  range: Schema.NullOr(Range),
  nan: Schema.NullOr(Schema.Boolean),
  infinite: Schema.NullOr(Schema.Boolean)
})

const Network = Schema.Struct({
  kind: Schema.Literal("network"),
  type: Schema.String,
  parameters: Schema.Finite,
  dtypes: Schema.Array(Schema.String)
})

type Flat = Exclude<Summary, { readonly kind: "other" }> | typeof Tensor.Type | typeof Network.Type

type Described =
  | Flat
  | {
      readonly kind: "record"
      readonly type: string
      readonly entries: Readonly<Record<string, Described>>
      readonly more: number
    }
  | {
      readonly kind: "object"
      readonly type: string
      readonly holds: Readonly<Record<string, Described>>
      readonly more: number
    }
  | {
      readonly kind: "list"
      readonly type: string
      readonly items: ReadonlyArray<Described>
      readonly more: number
    }

const Inner = Schema.suspend((): Schema.Codec<Described, unknown> => Described)

const Described = Schema.Union([
  ...plainKinds,
  Tensor,
  Network,
  Schema.Struct({
    kind: Schema.Literal("record"),
    type: Schema.String,
    entries: Schema.Record(Schema.String, Inner),
    more: Schema.Finite
  }),
  Schema.Struct({
    kind: Schema.Literal("object"),
    type: Schema.String,
    holds: Schema.Record(Schema.String, Inner),
    more: Schema.Finite
  }),
  Schema.Struct({
    kind: Schema.Literal("list"),
    type: Schema.String,
    items: Schema.Array(Inner),
    more: Schema.Finite
  })
])

/** `values/describe`: what each value of one output is. */
export const Descriptions = some(Described)

/** A number, also when the add-on wrote it as text: these are the names JavaScript has for them too. */
export const toNumber = (written: typeof PlainNumber.Type): number => Number(written)

const { cases } = ValueInfo

const infoOf = (described: Described): ValueInfo =>
  Match.value(described).pipe(
    Match.discriminatorsExhaustive("kind")({
      text: ({ text }): ValueInfo => cases.Text.make({ value: text }),
      integer: ({ integer }) => cases.Integer.make({ value: integer }),
      number: ({ number }) => cases.Number.make({ value: toNumber(number) }),
      boolean: ({ boolean }) => cases.Boolean.make({ value: boolean }),
      nothing: () => cases.Nothing.make({}),
      tensor: ({ device, dtype, infinite, nan, range, shape, type }) =>
        cases.Tensor.make({
          type,
          shape,
          dtype,
          device,
          range: range ?? undefined,
          hasNaN: nan ?? undefined,
          hasInfinity: infinite ?? undefined
        }),
      network: ({ dtypes, parameters, type }) => cases.Network.make({ type, parameters, dtypes }),
      record: ({ entries, more, type }) =>
        cases.Object.make({ type, entries: Record.map(entries, (entry) => infoOf(entry)), more }),
      object: ({ holds, more, type }) =>
        cases.Object.make({ type, entries: Record.map(holds, (entry) => infoOf(entry)), more }),
      list: ({ items, more, type }) => cases.List.make({ type, items: Array.map(items, (item) => infoOf(item)), more })
    })
  )

/** What an output holds, from what each of its values is. */
export const toValueInfo = ({ items, more }: typeof Descriptions.Type): ValueInfo => {
  const infos = Array.map(items, (item) => infoOf(item))
  const only = infos[0]
  return only !== undefined && infos.length === 1 && more === 0 ? only : cases.Several.make({ items: infos, more })
}
