/** Runs a workflow with the library's client, and tells a page what happens. */
import { Array, Clock, Context, Effect, Layer, Match, Option, Stream } from "effect"
import { type ComfyClient, ComfyError, ComfySchema } from "effect-comfy"
import type { ApiWorkflow } from "effect-comfy/workflow"
import { asked } from "../app/asked.ts"
import { Heard, RunBroke } from "./Heard.ts"
import { pictureOf } from "./picture.ts"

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
const runOn = (comfy: Client, workflow: ApiWorkflow.Nodes) => comfy("Run", { workflow, previews: true })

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
    ComfyRequestError: ({ _tag, message }) => new RunBroke({ type: _tag, message })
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

const some = (each: Heard) => Effect.succeedSome(each)

export const follow = (
  comfy: Client,
  workflow: ApiWorkflow.Nodes,
  { by, isTimed }: { readonly by: (typeof Heard.cases.Queued.Type)["by"]; readonly isTimed: boolean }
): Stream.Stream<Heard, RunBroke, Pictures> => {
  const heard = Effect.fnUntraced(function* ({ at: seconds, event }: Told) {
    const { hold } = yield* Pictures
    const none = Effect.succeed(Option.none<Heard>())

    const { Cached, Executed, Executing, Preview, Progress, Queued, Succeeded } = Heard.cases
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
        Effect.map(hold(new Blob([new Uint8Array(image)]), "preview"), (href) => Option.some(Preview.make({ href }))),
      Executed: ({ nodeId, output }) =>
        Option.match(Array.head(ComfySchema.filesOf({ [nodeId]: output })), {
          onNone: () => some(Executed.make({ nodeId })),
          onSome: (file) =>
            Effect.gen(function* () {
              const name = file.filename
              const bytes = new Blob([new Uint8Array(yield* comfy("GetImage", file))])
              const href = yield* hold(bytes, "file")
              const picture = yield* pictureOf(name, bytes, href)
              return Option.some(
                Executed.make({
                  nodeId,
                  file: { name, href },
                  ...(Option.isSome(picture) && { href: yield* hold(picture.value, "finished") })
                })
              )
            })
        }),
      Succeeded: () => some(Succeeded.make(at))
    })
  })
  return told(runOn(comfy, workflow)).pipe(
    Stream.mapEffect((each) => heard(each)),
    Stream.flatMap((each) => Stream.fromIterable(Option.toArray(each))),
    Stream.mapError((error) => brokeBy(error))
  )
}
