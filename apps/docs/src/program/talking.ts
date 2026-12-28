/** What a program and ComfyUI say to each other, line by line, and how long each prompt is there. */
import { Array, Option, Schema, Predicate, String } from "effect"
import { Ask, Output, Reply } from "./Output.ts"

/** One asks and gets an answer, or ComfyUI tells something by itself. */
export const Line = Schema.Struct({
  /** When it began, in milliseconds since the program started. */
  at: Schema.Finite,
  /** What the program says. */
  asks: Schema.NullOr(Schema.String),
  /** What ComfyUI says, and when it did. */
  tells: Schema.NullOr(Schema.String),
  toldAt: Schema.Finite,
  /** It didn't get to the other side. */
  isLost: Schema.Boolean,
  /** The way between them is cut, or the program is gone. */
  isOut: Schema.Boolean,
  /** Nobody says it: it is what happens to the program. */
  isAside: Schema.Boolean
})
export type Line = typeof Line.Type

/** How long a prompt is with ComfyUI, each time by the line where that is. */
export const Stay = Schema.Struct({
  prompt: Schema.String,
  picture: Schema.String,
  from: Schema.Int,
  /** Where it starts, unless it waits for others. */
  runs: Schema.NullOr(Schema.Int),
  /** Where it ends, unless it is still there. */
  to: Schema.NullOr(Schema.Int),
  isDone: Schema.Boolean
})
export type Stay = typeof Stay.Type

export const Talk = Schema.Struct({ lines: Schema.Array(Line), stays: Schema.Array(Stay) })
export type Talk = typeof Talk.Type

/** The calls of one question: `Run` looks for a prompt in the queue, and then in the history. */
interface Asking extends Line {
  readonly _tag: "Asking"
  readonly ask: Ask
  readonly calls: ReadonlyArray<number>
}
interface Steps extends Line {
  readonly _tag: "Steps"
  readonly prompt: string
  readonly from: number
  readonly to: number
}
interface Knocks extends Line {
  readonly _tag: "Knocks"
  readonly times: number
}
/** What happens to the program itself. */
interface Aside extends Line {
  readonly _tag: "Aside"
}
type Entry = Asking | Steps | Knocks | Aside

interface So {
  readonly lines: ReadonlyArray<Entry>
  readonly stays: ReadonlyArray<Stay>
  readonly isOut: boolean
  /** The prompts that the program knows to be done. What it still asks is where the picture is. */
  readonly known: ReadonlyArray<string>
}

/** A prompt's id, as short as people write one. */
const shortId = (prompt: string): string => String.slice(prompt, 0, 4)
const listOf = (prompts: ReadonlyArray<string>): string =>
  Array.join(
    Array.map(prompts, (each) => shortId(each)),
    ", "
  )

const wordsOf = (ask: Ask): string =>
  Ask.match(ask, {
    Look: () => "What is in the queue?",
    // It can be that it hasn't said yet which.
    Find: ({ prompt }) => (prompt === "" ? "Do you have this prompt?" : `Do you have prompt ${shortId(prompt)}?`),
    Run: ({ prompt }) => `Run this as prompt ${shortId(prompt)}`,
    Cancel: ({ prompts }) => `Take ${listOf(prompts)} out of the queue`,
    Stop: ({ prompt }) => `Stop prompt ${shortId(prompt)}`,
    Keep: () => "Here is a picture"
  })

/** What an answer says, unless it leaves that to the next one. */
const answerOf = (ask: Ask, reply: Reply): string | null =>
  Reply.match(reply, {
    Refused: () => "It refuses",
    Found: ({ isThere }) => (isThere ? "It’s done" : "No"),
    Queue: ({ running, waiting }) => {
      if (Ask.guards.Find(ask)) {
        const isIn = (prompts: ReadonlyArray<string>) =>
          ask.prompt === "" ? prompts.length > 0 : Array.contains(prompts, ask.prompt)
        return isIn(running) ? "It runs" : isIn(waiting) ? "It waits" : null
      }
      const parts = [
        ...(running.length === 0 ? [] : [`${listOf(running)} runs`]),
        ...(waiting.length === 0 ? [] : [`${listOf(waiting)} ${waiting.length === 1 ? "waits" : "wait"}`])
      ]
      return parts.length === 0 ? "Nothing" : Array.join(parts, ", ")
    },
    Done: () =>
      Ask.matchOrElse(ask, { Run: () => "Queued", Cancel: () => "It’s out", Stop: () => "It stops" }, () => "Got it")
  })

const stepsOf = (from: number, to: number, isDone: boolean): string => {
  const which = from === to ? `Step ${to}` : `Steps ${from} to ${to}`
  return to === 0 ? "Done" : isDone ? `${which}, done` : which
}

const isAsking = (entry: Entry): entry is Asking => Predicate.isTagged(entry, "Asking")
const isKnocks = (entry: Entry): entry is Knocks => Predicate.isTagged(entry, "Knocks")
const isWhere = Ask.isAnyOf(["Look", "Find"])

const added = (so: So, entry: Entry): So => ({ ...so, lines: Array.append(so.lines, entry) })
const changed = <E extends Entry>(so: So, entry: E, change: Partial<E>): So => ({
  ...so,
  lines: Array.map(so.lines, (each) => (each === entry ? { ...entry, ...change } : each))
})

const asking = (ask: Ask, at: number, calls: ReadonlyArray<number>, isOut: boolean): Asking => ({
  _tag: "Asking",
  ask,
  calls,
  at,
  asks: wordsOf(ask),
  tells: null,
  toldAt: at,
  isLost: false,
  isOut,
  isAside: false
})

/** Nobody is there, and it tries again and again. */
const knocks = (so: So, at: number): So =>
  Option.match(
    Option.filter(
      Array.findLast(so.lines, (each) => isKnocks(each) || !each.isOut),
      (each) => isKnocks(each)
    ),
    {
      onNone: () =>
        added(so, {
          _tag: "Knocks",
          times: 1,
          at,
          asks: "Are you there?",
          tells: null,
          toldAt: at,
          isLost: true,
          isOut: so.isOut,
          isAside: false
        }),
      onSome: (known) => changed(so, known, { times: known.times + 1, asks: `Are you there? ${known.times + 1} times` })
    }
  )

const asks = (so: So, { ask, at, call }: { readonly ask: Ask; readonly at: number; readonly call: number }): So => {
  if (!isWhere(ask)) {
    return added(so, asking(ask, at, [call], so.isOut))
  }
  if (so.isOut) {
    return knocks(so, at)
  }
  const before = Array.last(so.lines).pipe(
    Option.filter((last) => isAsking(last)),
    Option.filter((last) => isWhere(last.ask)),
    Option.getOrUndefined
  )
  if (before === undefined) {
    return Ask.guards.Find(ask) && Array.contains(so.known, ask.prompt) ? so : added(so, asking(ask, at, [call], false))
  }
  const calls = Array.append(before.calls, call)
  if (Ask.guards.Look(ask)) {
    return changed(so, before, { calls })
  }
  // Of several looks into the queue, only the last was for this prompt.
  return Ask.guards.Look(before.ask) && before.calls.length > 1
    ? added(
        changed(so, before, { calls: Array.dropRight(before.calls, 1) }),
        asking(ask, at, Array.takeRight(calls, 2), false)
      )
    : changed(so, before, { calls, ask, asks: wordsOf(ask) })
}

/** One more step of a prompt, or that it is done. */
const tells = (
  so: So,
  {
    at,
    isLost = false,
    prompt
  }: { readonly at: number; readonly prompt: string; readonly isLost?: boolean | undefined },
  step: Option.Option<number>
): So => {
  // What gets through is one line up to an outage or an aside, and another after it.
  const after = Option.match(
    Array.findLastIndex(so.lines, (each) => each.isOut || each.isAside),
    { onNone: () => so.lines, onSome: (index) => Array.drop(so.lines, index + 1) }
  )
  const same = Array.findLast(
    isLost ? so.lines : after,
    (each): each is Steps => Predicate.isTagged(each, "Steps") && each.prompt === prompt && each.isLost === isLost
  )
  const isDone = Option.isNone(step)
  return Option.match(same, {
    onNone: () => {
      const first = Option.getOrElse(step, () => 0)
      return added(so, {
        _tag: "Steps",
        prompt,
        from: first,
        to: first,
        at,
        asks: null,
        tells: stepsOf(first, first, isDone),
        toldAt: at,
        isLost,
        isOut: isLost,
        isAside: false
      })
    },
    onSome: (known) => {
      const to = Option.getOrElse(step, () => known.to)
      return changed(so, known, { to, tells: stepsOf(known.from, to, isDone) })
    }
  })
}

const isOpen = ({ to }: Stay): boolean => to === null
/** Changes the stay that a prompt is in. One that ComfyUI has forgotten can come back, for another. */
const stays = (so: So, prompt: string, change: (stay: Stay) => Stay): So => ({
  ...so,
  stays: Array.map(so.stays, (stay) => (stay.prompt === prompt && isOpen(stay) ? change(stay) : stay))
})
/** The last line that is what `is` says, or else the last one. */
const lineWhere = ({ lines }: So, is: (line: Entry) => boolean): number =>
  Option.getOrElse(
    Array.findLastIndex(lines, (line) => is(line)),
    () => Math.max(0, lines.length - 1)
  )
const leaves = (so: So, prompt: string, to: number, isDone: boolean): So =>
  stays(so, prompt, (stay) => ({ ...stay, to: Math.max(stay.from, to), isDone }))

const aside = (so: So, at: number, words: string): So =>
  added(so, {
    _tag: "Aside",
    at,
    asks: words,
    tells: null,
    toldAt: at,
    isLost: false,
    isOut: so.isOut,
    isAside: true
  })

const callOf = (so: So, call: number): Option.Option<Asking> =>
  Array.findFirst(so.lines, (each): each is Asking => isAsking(each) && Array.contains(each.calls, call))

const next = (so: So, output: Output, looks: boolean): So =>
  Output.matchOrElse(
    output,
    {
      Cut: ({ restarts }) => {
        const last = Math.max(0, so.lines.length - 1)
        const lost = restarts === true ? Array.filter(so.stays, (stay) => isOpen(stay)) : []
        return Array.reduce(lost, { ...so, isOut: true }, (each: So, { prompt }) => leaves(each, prompt, last, false))
      },
      Joined: () => ({ ...so, isOut: false }),
      Stopped: ({ at, by }) =>
        by === "kill" ? aside({ ...so, isOut: true }, at, "It is killed") : aside(so, at, "You press Ctrl+C"),
      // What the first one knew, the next one has to ask.
      Started: ({ at }) => aside({ ...so, isOut: false, known: [] }, at, "You start it again"),
      Knocked: ({ at }) => knocks(so, at),
      Asked: (each) => {
        const own = Option.match(Array.last(so.stays), { onNone: () => "", onSome: ({ prompt }) => prompt })
        return asks(
          so,
          Ask.guards.Look(each.ask) && !looks ? { ...each, ask: Ask.cases.Find.make({ prompt: own }) } : each
        )
      },
      Answered: ({ at, call, reply }) =>
        Option.match(callOf(so, call), {
          onNone: () => so,
          onSome: (line) => {
            const after = changed(so, line, { tells: answerOf(line.ask, reply) ?? line.tells, toldAt: at })
            const to = so.lines.indexOf(line)
            return Ask.matchOrElse(
              line.ask,
              {
                Cancel: ({ prompts }) =>
                  Array.reduce(prompts, after, (each, prompt) => leaves(each, prompt, to, false)),
                Stop: ({ prompt }) => leaves(after, prompt, to, false)
              },
              () => after
            )
          }
        }),
      Unanswered: ({ at, call }) =>
        Option.match(callOf(so, call), {
          onNone: () => so,
          onSome: (line) =>
            // It was on its way when the way was cut.
            isWhere(line.ask)
              ? knocks({ ...so, lines: Array.filter(so.lines, (each) => each !== line) }, at)
              : changed(so, line, { isLost: true })
        }),
      Queued: ({ picture, prompt }) => {
        const from = lineWhere(so, (line) => isAsking(line) && Ask.guards.Run(line.ask) && line.ask.prompt === prompt)
        const waits = Array.some(so.stays, (stay) => isOpen(stay))
        const stay: Stay = { prompt, picture, from, runs: waits ? null : from, to: null, isDone: false }
        return { ...so, stays: Array.append(so.stays, stay) }
      },
      Worked: ({ at, isLost, node, prompt }) => {
        const last = so.lines.length - 1
        if (node !== undefined) {
          return stays(so, prompt, (stay) => ({ ...stay, runs: stay.runs ?? Math.max(stay.from, last) }))
        }
        const own = Array.filter(so.stays, (stay) => stay.prompt === prompt)
        if (own.length > 0 && !Array.some(own, (stay) => isOpen(stay))) {
          return so
        }
        const after = tells(so, { at, prompt, isLost }, Option.none())
        const to = lineWhere(after, (line) => Predicate.isTagged(line, "Steps") && line.prompt === prompt)
        return leaves(
          { ...after, known: isLost === true ? after.known : Array.append(after.known, prompt) },
          prompt,
          to,
          true
        )
      },
      Stepped: ({ step, ...each }) => tells(so, each, Option.some(step))
    },
    () => so
  )

/**
 * What they said by the end of these outputs. `looks` is for a program that
 * looks into the queue itself. In others that is the library, which looks for
 * a prompt there.
 */
export const talkOf = (outputs: ReadonlyArray<Output>, looks = false): Talk => {
  const start: So = { lines: [], stays: [], isOut: false, known: [] }
  const { lines, stays: all } = Array.reduce(outputs, start, (so, output) => next(so, output, looks))
  return {
    lines: Array.map(lines, (each) => ({
      at: each.at,
      asks: each.asks,
      tells: each.tells,
      toldAt: each.toldAt,
      isLost: each.isLost,
      isOut: each.isOut,
      isAside: each.isAside
    })),
    stays: all
  }
}
