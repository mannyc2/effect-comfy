/** What the page says of a run on several servers. */
import { Array, Option } from "effect"
import { machines } from "./order.ts"
import { isDone, type Lane, lastOf, loadsIn, lostIn, type Story, underWay } from "./story.ts"

const seconds = (milliseconds: number): string => `${(milliseconds / 1000).toFixed(1)} s`

/** What a run that is over came to. */
export const resultOf = (story: Story): string => {
  const { count, time } = lostIn(story)
  const lost = [
    "",
    ` and a cable out for ${seconds(time)}`,
    ` and ${count} cables out for ${seconds(time)} in all`
  ][Math.min(count, 2)]
  return `${seconds(lastOf(story))}, with ${loadsIn(story)} model loads${lost}`
}

interface Out {
  readonly name: string
  readonly lane: Lane
}
const all = new Intl.ListFormat("en-GB", { type: "conjunction" })
const oneOf = new Intl.ListFormat("en-GB", { type: "disjunction" })
const namesOf = (servers: ReadonlyArray<Out>, list = all): string => list.format(Array.map(servers, ({ name }) => name))
const picturesAre = (count: number): string =>
  Option.getOrElse(Array.get(["One picture is", "Two pictures are"], count - 1), () => `${count} pictures are`)

/** A server that can be reached has a prompt well within this time, in milliseconds. */
const arrives = 1000

/** What becomes of the prompts, `now` milliseconds into a run. */
export const statusOf = (story: Story, cables: ReadonlyArray<boolean>, now: number): string => {
  const out = Array.getSomes(
    Array.map(machines, ({ name }, server): Option.Option<Out> =>
      Option.contains(Array.get(cables, server), false)
        ? Option.map(Array.get(story.lanes, server), (lane) => ({ name, lane }))
        : Option.none()
    )
  )
  if (out.length === 0) {
    return "Pull a cable while it runs."
  }
  if (isDone(story)) {
    return ""
  }
  const open = underWay(story)
  const isIn = ({ blocks }: Lane, prompt: number): boolean => Array.some(blocks, (block) => block.prompt === prompt)
  // A prompt that was sent to a server just before the program could reach it is on its way there.
  const areReached = Array.every(
    story.lanes,
    (lane, server) =>
      Option.contains(Array.get(cables, server), false) || (lane.isReached && now - lane.since > arrives)
  )
  // The program sent these to a server that it couldn't reach. Which one, nobody saw.
  const adrift = Array.filter(
    open,
    (prompt) =>
      areReached &&
      !Array.some(story.lanes, (lane) => isIn(lane, prompt)) &&
      Option.exists(Option.flatten(Array.get(story.asked, prompt)), (asked) => now - asked > arrives)
  )
  const held = Array.filter(open, (prompt) => Array.some(out, ({ lane }) => isIn(lane, prompt)))
  // The program asks for no more pictures at once than this, so when it waits for all of them, it asks for none.
  if (open.length > 0 && adrift.length + held.length === open.length) {
    const holders = Array.filter(out, ({ lane }) => Array.some(held, (prompt) => isIn(lane, prompt)))
    const where = adrift.length > 0 ? namesOf(out, oneOf) : namesOf(holders)
    const servers = adrift.length > 0 ? out.length : holders.length
    return `${picturesAre(open.length)} left with ${where}. Plug ${servers === 1 ? "it" : "them"} back in to get ${open.length === 1 ? "it" : "them"}.`
  }
  const isAsked = Array.every(story.asked, (asked) => Option.isSome(asked))
  const isElsewhere = out.length < machines.length && Array.every(out, ({ lane }) => !lane.isReached)
  const atWork = Array.filter(out, ({ lane }) => Array.some(lane.blocks, ({ finished }) => Option.isNone(finished)))
  return Array.join(
    [
      ...(!isAsked && isElsewhere ? [`New prompts keep away from ${namesOf(out)}.`] : []),
      ...(atWork.length > 0
        ? [`${namesOf(atWork)} ${atWork.length === 1 ? "goes on with what it has" : "go on with what they have"}.`]
        : [])
    ],
    " "
  )
}
