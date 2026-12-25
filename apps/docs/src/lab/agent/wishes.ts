/**
 * What someone asks an agent for, and what the agent makes of it. Its words and
 * the values it wants are written here by hand: no model reads or writes them.
 */
import { Array, Option, Record, Schema } from "effect"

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
  /** What it says once it has the picture, which depends on what it could set. */
  readonly says: (sent: Values) => string
}

const isSent = (sent: Values, param: Param): boolean => Record.has(sent, param)

/** It can't say what to paint, so the picture is the workflow's own. */
const always = "This tool only ever paints a lighthouse. It doesn\u{2019}t let me say what."

export const wishes: ReadonlyArray<Wish> = [
  {
    id: "planet",
    asks: "Make me a lock screen: a ringed planet over the mountains.",
    wants: { prompt: "a ringed planet over the mountains, starry night", width: 832, height: 1216 },
    says: (sent) =>
      !isSent(sent, "prompt")
        ? always
        : isSent(sent, "width") && isSent(sent, "height")
          ? "Here is your lock screen."
          : "Here is the planet, but not in the shape of a screen. I can\u{2019}t set the whole size."
  },
  {
    id: "sail",
    asks: "A quick draft of a red sailboat at sunset, please.",
    wants: { prompt: "a red sailboat on the sea at sunset", steps: 8 },
    says: (sent) =>
      !isSent(sent, "prompt")
        ? always
        : isSent(sent, "steps")
          ? "Here is a draft, in 8 steps."
          : "Here it is, though it took all 28 steps. I can\u{2019}t set those."
  },
  {
    id: "balloons",
    asks: "I need a banner with hot air balloons.",
    wants: { prompt: "hot air balloons over a meadow at dawn", width: 1216, height: 832 },
    says: (sent) =>
      !isSent(sent, "prompt")
        ? always
        : isSent(sent, "width") && isSent(sent, "height")
          ? "Here is your banner."
          : "Here are the balloons, but not as a banner. I can\u{2019}t set the whole size."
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
