/**
 * What of the code someone points at. The code moves by itself as well: it
 * scrolls, and what opens in it pushes the rest down. Then something else is
 * under a pointer that nobody moved, and that is not pointing. It counts again
 * once the pointer has gone further than a hand trembles.
 */
import type { Point } from "../data/Doc.ts"
import type { Focus } from "./world.ts"

export interface Pointing {
  /** What the page was told last. After a press it has forgotten that. */
  readonly told: Focus | null | "unknown"
  /** Where the pointer is, if it is over the code. */
  readonly at: Point | null
  /** Where the pointer was when the code moved. */
  readonly rests: Point | null
}

export const nowhere: Pointing = { told: null, at: null, rests: null }

/** What to tell the page, if there is anything. */
export type Told = readonly [next: Pointing, tell: { readonly focus: Focus | null } | undefined]

const trembles = 8

const isSame = (one: Focus | null, other: Pointing["told"]): boolean =>
  one === other ||
  (one !== null && other !== null && other !== "unknown" && one.node === other.node && one.input === other.input)

const telling = (state: Pointing, focus: Focus | null): Told => [
  { ...state, told: focus },
  isSame(focus, state.told) ? undefined : { focus }
]

/** Someone moved the pointer, and this is under it now. */
export const moved = ({ rests, told }: Pointing, at: Point, focus: Focus | null): Told =>
  rests !== null && Math.hypot(at.x - rests.x, at.y - rests.y) < trembles
    ? [{ told, at, rests }, undefined]
    : telling({ told, at, rests: null }, focus)

/** The pointer is not over the code any more. */
export const left = (state: Pointing): Told => telling({ ...state, at: null, rests: null }, null)

/** The code moved below the pointer, and this is under it now. What someone pointed at is not, if that is something else. */
export const shifted = (state: Pointing, focus: Focus | null): Told => {
  const next = { ...state, rests: state.at }
  return state.told === null || state.told === "unknown" || isSame(focus, state.told)
    ? [next, undefined]
    : telling(next, null)
}

/** Someone pressed there. The page goes where that leads, and forgets what was pointed at. */
export const pressed = (at: Point): Pointing => ({ told: "unknown", at, rests: at })
