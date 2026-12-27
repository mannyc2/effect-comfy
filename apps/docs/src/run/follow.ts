/** Runs a workflow with the library's client, and tells a page what happens. */
import { Array, Clock, Context, Effect, Layer, Match, Option, Record, Stream } from "effect"
import { type ComfyClient, ComfyError, ComfySchema } from "effect-comfy"
import type { ApiWorkflow } from "effect-comfy/workflow"
import { asked } from "../app/asked.ts"
import { Heard, RunBroke } from "./Heard.ts"
import { pictureOf, typeOf } from "./picture.ts"

// A page shows only the last few of the previews, and a few of what came out.
const most = { preview: 12, finished: 24, file: 24 }

/** Gives files addresses that the page can show, until so many newer ones came. */
export class Pictures extends Context.Service<
  Pictures,
  { readonly hold: (bytes: Blob, kind: keyof typeof most) => Effect.Effect<string> }
>()("docs/Pictures") {
  static readonly layer = Layer.effect(
    Pictures,
    Effect.sync(() => {
      const held: Record<keyof typeof most, Array<string>> = { preview: [], finished: [], file: [] }
      return Pictures.of({
        hold: (bytes, kind) =>
          Effect.gen(function* () {
            const href = URL.createObjectURL(bytes)
            held[kind].push(href)
            const oldest = held[kind].length > most[kind] ? held[kind].shift() : undefined
            if (oldest !== undefined) {
              URL.revokeObjectURL(oldest)
            }
            if (kind === "finished") {
              // Read by the browser before the page shows it, so that it is there at once.
              const picture = new Image()
              picture.src = href
              yield* Effect.ignore(asked(() => picture.decode()))
            }
            return href
          })
      })
    })
  )
}

type Client = ComfyClient.ComfyClient["Service"]
type Failed = Stream.Error<ReturnType<typeof runOn>>
const runOn = (comfy: Client, workflow: ApiWorkflow.ApiWorkflow, promptId: ComfySchema.PromptId | undefined) =>
  comfy("Run", { workflow, previews: true, promptId })

/** What ComfyUI says is wrong with the first of the nodes that it refuses. */
const refusedBy = (error: ComfyError.PromptValidationError): RunBroke => {
  const type = "PromptValidationError"
  const choice = Array.head(ComfyError.invalidChoices(error))
  const issue = Array.head(ComfyError.validationIssues(error))
  return Option.match(choice, {
    onSome: ({ inputName, nodeId, value }) =>
      new RunBroke({ nodeId, type, message: `Your ComfyUI has no ${String(value)} for ${inputName}.` }),
    onNone: () =>
      Option.match(issue, {
        onSome: ({ details, message, nodeId }) => new RunBroke({ nodeId, type, message: `${message}. ${details}` }),
        onNone: () => {
          const { nodeId } = error.extraInfo ?? {}
          return new RunBroke({ ...(nodeId !== undefined && { nodeId }), type, message: error.message })
        }
      })
  })
}

const brokeBy = (error: Failed): RunBroke =>
  Match.valueTags(error, {
    RunFailed: ({ exceptionType, message, nodeId }) =>
      new RunBroke({ ...(nodeId !== undefined && { nodeId }), type: exceptionType ?? "Error", message }),
    PromptValidationError: (refusal) => refusedBy(refusal),
    PromptNotFound: ({ _tag, message }) => new RunBroke({ type: _tag, message }),
    RunInterrupted: ({ _tag, message }) => new RunBroke({ type: _tag, message }),
    ComfyRequestError: (failure) => {
      const { message, reason } = failure
      const { _tag: type } = reason
      return new RunBroke({ type, message, isLost: ComfyError.isTransient(failure) })
    }
  })

/** An event, and when it came, in seconds since the first node could start. */
interface Told {
  readonly event: ComfySchema.RunEvent
  readonly at: number
}

const told = <E, R>(events: Stream.Stream<ComfySchema.RunEvent, E, R>): Stream.Stream<Told, E, R> =>
  Stream.mapAccumEffect(
    events,
    () => Option.none<number>(),
    (since, event) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        const start = ComfySchema.RunEvent.guards.Queued(event) ? since : Option.orElseSome(since, () => now)
        return [start, [{ event, at: (now - Option.getOrElse(start, () => now)) / 1000 }]]
      })
  ).pipe(
    // Fetching a picture takes a while, and holds up no clock.
    Stream.buffer({ capacity: "unbounded" })
  )

const some = (each: Heard) => Effect.succeed([each])

export const follow = (
  comfy: Client,
  workflow: ApiWorkflow.ApiWorkflow,
  {
    by,
    isTimed,
    promptId
  }: {
    readonly by: (typeof Heard.cases.Queued.Type)["by"]
    readonly isTimed: boolean
    /** If ComfyUI has a prompt with this id, it is followed, and the workflow isn't queued again. */
    readonly promptId?: ComfySchema.PromptId
  }
): Stream.Stream<Heard, RunBroke, Pictures> => {
  const executed = Effect.fnUntraced(function* (nodeId: string, output: ComfySchema.NodeOutput) {
    const { hold } = yield* Pictures
    const { Executed } = Heard.cases
    const file = Array.head(ComfySchema.filesOf({ [nodeId]: output }))
    // A file that can't be fetched is no reason to stop a run that goes on.
    const fetched = Option.isSome(file) ? yield* Effect.option(comfy("GetImage", file.value)) : Option.none()
    if (Option.isNone(file) || Option.isNone(fetched)) {
      return Executed.make({ nodeId })
    }
    const name = file.value.filename
    const bytes = new Blob([new Uint8Array(fetched.value)], { type: typeOf(name) })
    const href = yield* hold(bytes, "file")
    const picture = yield* pictureOf(name, bytes, href)
    return Executed.make({
      nodeId,
      file: { name, href },
      ...(Option.isSome(picture) && { href: yield* hold(picture.value, "finished") })
    })
  })
  const heard = Effect.fnUntraced(function* (saved: Set<string>, { at: seconds, event }: Told) {
    const { hold } = yield* Pictures
    const none = Effect.succeed(Array.empty<Heard>())

    const { Cached, Executing, Preview, Progress, Queued, Succeeded } = Heard.cases
    const at = isTimed ? { at: seconds } : {}
    return yield* ComfySchema.RunEvent.match(event, {
      Queued: () => some(Queued.make({ by })),
      Started: () => none,
      Cached: ({ nodes }) => some(Cached.make({ nodes })),
      Executing: ({ nodeId }) => some(Executing.make({ nodeId, ...at })),
      Progress: ({ max, nodeId, value }) =>
        nodeId === null ? none : some(Progress.make({ nodeId, value, max, ...at })),
      ProgressState: () => none,
      Preview: ({ image }) =>
        Effect.map(hold(new Blob([new Uint8Array(image)]), "preview"), (href) => [Preview.make({ href })]),
      Executed: ({ nodeId, output }) => {
        saved.add(nodeId)
        return Effect.map(executed(nodeId, output), (each) => [each])
      },
      // What was saved while nobody heard of it comes now.
      Succeeded: ({ outputs }) =>
        Effect.map(
          Effect.forEach(
            Array.filter(Record.toEntries(outputs), ([nodeId]) => !saved.has(nodeId)),
            ([nodeId, output]) => executed(nodeId, output)
          ),
          (missed) => [...missed, Succeeded.make(at)]
        )
    })
  })
  return Stream.suspend(() => {
    const nodes = new Set<string>()
    return Stream.mapEffect(told(runOn(comfy, workflow, promptId)), (each) => heard(nodes, each))
  }).pipe(
    Stream.flattenIterable,
    Stream.mapError((error) => brokeBy(error))
  )
}
