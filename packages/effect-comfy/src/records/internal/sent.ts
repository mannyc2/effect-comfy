/**
 * Which run queued a prompt, and what the others of that prompt take from it.
 *
 * A program that lost contact finds its prompt again by the id that it chose, and another only watches it. A prompt
 * can also be sent again under its id, once it was interrupted or ComfyUI was restarted. Of all these runs, only the
 * one that queued a prompt knows what it was for. One that found it may have been told something else: a program that
 * tries again can have drawn another seed by then, or ask for only one of the outputs.
 */
import { Array, DateTime, Function, Option, Order } from "effect"
import { Outcome, type RunId, type RunRecord } from "../RunRecord.ts"
import { textOf } from "./values.ts"

/** A run, with what is known of its prompt. */
export interface Sent {
  /** Its workflow and outputs are those that the prompt was queued with. It has none when no record tells them. */
  readonly run: RunRecord
  /** Whether that is certain. If not, the prompt can also have been for something else that was asked for under its id. */
  readonly isSure: boolean
  /** Whether it may have been sent by a call of which nobody knows what it was for. */
  readonly mayBeAnother: boolean
  /** The run that the prompt goes by: the one that queued it, or the first that found it when that can't be told. */
  readonly sender: RunId
  /** The one that counts of all that followed the prompt: the sender, or else the first that saw the prompt end. */
  readonly counted: RunId
  /** It may have come late, so that its record lacks what ran before. */
  readonly isLate: boolean
  /** The runs that can have queued the prompt. */
  readonly senders: ReadonlySet<RunId>
  /** Whether one without a record can have done so instead, before all of these and for more outputs. */
  readonly mayBeOlder: boolean
  /** The start of ComfyUI that it was in. When its record doesn't tell, the last one known before it at that address. */
  readonly bootId: string | undefined
}

/** Which ComfyUI a run was at, as far as its record tells. */
interface Place {
  /** The address of ComfyUI, or of a host. */
  readonly url: string | undefined
  /** Which of the ComfyUIs behind a host it asked for. None when it left that to the host. */
  readonly backend: string | undefined
  /** The start of ComfyUI. */
  readonly bootId: string | undefined
}

/** That a run saw a prompt end. */
export interface End {
  readonly at: number
  /** Where that was, as `addressOf` tells it, and in which start of ComfyUI. */
  readonly address: string
  readonly bootId: string | undefined
  /** The run that the prompt goes by. */
  readonly sender: RunId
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

/** Whether ComfyUI said that it has the prompt neither in its queue nor among what it finished. */
const isMissing = ({ outcome }: RunRecord): boolean =>
  outcome !== undefined && Outcome.guards.Broken(outcome) && outcome.error === "PromptNotFound"

/** Whether it looked for a prompt that ComfyUI doesn't have. */
export const foundNone = (run: RunRecord): boolean => isMissing(run) && partOf(run) === "none"

const isEnd = Outcome.isAnyOf(["Succeeded", "Failed", "Interrupted"])

// How the prompt ended, if the run saw that. The prompt of one that someone stopped can go on.
const endOf = ({ outcome }: RunRecord): "Succeeded" | "Failed" | "Interrupted" | undefined => {
  if (outcome === undefined || !isEnd(outcome)) {
    return undefined
  }
  const { _tag: end } = outcome
  return end
}

const sawEnd = (run: RunRecord): boolean => endOf(run) !== undefined

const isTold = ({ workflow }: RunRecord): boolean => workflow !== undefined

// One that found its prompt may have come after ComfyUI had started it.
const mayBeLate = (run: RunRecord): boolean => partOf(run) === "found" && run.began === undefined

const timeOf = ({ startedAt }: RunRecord, after = 0): number => DateTime.toEpochMillis(startedAt) + after

// When it queued the prompt or found it. One that got no answer may have sent it from its start on.
const metAt = (run: RunRecord): number => timeOf(run, partOf(run) === "unanswered" ? 0 : (run.queued ?? run.ended))

// Until when a call that got no answer waited for one. It can send the prompt until then.
const waitedUntil = (run: RunRecord): number => timeOf(run, run.ended ?? Infinity)

/** Whether two runs were of one start of ComfyUI, which forgets its prompts when it stops. Only 0.48 and later tell. */
export const isSameStart = (one: string | undefined, other: string | undefined): boolean =>
  one !== undefined && one === other

// What a record doesn't tell can be the same.
const canBeSame = (one: string | undefined, other: string | undefined): boolean =>
  one === undefined || other === undefined || one === other

/** Which ComfyUI a run went to. One that a program doesn't tell counts as the same each time. */
export const addressOf = ({ server: { backend, url } = {} }: RunRecord): string => textOf([url, backend])

const placeOf = ({ server: { backend, bootId, url } = {} }: RunRecord): Place => ({ url, backend, bootId })

// Two addresses can be two ComfyUIs, each with a prompt of the same id, unless both tell the same start.
const canBeSamePlace = (one: Place, other: Place): boolean =>
  isSameStart(one.bootId, other.bootId) ||
  (one.url === other.url && canBeSame(one.backend, other.backend) && canBeSame(one.bootId, other.bootId))

// When only one of two asked for a certain ComfyUI of a host, the other may have been at any of them.
const isSamePlace = (one: Place, other: Place): boolean =>
  canBeSamePlace(one, other) && (one.backend === other.backend || isSameStart(one.bootId, other.bootId))

/** A run that sent a prompt or found it, with what was known then of what it was for. */
interface Seen extends Pick<Sent, "isSure" | "mayBeAnother"> {
  readonly run: RunRecord
}

/** A prompt that ComfyUI had, or may have had. Its place is that of the first of its runs that tells. */
interface Prompt extends Place, Pick<Sent, "senders" | "mayBeOlder"> {
  /** The run that it goes by, with what it was for. */
  readonly sender: RunRecord
  readonly part: Part
  /** Its number in the queue, when any of its runs tells. */
  readonly queueNumber: number | undefined
  /** The sender, and those that found it since. */
  readonly runs: Array.NonEmptyReadonlyArray<Seen>
}

const isKnown = ({ sender }: Prompt): boolean => isTold(sender)

// Of a call that got no answer and wasn't told what it is for, one can't say whether it sent anything. Most only watch.
const isSilent = (prompt: Prompt): boolean => prompt.part === "unanswered" && !isKnown(prompt)

// What the prompt of a run was for, as one text.
const jobOf = Function.memoize(({ outputs, workflow }: RunRecord): string =>
  textOf([outputs === undefined ? "all" : Array.sort(outputs, Order.String), workflow])
)

const isSameJob = (one: Prompt, other: Prompt): boolean => jobOf(one.sender) === jobOf(other.sender)

// Whether two runs were told different things of what a prompt is for.
const isAtOdds = (one: RunRecord, other: RunRecord): boolean =>
  isTold(one) && isTold(other) && jobOf(one) !== jobOf(other)

/** A run as one of the prompt that this one queued. */
const asSentBy = ({ key, leftOut, outputs, workflow }: RunRecord, run: RunRecord): RunRecord => ({
  ...run,
  key,
  workflow,
  outputs,
  leftOut
})

// Whether ComfyUI had it by then, if it ever got it.
const wasThereAt = (prompt: Prompt, at: number): boolean =>
  Array.some(prompt.runs, ({ run }) => at >= (partOf(run) === "unanswered" ? waitedUntil(run) : metAt(run)))

// Whether this one isn't there any more, going by a run that ComfyUI told that. One that followed a prompt knows it of
// that one only. One that looked for any with this id knows it of all that were there when it began.
const isGone = (prompt: Prompt, told: RunRecord): boolean =>
  foundNone(told)
    ? isSamePlace(prompt, placeOf(told)) && wasThereAt(prompt, timeOf(told))
    : Array.some(prompt.runs, ({ run }) => run.id === told.id)

/** The prompts that a run can have found at that time, of those that ComfyUI may have had. */
const foundBy = (there: ReadonlyArray<Prompt>, run: RunRecord, at: number): ReadonlyArray<Prompt> => {
  const { queued, queueNumber, server } = run
  const isInQueue = queued !== undefined
  // What is in the queue has not ended yet. And a prompt that someone saw end in another way was sent again since.
  const possible = Array.filter(
    there,
    (prompt) =>
      canBeSame(prompt.bootId, server?.bootId) &&
      Array.every(
        prompt.runs,
        ({ run: each }) => !sawEnd(each) || (isInQueue ? timeOf(each, each.ended) > at : endOf(each) === endOf(run))
      )
  )
  if (queueNumber === undefined) {
    return possible
  }
  // Its number in the queue tells which one it is. That of a prompt whose answer never came isn't known, until someone
  // finds it there.
  const numbered = Array.filter(possible, (prompt) => (prompt.queueNumber ?? queueNumber) === queueNumber)
  // ComfyUI counts anew once it is started again, so another one can have had the same number.
  const surely = Array.filter(
    numbered,
    (prompt) => prompt.queueNumber !== undefined && isSameStart(prompt.bootId, server?.bootId)
  )
  if (surely.length === 0) {
    return numbered
  }
  // When nobody who found that one was told what it is for, those can say it that asked for it since without an answer.
  const [first, ...others] = Array.filter(
    numbered,
    (each) => each.part === "unanswered" && isKnown(each) && canBeSamePlace(each, placeOf(run))
  )
  if (first === undefined || Array.some(surely, (each) => isKnown(each))) {
    return surely
  }
  return isAtOdds(first.sender, run) || !Array.every(others, (each) => isSameJob(first, each))
    ? [...surely, first, ...others]
    : Array.map(surely, (each) => ({ ...each, sender: asSentBy(first.sender, each.sender) }))
}

/**
 * What a run did with a prompt, when these are the ones that it can have found. None when it can have been one of
 * several, and these may have been for different things.
 */
const promptOf = (run: RunRecord, candidates: ReadonlyArray<Prompt>): Option.Option<Prompt> => {
  const part = partOf(run)
  const isFound = part === "found"
  const { queueNumber } = run
  const here = placeOf(run)
  const { bootId } = here
  const senders = new Set(isFound ? Array.flatMap(candidates, (each) => [...each.senders]) : [run.id])
  // Someone without a record can have sent it, unless one of these surely did. A call without an answer may only have
  // asked for it, and what was sent to another address can be another one.
  const mayBeOlder =
    isFound &&
    (Array.every(candidates, (each) => each.part === "unanswered" || !isSamePlace(each, here)) ||
      Array.some(candidates, (each) => each.mayBeOlder))
  const known = Array.map(candidates, ({ runs }) => Array.lastNonEmpty(runs))
  const mayBeAnother = isFound ? Array.some(known, (each) => each.mayBeAnother) : !isTold(run)
  const own: Prompt = {
    ...here,
    sender: run,
    part,
    queueNumber,
    senders,
    mayBeOlder,
    runs: [{ run, isSure: !isFound && isTold(run), mayBeAnother }]
  }
  const likely = Array.filter(candidates, (each) => !isSilent(each))
  const [first, ...others] = likely
  // A host finds a prompt by its id, so most likely it is the one that another run sent to a certain ComfyUI there. When
  // the two were told different things, though, it can be that of another.
  const isHere = Array.some(
    likely,
    (each) => isSamePlace(each, here) || (canBeSamePlace(each, here) && !isAtOdds(each.sender, run))
  )
  // As long as ComfyUI runs, it still has what was sent before a silent call.
  const isOneOfThem =
    likely.length === candidates.length || Array.some(likely, (each) => isSameStart(each.bootId, bootId))
  if (first !== undefined && isHere && isOneOfThem) {
    const seen: Seen = { run, isSure: Array.every(known, (each) => each.isSure), mayBeAnother }
    if (others.length === 0) {
      return Option.some({
        ...first,
        // When no record says what it was queued for, the first that found it and was told is taken at its word.
        sender: isKnown(first) ? first.sender : asSentBy(run, first.sender),
        backend: first.backend ?? (first.url === here.url ? here.backend : undefined),
        bootId: first.bootId ?? bootId,
        queueNumber: first.queueNumber ?? queueNumber,
        senders,
        mayBeOlder,
        runs: [...first.runs, seen]
      })
    }
    // Any of them can have been the one, so it goes by this run.
    if (Array.every(likely, (each) => isKnown(each) && isSameJob(first, each))) {
      return Option.some({ ...own, sender: asSentBy(first.sender, run), runs: [seen] })
    }
  }
  // Nobody knows which it was. What this run was told counts, unless one of them was told something else.
  if (Array.every(likely, (each) => !isKnown(each) || isSameJob(own, each))) {
    return Option.some(own)
  }
  // Most likely it is another prompt than these, of another ComfyUI.
  return isHere ? Option.none() : Option.some({ ...own, runs: [{ run, isSure: false, mayBeAnother: true }] })
}

/**
 * The prompts that ComfyUI had under one id, with the runs that found each. A run is `unclear` when it can have found
 * one of several, and nobody can say what that was for.
 */
const promptsOf = (oldestFirst: ReadonlyArray<RunRecord>) => {
  const prompts = new Map<RunId, Prompt>()
  const unclear = Array.empty<RunRecord>()
  const ends = Array.empty<End>()
  // What ComfyUI may have under this id by now: the last one queued, and those sent since that got no answer.
  let there: ReadonlyArray<Prompt> = []
  const met = Array.map(
    Array.filter(oldestFirst, (run) => partOf(run) !== "none"),
    (run) => ({ run, at: metAt(run), isOver: false })
  )
  const over = Array.map(
    Array.filter(oldestFirst, (run) => isMissing(run)),
    (run) => ({ run, at: timeOf(run, run.ended), isOver: true })
  )
  for (const { at, isOver, run } of Array.sortWith([...met, ...over], (each) => each.at, Order.Number)) {
    // What was found under the id of a call that still waits need not be what that sends.
    const isWaiting = (each: Prompt) => each.part === "unanswered" && waitedUntil(each.sender) > at
    if (isOver) {
      there = Array.filter(there, (each) => isWaiting(each) || !isGone(each, run))
      continue
    }
    const [here, part] = [placeOf(run), partOf(run)]
    const found = promptOf(run, part === "found" ? foundBy(there, run, at) : [])
    if (Option.isNone(found)) {
      // Its end can be that of either, so it is not among the ends.
      unclear.push(run)
      continue
    }
    const { value: prompt } = found
    prompts.set(prompt.sender.id, prompt)
    if (sawEnd(run)) {
      ends.push({ at: timeOf(run, run.ended), address: addressOf(run), bootId: here.bootId, sender: prompt.sender.id })
    }
    if (part === "unanswered") {
      there = Array.append(there, prompt)
      continue
    }
    // ComfyUI has no more than one with an id. But another ComfyUI can have one too.
    const others = Array.filter(
      there,
      (each) => each.sender.id !== prompt.sender.id && (isWaiting(each) || !isSamePlace(each, here))
    )
    there = [prompt, ...others]
  }
  return { prompts: Array.fromIterable(prompts.values()), unclear, ends }
}

/** What `Sent` has for a run of this prompt. */
type Known = Omit<Sent, "bootId">

const sentOf = ({ mayBeOlder, runs, sender, senders }: Prompt): ReadonlyArray<Known> => {
  const { id: counted } = Option.getOrElse(
    Array.findFirst(
      Array.map(runs, ({ run }) => run),
      (run) => sawEnd(run)
    ),
    () => sender
  )
  return Array.map(runs, ({ isSure, mayBeAnother, run }) => ({
    run: asSentBy(sender, run),
    isSure,
    mayBeAnother,
    sender: sender.id,
    counted,
    isLate: mayBeLate(run),
    senders,
    mayBeOlder
  }))
}

const alone = (run: RunRecord): Known => ({
  run,
  isSure: isTold(run),
  mayBeAnother: false,
  sender: run.id,
  counted: run.id,
  isLate: mayBeLate(run),
  senders: new Set([run.id]),
  mayBeOlder: false
})

// What ends later in the start that was known before a run says that there was no other in between. When the recorder
// wasn't told the address, it can have been another ComfyUI.
const startsOf = (oldestFirst: ReadonlyArray<RunRecord>): ReadonlyMap<RunId, string | undefined> => {
  const last = new Map<string, string | undefined>()
  return new Map(
    Array.map(oldestFirst, (run) => {
      const address = addressOf(run)
      const bootId = run.server?.bootId ?? (run.server?.url === undefined ? undefined : last.get(address))
      last.set(address, bootId)
      return [run.id, bootId]
    })
  )
}

/**
 * What these runs were told that asked for a prompt, each once. A prompt of which nobody knows what it was for can have
 * been for any of that, and for more outputs.
 */
const jobsOf = (runs: ReadonlyArray<RunRecord>): ReadonlyArray<Sent> => {
  const byText = new Map<string, Sent>()
  for (const run of Array.filter(runs, (each) => isTold(each))) {
    const job = { ...run, leftOut: undefined }
    byText.set(textOf([run.workflow]), { ...alone(job), mayBeOlder: true, bootId: undefined })
  }
  return Array.fromIterable(byText.values())
}

/**
 * What is known of the prompt of each run, and by the id of a prompt: when a run saw it end, and what it can have been
 * for, when nobody knows that of one of them.
 */
export const readPrompts = (newestFirst: ReadonlyArray<RunRecord>) => {
  const byPrompt = new Map<string, Array<RunRecord>>()
  for (const run of newestFirst) {
    if (run.promptId !== undefined) {
      const same = byPrompt.get(run.promptId) ?? []
      same.push(run)
      byPrompt.set(run.promptId, same)
    }
  }
  const known = new Map<RunId, Known>()
  const ends = new Map<string, ReadonlyArray<End>>()
  const jobs = new Map<string, ReadonlyArray<Sent>>()
  for (const [promptId, same] of byPrompt) {
    const { ends: seen, prompts, unclear } = promptsOf(Array.reverse(same))
    const clear = Array.flatMap(prompts, (prompt) => sentOf(prompt))
    ends.set(promptId, seen)
    if (unclear.length > 0 || !Array.every(clear, (each) => each.isSure)) {
      jobs.set(promptId, jobsOf(same))
    }
    for (const each of clear) {
      known.set(each.run.id, each)
    }
    for (const run of unclear) {
      known.set(run.id, alone({ ...run, workflow: undefined }))
    }
    // Who looked several times for what isn't there missed one prompt.
    const looks = Array.filter(same, (run) => foundNone(run))
    for (const run of looks) {
      known.set(run.id, { ...alone(run), counted: looks[0]?.id ?? run.id })
    }
  }
  const starts = startsOf(Array.reverse(newestFirst))
  const sent = Array.map(newestFirst, (run): Sent => ({
    ...(known.get(run.id) ?? alone(run)),
    bootId: starts.get(run.id)
  }))
  return { sent, ends, jobs }
}
