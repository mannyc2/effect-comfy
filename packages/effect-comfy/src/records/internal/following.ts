/**
 * What is known of a run while it is followed, folded from its events. It
 * still holds the texts, and only in memory: `written` gives the record,
 * which hides them.
 *
 * Every time is in milliseconds since the run started.
 */
import { Array, Cause, Data, Effect, Match, Number, Option, Record, Schema } from "effect"
import {
  ComfyRequestError,
  isOutOfMemory,
  PromptNotFound,
  PromptValidationError,
  RunFailed,
  RunInterrupted,
  WorkflowNotFound
} from "../../ComfyError.ts"
import { filesOf, type NodeErrors, RunEvent } from "../../ComfySchema.ts"
import * as RunTracker from "../../internal/runTracker.ts"
import type { ApiWorkflow } from "../../workflow/ApiWorkflow.ts"
import { ConversionFailed } from "../../workflow/EditorWorkflow.ts"
import { TemplateInvalid } from "../../workflow/Template.ts"
import { type NodeRun, Outcome, type Problem, type Turn } from "../RunRecord.ts"
import * as Hiding from "./hiding.ts"
import type { Mark } from "./hiding.ts"

type ById<A> = Record.ReadonlyRecord<string, A>

/**
 * How a run ended: with how many files it saved, with the error of its events,
 * or because whoever followed it stopped.
 */
export type End = Data.TaggedEnum<{
  Succeeded: { readonly files: number }
  Error: { readonly cause: Cause.Cause<unknown> }
  Stopped: {}
}>
export const End = Data.taggedEnum<End>()

export interface Following {
  readonly tracker: RunTracker.Tracker
  readonly promptId: string | undefined
  readonly outputs: ReadonlyArray<string> | undefined
  /** ComfyUI had the prompt already each time that the run asked for it. */
  readonly found: true | undefined
  readonly nodeErrors: NodeErrors | undefined
  readonly queued: number | undefined
  /** When ComfyUI said that it starts the prompt. */
  readonly began: number | undefined
  readonly lastEvent: number | undefined
  readonly ended: { readonly at: number; readonly how: End } | undefined
  /** What each node did in the turns that ended. */
  readonly done: ById<NodeRun>
  readonly turns: ReadonlyArray<Turn>
  readonly turnsLeftOut: number
}

/** Nothing has happened yet. What it is told beforehand counts until ComfyUI says otherwise. */
export const start = ({
  outputs,
  promptId,
  workflow
}: {
  readonly promptId?: string | undefined
  readonly workflow?: ApiWorkflow | undefined
  readonly outputs?: ReadonlyArray<string> | undefined
}): Following => ({
  tracker: RunTracker.make(workflow),
  promptId,
  outputs,
  found: undefined,
  nodeErrors: undefined,
  queued: undefined,
  began: undefined,
  lastEvent: undefined,
  ended: undefined,
  done: {},
  turns: [],
  turnsLeftOut: 0
})

// Enough for any workflow without a loop. A longer list would make every
// write of the record slower.
const maxTurns = 2_000

const noTurn: NodeRun = { ms: 0, turns: 0 }

// What a node did with one more turn, which ended at `at`.
const withTurn = (before: NodeRun, { since, steps }: RunTracker.Turn, at: number): NodeRun => {
  const after = { ...before, ms: before.ms + at - since, turns: before.turns + 1 }
  return steps === undefined
    ? after
    : {
        ...after,
        steps: (before.steps ?? 0) + steps.value,
        firstStepMs: before.firstStepMs ?? steps.firstAt - since,
        timedSteps: (before.timedSteps ?? 0) + steps.value - steps.from.value,
        timedMs: (before.timedMs ?? 0) + steps.lastAt - steps.from.at
      }
}

// With the turns that ended at `at`.
const moved = (state: Following, { ended, tracker }: RunTracker.Step, at: number): Following =>
  Array.reduce(Record.toEntries(ended), { ...state, tracker }, (before, [id, turn]) => {
    const run = Option.getOrElse(Record.get(before.done, id), () => noTurn)
    const isKept = before.turns.length < maxTurns
    return {
      ...before,
      done: Record.set(before.done, id, withTurn(run, turn, at)),
      turns: isKept ? Array.append(before.turns, { node: id, start: turn.since, end: at }) : before.turns,
      turnsLeftOut: before.turnsLeftOut + (isKept ? 0 : 1)
    }
  })

// How the run came to its prompt. A stream that is retried finds the prompt that it
// queued before. Only the first time tells what ComfyUI left out.
const asked = (before: Following, { found, nodeErrors, outputs }: typeof RunEvent.cases.Queued.Type) => {
  const isFound = found === true
  return {
    outputs: outputs ?? before.outputs,
    found: isFound && (before.queued === undefined || before.found === true) ? (true as const) : undefined,
    nodeErrors: isFound ? before.nodeErrors : nodeErrors
  }
}

/** What is known after an event that arrived at `at`. */
export const observe = (before: Following, event: RunEvent, at: number): Following => {
  // Found running, it began at a time that nobody told.
  if (RunEvent.guards.Started(event) && event.found === true) {
    return { ...before, promptId: event.promptId, lastEvent: at }
  }
  const after = {
    ...moved(before, RunTracker.track(before.tracker, event, at), at),
    ...(RunEvent.guards.Queued(event) ? asked(before, event) : {}),
    promptId: event.promptId,
    queued: before.queued ?? (RunEvent.guards.Queued(event) ? at : undefined),
    began: before.began ?? (RunEvent.guards.Started(event) ? at : undefined),
    lastEvent: at
  }
  return RunEvent.guards.Succeeded(event) ? end(after, End.Succeeded({ files: saved(event.outputs) }), at) : after
}

const saved = (outputs: typeof RunEvent.cases.Succeeded.Type.outputs): number =>
  Array.countBy(filesOf(outputs), (file) => file.type === "output")

const isRefusal = Schema.is(Schema.Union([PromptValidationError, TemplateInvalid, ConversionFailed, WorkflowNotFound]))
const isRunFailed = Schema.is(RunFailed)
const isRunInterrupted = Schema.is(RunInterrupted)
const isAboutPrompt = Schema.is(Schema.Union([RunFailed, RunInterrupted, PromptNotFound]))

// The prompt that an error is about. A run that finds its prompt finished has no event to tell it.
const promptIdOf = (how: End): string | undefined =>
  End.$is("Error")(how)
    ? Option.getOrUndefined(
        Option.map(
          Option.filter(Cause.findErrorOption(how.cause), (error) => isAboutPrompt(error)),
          ({ promptId }) => promptId
        )
      )
    : undefined

/** The run ended at `at`. The first end counts: what follows it is not the run's. */
export const end = (before: Following, how: End, at: number): Following =>
  before.ended === undefined
    ? {
        ...moved(before, RunTracker.stop(before.tracker, at), at),
        promptId: before.promptId ?? promptIdOf(how),
        ended: { at, how }
      }
    : before

const isRequestError = Schema.is(ComfyRequestError)
const decodeTagged = Schema.decodeUnknownOption(Schema.Struct({ _tag: Schema.String }))

const fromError = Effect.fnUntraced(function* (mark: Mark, error: unknown): Effect.fn.Return<Outcome> {
  if (isRunFailed(error)) {
    return Outcome.cases.Failed.make({
      node: yield* Hiding.maybe(Hiding.nodeId, mark, error.nodeId),
      classType: yield* Hiding.maybe(Hiding.classType, mark, error.classType),
      exceptionType: yield* Hiding.maybe(Hiding.exceptionType, mark, error.exceptionType),
      outOfMemory: isOutOfMemory(error),
      message: yield* Hiding.errorMessage(mark, error.message)
    })
  }
  if (isRunInterrupted(error)) {
    return Outcome.cases.Interrupted.make({ node: yield* Hiding.maybe(Hiding.nodeId, mark, error.nodeId) })
  }
  if (isRefusal(error)) {
    const { _tag: tag } = error
    return Outcome.cases.Refused.make({
      error: tag,
      problems: yield* Match.valueTags(error, {
        PromptValidationError: (refusal) =>
          Record.isEmptyReadonlyRecord(refusal.nodeErrors)
            ? Effect.map(Hiding.refused(mark, refusal), (problem): ReadonlyArray<Problem> => [problem])
            : Hiding.reported(mark, refusal.nodeErrors),
        TemplateInvalid: ({ problems }) => Hiding.checked(mark, problems),
        ConversionFailed: ({ problems }) => Hiding.checked(mark, problems),
        WorkflowNotFound: () => Effect.succeed([])
      })
    })
  }
  if (isRequestError(error)) {
    const { _tag: reason } = error.reason
    return Outcome.cases.Broken.make({ error: reason, status: error.status })
  }
  const tag = Option.getOrElse(
    Option.map(decodeTagged(error), ({ _tag: found }) => found),
    () => "UnknownError"
  )
  return Outcome.cases.Broken.make({ error: yield* Hiding.errorCode(mark, tag) })
})

const outcomeOf = (mark: Mark, how: End): Effect.Effect<Outcome> =>
  End.$match(how, {
    Succeeded: ({ files }) => Effect.succeed(Outcome.cases.Succeeded.make({ files })),
    Stopped: () => Effect.succeed(Outcome.cases.Stopped.make({})),
    Error: ({ cause }) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.succeed(Outcome.cases.Stopped.make({}))
        : Option.match(Cause.findErrorOption(cause), {
            onNone: () => Effect.succeed(Outcome.cases.Broken.make({ error: "Defect" })),
            onSome: (error) => fromError(mark, error)
          })
  })

// To a tenth of a millisecond.
const rounded = (ms: number): number => Number.round(ms, 1)
const maybeRounded = (ms: number | undefined): number | undefined => (ms === undefined ? undefined : rounded(ms))

const roundedRun = (run: NodeRun): NodeRun => ({
  ...run,
  ms: rounded(run.ms),
  firstStepMs: maybeRounded(run.firstStepMs),
  timedMs: maybeRounded(run.timedMs),
  since: maybeRounded(run.since)
})

// What each node did so far. How long the turn it is in lasts is told by
// `since` alone.
const nodesSoFar = ({ done, tracker }: Following): ById<NodeRun> => ({
  ...done,
  ...Record.map(tracker.running, (turn, id) => ({
    ...withTurn(
      Option.getOrElse(Record.get(done, id), () => noTurn),
      turn,
      turn.since
    ),
    since: turn.since,
    bar: turn.bar
  }))
})

/** The parts of the record that the events tell, with the texts hidden. */
export const written = Effect.fnUntraced(function* (mark: Mark, state: Following) {
  const nodes = yield* Effect.forEach(Record.toEntries(nodesSoFar(state)), ([id, run]) =>
    Effect.map(Hiding.nodeId(mark, id), (shown) => [shown, roundedRun(run)] as const)
  )
  const { outputs, tracker } = state
  const leftOut = yield* Hiding.reported(mark, state.nodeErrors)
  return {
    promptId: yield* Hiding.maybe(Hiding.promptId, mark, state.promptId),
    queueNumber: tracker.queued?.queueNumber,
    queued: maybeRounded(state.queued),
    running: maybeRounded(tracker.startedAt),
    // One that queued its prompt was there from the beginning.
    began: state.found === true ? maybeRounded(state.began) : undefined,
    lastEvent: maybeRounded(state.lastEvent),
    ended: maybeRounded(state.ended?.at),
    outcome: state.ended === undefined ? undefined : yield* outcomeOf(mark, state.ended.how),
    cached: yield* Effect.forEach(tracker.cached, (id) => Hiding.nodeId(mark, id)),
    nodes: Record.fromEntries(nodes),
    turns: yield* Effect.forEach(state.turns, ({ end: ended, node, start: began }) =>
      Effect.map(Hiding.nodeId(mark, node), (id) => ({ node: id, start: rounded(began), end: rounded(ended) }))
    ),
    turnsLeftOut: state.turnsLeftOut === 0 ? undefined : state.turnsLeftOut,
    outputs: outputs === undefined ? undefined : yield* Effect.forEach(outputs, (id) => Hiding.nodeId(mark, id)),
    found: state.found,
    leftOut: Array.isReadonlyArrayNonEmpty(leftOut) ? leftOut : undefined
  }
})
