/**
 * The steps of a session: each is a prompt that gets in once, however often it
 * is sent, and leaves nothing in ComfyUI when it fails.
 */
import { Array, Effect, Exit, MutableHashMap, Option, Record, Redacted, Schedule, Schema, Stream } from "effect"
import { type ComfyClient, ifRunning } from "../../ComfyClient.ts"
import type { ComfyConnection } from "../../ComfyConnection.ts"
import { ComfyRequestError, isTransient, PromptNotFound, PromptValidationError } from "../../ComfyError.ts"
import { type Outputs as Reported, outputsOf, type PromptId, randomPromptId, RunEvent } from "../../ComfySchema.ts"
import type { Called, Output } from "../../graph/Graph.ts"
import { hasClosed } from "../../internal/hasClosed.ts"
import type { Options, StepError } from "../NodeSession.ts"
import { NotAnOutputNode, PromptIdUsed, SessionEnded, ValueNotHeld } from "../SessionError.ts"
import { addOnClasses, assemble, type Assembled, Source, valueClass } from "./assemble.ts"
import type { Routes } from "./bridge.ts"
import type { Ledger } from "./held.ts"
import { askedOf, type Done, type Purpose } from "./results.ts"
import { makeRunsAlone } from "./runsAlone.ts"

const isRequestError = Schema.is(ComfyRequestError)
const isPromptNotFound = Schema.is(PromptNotFound)

/** Whether a call failed so that ComfyUI may still run its step, and can be asked for it again. */
const mayGoOn = (exit: Exit.Exit<unknown, StepError>): boolean =>
  Option.exists(Exit.findErrorOption(exit), (error) => isRequestError(error) && isTransient(error))

/** Runs steps for as long as the scope is open. */
export const makeSteps = Effect.fnUntraced(function* (options: {
  readonly comfy: ComfyClient["Service"]
  readonly routes: Routes
  readonly ledger: Ledger
  readonly key: Redacted.Redacted
  readonly extraData: Options["extraData"]
  readonly unreachableAfter: ComfyConnection["Service"]["unreachableAfter"]
}) {
  const { comfy, key, ledger, routes } = options
  const scope = yield* Effect.scope
  const isOver = yield* hasClosed
  const runsAlone = yield* makeRunsAlone(comfy)

  // How many calls wait for each step: a program can give two the same prompt id.
  const waiting = MutableHashMap.empty<PromptId, number>()
  const waitingFor = (step: PromptId) => Option.getOrElse(MutableHashMap.get(waiting, step), () => 0)

  /**
   * Leaves nothing of a step in ComfyUI, which turns it away if its prompt is
   * still on the way. In the background, as ComfyUI may not answer now, and only
   * until the session ends.
   */
  const giveUp = (step: PromptId) => Effect.forkIn(Effect.ignore(routes.release({ steps: [step] })), scope)

  /** Does `call`, which waits for `step`, and gives the step up when nobody has it or can get it any more. */
  const awaiting = <A>(step: PromptId, isNamed: boolean, call: Effect.Effect<A, StepError>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => MutableHashMap.set(waiting, step, waitingFor(step) + 1)),
      () => call,
      (_, exit) =>
        Effect.suspend(() => {
          const others = waitingFor(step) - 1
          if (others > 0) {
            MutableHashMap.set(waiting, step, others)
            return Effect.void
          }
          MutableHashMap.remove(waiting, step)
          return ledger.knows(step) || (isNamed && mayGoOn(exit)) ? Effect.void : giveUp(step)
        })
    )

  // How a prompt ComfyUI already has ended. It is in neither the queue nor
  // the history for as long as ComfyUI is still checking it.
  const follow = (promptId: PromptId) =>
    Effect.retry(
      Effect.suspend(() => outputsOf(comfy("WatchPrompt", { promptId }))),
      {
        while: (error) => isPromptNotFound(error),
        schedule: Schedule.max([Schedule.spaced("250 millis"), Schedule.during(options.unreachableAfter)])
      }
    )

  /** Queues a step and waits for its end, for what its nodes report. */
  const queue = (assembled: Assembled, step: PromptId, purpose: Purpose): Effect.Effect<Reported, StepError> => {
    // Only the ComfyUI that the session was opened in has its values.
    const events = ifRunning(
      comfy("Run", {
        workflow: assembled.workflow,
        outputs: assembled.outputs,
        promptId: step,
        extraData: { ...options.extraData, effect_comfy: { key: Redacted.value(key), step } }
      })
    )
    // ComfyUI queues the nodes that passed its check without the others. As
    // this stops following the prompt, the client cancels it.
    const whole = Stream.tap(events, (event) =>
      RunEvent.guards.Queued(event) && event.nodeErrors !== undefined
        ? Effect.fail(
            new PromptValidationError({
              message: "Prompt outputs failed validation",
              errorType: "prompt_outputs_failed_validation",
              nodeErrors: event.nodeErrors
            })
          )
        : Effect.void
    )
    // A step that holds everything it is asked for is over once the add-on says
    // so. What nodes report, and how one ended that gives nothing to hold, is
    // only in ComfyUI's history.
    const isAllHeld = purpose === "hold" && assembled.outputs.length === 1
    return outputsOf(whole).pipe(
      // The add-on turns a step away that got in before, and ComfyUI then says
      // that there is no prompt. A ComfyUI that restarted without the add-on
      // does not know its nodes.
      Effect.catchTag("PromptValidationError", (error) =>
        Effect.flatMap(routes.collect(step), (found): Effect.Effect<Reported, StepError> => {
          if (error.errorType !== "no_prompt") {
            return Effect.fail(error)
          }
          // One that did not arrive in this session did in another.
          if (found.closed || !found.arrived) {
            return Effect.fail(new PromptIdUsed({ promptId: step }))
          }
          return found.finished && isAllHeld ? Effect.succeed({}) : follow(step)
        })
      ),
      Effect.catchTags({
        // Its end was cleared from the history, if it had one.
        PromptNotFound: (error) =>
          Effect.flatMap(routes.collect(step), ({ finished }) =>
            finished && isAllHeld ? Effect.succeed({}) : Effect.fail(error)
          ),
        // The add-on's own nodes fail when the session is over, which `collect`
        // then says, or when a value was released meanwhile.
        RunFailed: (error) =>
          error.classType !== undefined && Array.contains(addOnClasses, error.classType)
            ? Effect.andThen(
                routes.collect(step),
                Effect.fail(error.classType === valueClass ? new ValueNotHeld({ reason: "Released" }) : error)
              )
            : Effect.fail(error)
      })
    )
  }

  /** Runs `nodes` as one step, called `promptId` when the program gave it a name. */
  return Effect.fnUntraced(function* (
    nodes: ReadonlyArray<Called | Output>,
    purpose: Purpose,
    promptId: PromptId | undefined
  ): Effect.fn.Return<Done, StepError> {
    // A program can take the session out of its scope. The add-on says to every
    // other call that the session is over, but `comfy` has closed as well.
    if (isOver()) {
      return yield* new SessionEnded({})
    }
    const step = promptId ?? (yield* randomPromptId)
    const { asked, sourceOf } = askedOf(ledger, nodes, purpose)
    const targets = Array.map(asked, ({ target }) => target)
    const assembled = yield* Effect.fromResult(assemble(step, targets, sourceOf))
    for (const [{ slots, source }, nodeId] of Array.zip(targets, assembled.ids)) {
      if (slots.length === 0 && Source.$is("Run")(source) && !(yield* runsAlone(source.call.classType, nodeId))) {
        return yield* new NotAnOutputNode({ classType: source.call.classType })
      }
    }
    const call = Effect.gen(function* () {
      const reported = yield* queue(assembled, step, purpose)
      const collected = yield* routes.collect(step)
      if (collected.closed || !collected.finished) {
        return yield* new PromptIdUsed({ promptId: step })
      }
      const reports = Array.map(assembled.ids, (node) => Option.getOrElse(Record.get(reported, node), () => ({})))
      const done: Done = { promptId: step, purpose, asked, collected, reports }
      ledger.remember(done)
      return done
    })
    const done = yield* awaiting(step, promptId !== undefined, call)
    // A report holds nothing, but a call with the same id may, or is about to.
    if (purpose === "report" && waitingFor(step) === 0) {
      const names = Array.map(Record.keys(done.collected.values), (name) => `${step}.${name}`)
      const values = Array.filter(names, (name) => !ledger.holds(name))
      yield* Effect.forkIn(Effect.ignore(routes.release({ values })), scope)
    }
    return done
  })
})
