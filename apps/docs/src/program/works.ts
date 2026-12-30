/** What each ComfyUI did along the time of a run, as lanes of blocks. */
import { Array, Option } from "effect"
import { Output } from "./Output.ts"

const { Cut, Ended, Worked } = Output.guards
const isCut = Output.isAnyOf(["Cut", "Joined"])

/** A node at work. */
export interface Block {
  readonly from: number
  readonly to: number
  readonly prompt: string
  readonly name: string
  /** The type of what it makes. */
  readonly type: string
}

/** While it couldn't be reached. */
export interface Outage {
  readonly from: number
  readonly to: number
  /** It wasn't running. */
  readonly restarts?: true
}

export interface Lane {
  readonly server: string
  readonly blocks: ReadonlyArray<Block>
  readonly outages: ReadonlyArray<Outage>
}

/** The lanes up to a moment, in the order in which the servers got something to do. */
export const lanesOf = (outputs: ReadonlyArray<Output>, until: number): ReadonlyArray<Lane> => {
  const works = Array.filter(outputs, (each) => Worked(each))
  const ended = Option.map(
    Array.findFirst(outputs, (each) => Ended(each)),
    ({ at }) => at
  )
  const last = Math.min(
    until,
    Option.getOrElse(ended, () => until)
  )
  const cuts = Array.filter(outputs, (each) => isCut(each))
  return Array.map(Array.dedupe(Array.map([...works, ...cuts], ({ server }) => server)), (server) => {
    const own = Array.filter(works, (each) => each.server === server)
    const changes = Array.filter(cuts, (each) => each.server === server)
    return {
      server,
      outages: Array.getSomes(
        Array.map(changes, (each, index) =>
          Output.guards.Joined(each) || each.at >= last
            ? Option.none()
            : Option.some({
                from: each.at,
                to: Math.min(last, changes[index + 1]?.at ?? last),
                ...(each.restarts === true && { restarts: true as const })
              })
        )
      ),
      blocks: Array.getSomes(
        Array.map(own, ({ at, node, prompt }, index) => {
          // What it was at when it ended has no end of its own.
          const crash = Array.findFirst(changes, (each) => each.at > at && Cut(each) && each.restarts === true)
          const stopped = Option.match(crash, { onNone: () => last, onSome: (each) => each.at })
          const to = Math.min(last, stopped, own[index + 1]?.at ?? last)
          return node === undefined || at >= last ? Option.none() : Option.some({ from: at, to, prompt, ...node })
        })
      )
    }
  })
}

/** What a lane is at, at its end. */
export const atWork = (lanes: ReadonlyArray<Lane>, until: number): ReadonlyArray<string> =>
  Array.getSomes(
    Array.map(lanes, ({ blocks }) =>
      Option.map(
        Option.filter(Array.last(blocks), ({ to }) => to >= until),
        ({ name }) => name
      )
    )
  )
