/** What a run over several servers came to: who had which prompt when, and what the program has. */
import { Array, Option } from "effect"
import { steps } from "../../../samples/draw.ts"
import { machines, orders, pace } from "./order.ts"
import { Seen } from "./Seen.ts"

type Time = Option.Option<number>

/** A prompt in the time of its server. */
export interface Block {
  readonly prompt: number
  readonly loads: boolean
  readonly took: number
  readonly started: Time
  /** When it had its model, and began with the picture. */
  readonly draws: Time
  readonly step: number
  readonly finished: Time
}
export interface Outage {
  readonly from: number
  readonly to: Time
}
export interface Lane {
  readonly blocks: ReadonlyArray<Block>
  readonly outages: ReadonlyArray<Outage>
  /** Whether the client has a connection to it, and since when that is so. */
  readonly isReached: boolean
  readonly since: number
}
export interface Story {
  readonly lanes: ReadonlyArray<Lane>
  /** When the program asked for each picture, and when it had it. */
  readonly asked: ReadonlyArray<Time>
  readonly got: ReadonlyArray<Time>
}

const none: ReadonlyArray<Time> = Array.map(orders, () => Option.none())
const start: Story = {
  lanes: Array.map(machines, () => ({ blocks: [], outages: [], isReached: true, since: 0 })),
  asked: none,
  got: none
}

const at = <A>(all: ReadonlyArray<A>, index: number, f: (each: A) => A): ReadonlyArray<A> =>
  Array.map(all, (each, position) => (position === index ? f(each) : each))

const onLane = (story: Story, server: number, f: (lane: Lane) => Lane): Story => ({
  ...story,
  lanes: at(story.lanes, server, f)
})
const onBlock = (
  story: Story,
  { prompt, server }: { readonly prompt: number; readonly server: number },
  f: (block: Block) => Block
): Story =>
  onLane(story, server, (lane) => ({
    ...lane,
    blocks: Array.map(lane.blocks, (block) => (block.prompt === prompt ? f(block) : block))
  }))

const stepOf = (server: number): number =>
  pace.step * Option.match(Array.get(machines, server), { onNone: () => 1, onSome: ({ slow }) => slow })

const next = (story: Story, seen: Seen): Story =>
  Seen.match(seen, {
    Asked: ({ at: time, prompt }) => ({ ...story, asked: at(story.asked, prompt, () => Option.some(time)) }),
    Took: ({ at: took, loads, prompt, server }) =>
      onLane(story, server, (lane) => ({
        ...lane,
        blocks: [
          ...lane.blocks,
          { prompt, loads, took, started: Option.none(), draws: Option.none(), step: 0, finished: Option.none() }
        ]
      })),
    Started: (started) => onBlock(story, started, (block) => ({ ...block, started: Option.some(started.at) })),
    Stepped: (stepped) =>
      onBlock(story, stepped, (block) => ({
        ...block,
        step: stepped.step,
        draws: Option.orElseSome(block.draws, () => stepped.at - stepped.step * stepOf(stepped.server))
      })),
    Finished: (finished) =>
      onBlock(story, finished, (block) => ({ ...block, step: steps, finished: Option.some(finished.at) })),
    Got: ({ at: time, prompt }) => ({ ...story, got: at(story.got, prompt, () => Option.some(time)) }),
    Pulled: ({ at: from, server }) =>
      onLane(story, server, (lane) => ({ ...lane, outages: [...lane.outages, { from, to: Option.none() }] })),
    Plugged: ({ at: to, server }) =>
      onLane(story, server, (lane) => ({
        ...lane,
        outages: Array.map(lane.outages, (outage) => ({ ...outage, to: Option.orElseSome(outage.to, () => to) }))
      })),
    Reached: ({ at: since, server }) => onLane(story, server, (lane) => ({ ...lane, isReached: true, since })),
    Missed: ({ at: since, server }) =>
      onLane(story, server, (lane) => (lane.isReached ? { ...lane, isReached: false, since } : lane))
  })

export const storyOf = (seen: ReadonlyArray<Seen>): Story =>
  Array.reduce(seen, start, (state, each) => next(state, each))

/** A block's place in time: as it was, or as it is likely to be. */
export interface Span {
  readonly block: Block
  readonly from: number
  readonly draws: number
  readonly to: number
}
export const spansOf = ({ blocks }: Lane, server: number, now: number): ReadonlyArray<Span> => {
  const slow = Option.match(Array.get(machines, server), { onNone: () => 1, onSome: (machine) => machine.slow })
  const [, spans] = Array.mapAccum(blocks, 0, (free, block): readonly [number, Span] => {
    const isWaiting = Option.isNone(block.started)
    const from = Option.getOrElse(block.started, () => Math.max(free, now))
    const loaded = from + (block.loads ? pace.loads * slow : 0)
    const draws = Option.getOrElse(block.draws, () => (isWaiting ? loaded : Math.max(loaded, now)))
    const to = Option.getOrElse(block.finished, () => Math.max(now, draws + (steps * pace.step + pace.saves) * slow))
    return [to, { block, from, draws, to }]
  })
  return spans
}

export const lastOf = ({ got }: Story): number =>
  Array.reduce(Array.getSomes(got), 0, (last, time) => Math.max(last, time))

export const isDone = ({ got }: Story): boolean => Array.every(got, (time) => Option.isSome(time))

/** How often a server had to load a model. */
export const loadsIn = ({ lanes }: Story): number =>
  Array.length(
    Array.filter(
      Array.flatMap(lanes, ({ blocks }) => blocks),
      ({ loads }) => loads
    )
  )

/** The model a server has in memory by a moment, which is the one of what it began last, or the one it loads. */
export const memoryOf = ({ blocks }: Lane): Option.Option<{ readonly model: string; readonly isLoading: boolean }> =>
  Option.flatMap(
    Array.findLast(blocks, ({ started }) => Option.isSome(started)),
    ({ draws, finished, loads, prompt }) =>
      Option.map(Array.get(orders, prompt), ({ model }) => ({
        model,
        isLoading: loads && Option.isNone(draws) && Option.isNone(finished)
      }))
  )

/** How many cables were out before the program had all it asked for, and for how long in all. */
export const lostIn = (story: Story): { readonly count: number; readonly time: number } => {
  const last = lastOf(story)
  const times = Array.map(story.lanes, ({ outages }) =>
    Array.reduce(
      outages,
      0,
      (sum, { from, to }) =>
        sum +
        Math.max(
          0,
          Math.min(
            last,
            Option.getOrElse(to, () => last)
          ) - from
        )
    )
  )
  return {
    count: Array.countBy(times, (time) => time > 0),
    time: Array.reduce(times, 0, (sum, time) => sum + time)
  }
}

/** The prompts a program has asked for and not seen again, by where they are. */
export const underWay = (story: Story): ReadonlyArray<number> =>
  Array.getSomes(
    Array.map(story.asked, (asked, prompt) =>
      Option.isSome(asked) && Option.isNone(Option.flatten(Array.get(story.got, prompt)))
        ? Option.some(prompt)
        : Option.none()
    )
  )
