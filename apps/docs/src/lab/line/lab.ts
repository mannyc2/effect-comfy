/** A program that asks ComfyUI for a picture, over a cable that can be pulled. */
import {
  Array,
  Clock,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  PubSub,
  Record,
  Schedule,
  Schema,
  Stream,
  String
} from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { FakeComfy } from "effect-comfy/testing"
import * as Again from "../../../samples/again.ts"
import { workflow } from "../../../samples/workflow.ts"
import type { DidNotLoad } from "../../app/chunk.ts"
import { GaveUp, type Lab } from "../bench.ts"
import * as Net from "../Network.ts"
import { type Place, type Question, Seen } from "./Seen.ts"

const host = "127.0.0.1:8188"
const steps = 28

/** Slow enough to pull the cable, and to put it back in, before the picture is done. */
const pace = { loads: Duration.millis(500), step: Duration.millis(260), saves: Duration.millis(200) }

const nodeOf = (type: string): string =>
  Option.match(
    Array.findFirst(Record.toEntries(workflow), ([, node]) => node.class_type === type),
    { onNone: () => "", onSome: ([id]) => id }
  )

const file = { filename: "picture_00001_.png", subfolder: "", type: "output" } as const

const Told = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.String,
    data: Schema.Struct({ value: Schema.optional(Schema.Unknown), max: Schema.optional(Schema.Unknown) })
  })
)
const readTold = Schema.decodeUnknownOption(Told)
const isStep = Schema.is(Schema.Int)

/** What ComfyUI says over the socket that matters to the picture. */
const toldIn = (text: string, at: number, isHeard: boolean): Option.Option<Seen> =>
  Option.flatMap(readTold(text), ({ data, type }) =>
    type === "progress" && isStep(data.value) && isStep(data.max)
      ? Option.some(Seen.cases.Stepped.make({ at, step: data.value, of: data.max, isHeard }))
      : type === "execution_success"
        ? Option.some(Seen.cases.Finished.make({ at, isHeard }))
        : Option.none()
  )

const questionOf = (method: string, path: string): Option.Option<Question> =>
  method === "POST" && path === "/api/prompt"
    ? Option.some("run")
    : path === "/api/queue" || String.startsWith(path, "/api/history/")
      ? Option.some("find")
      : String.startsWith(path, "/api/view")
        ? Option.some("fetch")
        : Option.none()

const Queue = Schema.fromJsonString(
  Schema.Struct({ queue_running: Schema.Array(Schema.Unknown), queue_pending: Schema.Array(Schema.Unknown) })
)
const readQueue = Schema.decodeUnknownOption(Queue)

/** Every run has a ComfyUI of its own, so what is in its queue is the program's prompt. */
const placeIn = (path: string, text: string): Place | undefined =>
  path === "/api/queue"
    ? Option.getOrUndefined(
        Option.map(readQueue(text), (queue) =>
          queue.queue_running.length > 0 ? "runs" : queue.queue_pending.length > 0 ? "waits" : undefined
        )
      )
    : text === "{}"
      ? undefined
      : "done"

const seenIn = (traffic: Net.Traffic, at: number): Option.Option<Seen> =>
  Net.Traffic.match(traffic, {
    Requested: ({ method, path }) =>
      Option.map(questionOf(method, path), (question) => Seen.cases.Asked.make({ at, question })),
    Answered: ({ method, path, text }) =>
      Option.map(questionOf(method, path), (question) => {
        const place = question === "find" ? placeIn(path, text) : undefined
        return Seen.cases.Answered.make({ at, question, ...(place !== undefined && { place }) })
      }),
    Failed: ({ method, path }) =>
      path === "/ws"
        ? Option.some(Seen.cases.Knocked.make({ at }))
        : Option.map(questionOf(method, path), (question) => Seen.cases.Unanswered.make({ at, question })),
    Connected: () => Option.none(),
    Heard: ({ text }) => toldIn(text, at, true),
    Lost: ({ text }) => toldIn(text, at, false),
    Dropped: () => Option.none(),
    Pulled: () => Option.some(Seen.cases.Pulled.make({ at })),
    Plugged: () => Option.some(Seen.cases.Plugged.make({ at }))
  })

// The library tries less often as time goes by. Nobody wants to wait for that here.
const reconnect = Schedule.spaced("500 millis")

/** Both sides, and the cable between them. ComfyUI makes the picture whose bytes these are. */
export const make = (picture: { readonly href: string; readonly bytes: Effect.Effect<Uint8Array, DidNotLoad> }) =>
  Effect.gen(function* () {
    const bytes = yield* picture.bytes
    const took = yield* PubSub.unbounded<void>()
    const fake = FakeComfy.layerWith({
      onPrompt: () =>
        Effect.gen(function* () {
          yield* PubSub.publish(took, undefined)
          return FakeComfy.Outcome.cases.Succeed.make({
            takes: { [nodeOf("CheckpointLoaderSimple")]: pace.loads, [nodeOf("VAEDecode")]: pace.saves },
            progress: {
              [nodeOf("KSampler")]: Array.makeBy(steps, (index) => ({ value: index + 1, max: steps, takes: pace.step }))
            },
            outputs: { [nodeOf("SaveImage")]: { images: [file] } },
            files: [{ file, bytes }]
          })
        })
    })
    const both = yield* Layer.build(
      ComfyClient.layer({ baseUrl: new URL(`http://${host}`), reconnect }).pipe(
        Layer.merge(fake.pipe(Layer.provide(Net.layerServer(8188)))),
        Layer.provideMerge(Net.layer())
      )
    ).pipe(
      // The page has built some of the same layers for itself, over the real network.
      Effect.provideService(Layer.CurrentMemoMap, Layer.makeMemoMapUnsafe())
    )
    const { plug, pull, traffic } = Context.get(both, Net.Network)

    const run = Stream.unwrap(
      Effect.gen(function* () {
        const clock = yield* Clock.Clock
        const start = clock.currentTimeMillisUnsafe()
        const now = () => clock.currentTimeMillisUnsafe() - start
        const promptId = yield* ComfySchema.randomPromptId
        const program = Again.picture(promptId).pipe(
          Effect.mapBoth({
            onFailure: ({ message }) => new GaveUp({ reason: message }),
            onSuccess: () => Seen.cases.Got.make({ at: now(), href: picture.href })
          }),
          Effect.provide(both),
          Stream.fromEffect
        )
        const network = traffic.pipe(
          Stream.map(({ traffic: each }) => seenIn(each, now())),
          Stream.filter((one) => Option.isSome(one)),
          Stream.map(({ value }) => value)
        )
        const taken = Stream.map(Stream.fromPubSub(took), () => Seen.cases.Took.make({ at: now() }))
        return Stream.merge(Stream.merge(network, taken), program, { haltStrategy: "right" }).pipe(
          Stream.prepend([Seen.cases.Began.make({ at: 0, promptId })])
        )
      })
    )
    return { run: () => run, move: (_, isIn) => (isIn ? plug(host) : pull(host)) } satisfies Lab<void, Seen>
  })
