/**
 * What the prompt of each run was for, and which runs followed the same one.
 *
 * A program that lost contact finds its prompt again by the id that it chose, and another only watches it. A prompt
 * can also be sent again under its id, once it was interrupted or ComfyUI was started again. Only the run that queued
 * a prompt knows what that was for. One that found it may have been told something else: a program that tries again can
 * have drawn another seed by then, or ask for only one of the outputs.
 *
 * Which prompt a run found is not worked out from when and where it was: an answer can come late, and a host has
 * several ComfyUIs. What it was for only counts as known when all that asked for the id were told the same.
 */
import { Array, DateTime, Option, Order, Predicate, Record } from "effect"
import { Outcome, type RunId, type RunRecord } from "../RunRecord.ts"
import { textOf } from "./values.ts"

/** A run, with what is known of its prompt. */
export interface Sent {
  /** Its workflow and outputs are those that the prompt was queued with. It has none when nobody can say which. */
  readonly run: RunRecord
  /** Whether ComfyUI had the prompt already, or had finished it, when the run asked for it. */
  readonly isFound: boolean
  /** Whether a run tells that also queued it. If none does, it can have been for more outputs, and from before them. */
  readonly isSure: boolean
  /** The same for all runs of one prompt: the one that queued it, or else the first that found it. */
  readonly sender: RunId
  /** The one of those that counts: the first that saw the prompt end, or else the sender. */
  readonly counted: RunId
}

/** That a run saw a prompt end. */
export interface End extends Pick<Sent, "sender"> {
  /** When that run began, and when it heard of the end, which can be late. */
  readonly from: number
  readonly at: number
  /** Where that was, as `addressOf` tells it, and in which start of ComfyUI. */
  readonly address: string
  readonly bootId: string | undefined
}

/**
 * What a run had to do with its prompt.
 *
 * - `sent`: it queued the prompt.
 * - `found`: ComfyUI had the prompt already, or had finished it.
 * - `unanswered`: it may have sent the prompt, but ComfyUI didn't say so.
 * - `none`: ComfyUI didn't take the prompt, or has none with this id.
 */
type Part = "sent" | "found" | "unanswered" | "none"

const partOf = ({ found, outcome, queued }: RunRecord): Part =>
  queued !== undefined
    ? found === true
      ? "found"
      : "sent"
    : outcome === undefined
      ? "unanswered"
      : Outcome.match(outcome, {
          Succeeded: (): Part => "found",
          Failed: (): Part => "found",
          Interrupted: (): Part => "found",
          Stopped: (): Part => "unanswered",
          Refused: (): Part => "none",
          Broken: ({ error }): Part => (error === "PromptNotFound" ? "none" : "unanswered")
        })

/** Whether it looked for a prompt that ComfyUI has neither in its queue nor among what it finished. */
export const foundNone = (run: RunRecord): boolean =>
  partOf(run) === "none" && run.outcome !== undefined && Outcome.guards.Broken(run.outcome)

const endTags = ["Succeeded", "Failed", "Interrupted"] as const
const isEnd = Outcome.isAnyOf(endTags)

/** Whether a run saw its prompt end. That of a run that someone stopped can go on. */
export const sawEnd = ({ outcome }: RunRecord): boolean => outcome !== undefined && isEnd(outcome)

/** Whether two runs saw a prompt end, and in the same way. */
export const isSameEnd = (one: RunRecord, other: RunRecord): boolean =>
  Array.some(endTags, (tag) => Predicate.isTagged(one.outcome, tag) && Predicate.isTagged(other.outcome, tag))

const isTold = ({ workflow }: RunRecord): boolean => workflow !== undefined

/** Whether it may have come after ComfyUI had started the prompt, so that its record lacks what ran before. */
export const isLate = ({ isFound, run }: Sent): boolean => isFound && run.began === undefined

const timeOf = ({ startedAt }: RunRecord, after = 0): number => DateTime.toEpochMillis(startedAt) + after

/** Whether two runs were of one start of ComfyUI, which forgets its prompts when it stops. Only 0.48 and later tell. */
export const isSameStart = (one: string | undefined, other: string | undefined): boolean =>
  one !== undefined && one === other

/** Which ComfyUI a run went to. One that a program doesn't tell counts as the same each time. */
export const addressOf = ({ server: { backend, url } = {} }: RunRecord): string => textOf([url, backend])

// What the prompt of a run was for, as one text.
const jobOf = ({ outputs, workflow }: RunRecord): string =>
  textOf([outputs === undefined ? "all" : Array.sort(outputs, Order.String), workflow])

const isFinder = (run: RunRecord): boolean => partOf(run) === "found"

// Two addresses can be two ComfyUIs, each with a prompt of the same id. One that was started again has forgotten its own.
const isSamePlace = (one: RunRecord, other: RunRecord): boolean => {
  const [its, others] = [one.server?.bootId, other.server?.bootId]
  return its === undefined || others === undefined ? addressOf(one) === addressOf(other) : its === others
}

/** What is known of the runs that asked for one id, the oldest first. */
const readSame = (runs: ReadonlyArray<RunRecord>): ReadonlyArray<Sent> => {
  const asked = Array.filter(runs, (run) => partOf(run) !== "none")
  const finders = Array.filter(asked, (run) => isFinder(run))
  // A call that got no answer may have sent it as well.
  const senders = Array.filter(asked, (run) => !isFinder(run))
  const told = Array.filter(asked, (run) => isTold(run))
  const [teller, ...others] = told
  const isAgreed =
    teller !== undefined &&
    Array.every(others, (run) => jobOf(run) === jobOf(teller)) &&
    Array.every(senders, (run) => isTold(run))
  // Who looked several times for what isn't there missed one prompt.
  const look = Option.getOrUndefined(Array.findLast(runs, (run) => foundNone(run)))

  // Those that can have sent what a run found. What ended before, or in another way, was sent again since.
  const sendersOf = (run: RunRecord): ReadonlyArray<RunRecord> => {
    const at = timeOf(run, run.queued ?? run.ended)
    const isOver = (each: RunRecord): boolean =>
      sawEnd(each) && (run.queued === undefined ? !isSameEnd(each, run) : timeOf(each, each.ended) < at)
    return Array.filter(senders, (each) => isSamePlace(each, run) && timeOf(each) <= at && !isOver(each))
  }

  const read = (run: RunRecord): Omit<Sent, "counted"> => {
    if (!isFinder(run)) {
      const { id: sender } = foundNone(run) && look !== undefined ? look : run
      return { run, isFound: false, isSure: isTold(run), sender }
    }
    const possible = sendersOf(run)
    const [first, ...more] = possible
    const { key, leftOut, outputs, workflow } = first ?? teller ?? run
    const alike = Array.findFirst(finders, (each) => isSamePlace(each, run) && sendersOf(each).length === 0)
    return {
      run: isAgreed ? { ...run, key, leftOut, outputs, workflow } : { ...run, workflow: undefined },
      isFound: true,
      isSure: isAgreed && Array.some(possible, (each) => partOf(each) === "sent"),
      sender: (more.length > 0 ? run : (first ?? Option.getOrElse(alike, () => run))).id
    }
  }

  const known = Array.map(runs, (run) => read(run))
  const bySender = Array.groupBy(known, ({ sender }) => sender)
  return Array.map(known, (each) => {
    const ended = Array.findFirst(
      Option.getOrElse(Record.get(bySender, each.sender), () => [each]),
      ({ run }) => sawEnd(run)
    )
    return { ...each, counted: Option.match(ended, { onNone: () => each.sender, onSome: ({ run }) => run.id }) }
  })
}

/**
 * What these runs were told that asked for a prompt, each once. One of which nobody knows what it was for can have been
 * for any of that, and for more outputs.
 */
const jobsOf = (runs: ReadonlyArray<RunRecord>): ReadonlyArray<Sent> => {
  const byText = new Map(Array.map(runs, (run) => [textOf([run.workflow]), run]))
  return Array.map(
    Array.filter(Array.fromIterable(byText.values()), (run) => isTold(run)),
    (run) => ({ run: { ...run, leftOut: undefined }, isFound: true, isSure: false, sender: run.id, counted: run.id })
  )
}

/**
 * What is known of the prompt of each run, and by the id of a prompt: when a run saw it end, and what it can have been
 * for, when nobody knows that of one of them.
 */
export const readPrompts = (newestFirst: ReadonlyArray<RunRecord>) => {
  const byPrompt = Array.groupBy(Array.reverse(newestFirst), ({ id, promptId }) => promptId ?? id)
  const known = new Map<RunId, Sent>()
  const ends = new Map<string, ReadonlyArray<End>>()
  const jobs = new Map<string, ReadonlyArray<Sent>>()
  for (const [promptId, same] of Record.toEntries(byPrompt)) {
    const read = readSame(same)
    for (const each of read) {
      known.set(each.run.id, each)
    }
    ends.set(
      promptId,
      Array.map(
        Array.filter(read, ({ run }) => sawEnd(run)),
        ({ run, sender }) => ({
          from: timeOf(run),
          at: timeOf(run, run.ended),
          address: addressOf(run),
          bootId: run.server?.bootId,
          sender
        })
      )
    )
    if (!Array.every(read, ({ isSure }) => isSure)) {
      jobs.set(promptId, jobsOf(same))
    }
  }
  return { sent: Array.getSomes(Array.map(newestFirst, ({ id }) => Option.fromUndefinedOr(known.get(id)))), ends, jobs }
}
