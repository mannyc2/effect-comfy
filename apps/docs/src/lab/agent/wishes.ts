/**
 * What someone asks an agent for, and the values that the agent wants for it.
 * They are written here by hand: no model reads the words.
 */
import { Array, Option, Schema } from "effect"

/** What the workflow's tool can let an agent set. */
export const Param = Schema.Literals(["prompt", "width", "height", "steps"])
export type Param = typeof Param.Type
export const params = Param.literals

/** The values of a call. */
export const Values = Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Finite]))
export type Values = typeof Values.Type

export const WishId = Schema.Literals(["planet", "sail", "balloons"])
export type WishId = typeof WishId.Type

export interface Wish {
  readonly id: WishId
  readonly asks: string
  /** What the agent would set, if it may. */
  readonly wants: Values
}

export const wishes: ReadonlyArray<Wish> = [
  {
    id: "planet",
    asks: "Make me a lock screen: a ringed planet over the mountains.",
    wants: { prompt: "a ringed planet over the mountains, starry night", width: 832, height: 1216 }
  },
  {
    id: "sail",
    asks: "A quick draft of a red sailboat at sunset, please.",
    wants: { prompt: "a red sailboat on the sea at sunset", steps: 8 }
  },
  {
    id: "balloons",
    asks: "I need a banner with hot air balloons.",
    wants: { prompt: "hot air balloons over a meadow at dawn", width: 1216, height: 832 }
  }
]
const [first] = wishes

/** What the page starts with. */
export const usual: { readonly wish: WishId; readonly picked: ReadonlyArray<Param> } = {
  wish: "planet",
  picked: ["prompt", "width", "height"]
}

export const wishOf = (id: WishId): Wish =>
  Option.getOrThrow(
    Option.orElse(
      Array.findFirst(wishes, (wish) => wish.id === id),
      () => Option.fromUndefinedOr(first)
    )
  )
