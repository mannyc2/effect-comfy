/** What the tests of runs (`runs/`) share: a client over the fake ComfyUI, workflows for it, and what reached it. */
import { Array, Effect, Fiber, Layer, Option, PubSub, Record, Schema, Stream, SubscriptionRef } from "effect"
import { ComfyClient, type ComfyEvents, ComfyHandlers, ComfySchema } from "../src/index.ts"
import { FakeComfy } from "../src/testing/index.ts"
import { FakeComfyNode, fakeComfyNodeWith } from "./FakeComfyNode.ts"

const client = Layer.mergeAll(ComfyHandlers.layer, ComfyClient.layerFromConnection)

/** The in-process client the library ships, over the fake ComfyUI. */
export const Env = Layer.provideMerge(client, FakeComfyNode)

/** `Env`, with a ComfyUI that answers as `options` say. */
export const envWith = (options: FakeComfy.Options) => Layer.provideMerge(client, fakeComfyNodeWith(options))

/** A workflow of two nodes; the fake does with it what the class of the first says. */
export const workflow = (classType: string) => ({
  "3": { class_type: classType, inputs: { seed: 1 } },
  "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
})

/** Each event in a word or two. */
export const names = (events: ReadonlyArray<ComfySchema.RunEvent>) =>
  Array.map(events, (event) =>
    ComfySchema.RunEvent.match(event, {
      Queued: ({ queueNumber }) => `Queued ${queueNumber}`,
      Started: () => "Started",
      Cached: () => "Cached",
      Executing: ({ nodeId }) => `Executing ${nodeId}`,
      Progress: ({ max, value }) => `Progress ${value}/${max}`,
      ProgressState: ({ nodes }) => `ProgressState ${Record.keys(nodes).length}`,
      Preview: ({ nodeId }) => `Preview ${nodeId}`,
      Executed: ({ nodeId }) => `Executed ${nodeId}`,
      Succeeded: () => "Succeeded"
    })
  )

/** Follows a stream in the background: all it gave so far, and a wait until it gives a value. */
export const follow = Effect.fnUntraced(function* <A, E>(stream: Stream.Stream<A, E>) {
  const seen = yield* SubscriptionRef.make<ReadonlyArray<A>>([])
  const fiber = yield* Effect.forkScoped(
    Stream.runForEach(stream, (value) => SubscriptionRef.update(seen, (all) => Array.append(all, value))),
    { startImmediately: true }
  )
  return {
    seen: SubscriptionRef.get(seen),
    /** Waits until the last value is `value`, or the stream fails. */
    until: (value: A) =>
      Effect.raceFirst(
        Stream.runHead(Stream.filter(SubscriptionRef.changes(seen), (all) => Option.contains(Array.last(all), value))),
        Fiber.join(fiber)
      ),
    failure: Effect.flip(Fiber.join(fiber))
  }
})

/** Runs a stream in the background: its events, then how it ended, come through the queue. */
export const inBackground = <A, E>(stream: Stream.Stream<A, E>) => Stream.toQueue(stream, { capacity: "unbounded" })

/** Follows a run until its prompt starts, then stops it: its events until then. */
export const stoppedOnceStarted = <E>(run: Stream.Stream<ComfySchema.RunEvent, E>) =>
  Stream.runCollect(Stream.takeUntil(run, (event) => ComfySchema.RunEvent.guards.Started(event)))

/** Waits for an event the subscription has, or will have, that matches. */
export const waitFor = (
  subscription: PubSub.Subscription<ComfyEvents.ServerEvent>,
  matches: (event: ComfyEvents.ServerEvent) => boolean
) => Effect.repeat(PubSub.take(subscription), { until: matches })

/** Waits until the client ids subscribed to ComfyUI's log are `ids`. */
export const subscribed = (ids: ReadonlyArray<string>) =>
  Effect.flatMap(FakeComfy.Fake, (fake) =>
    Stream.runHead(Stream.filter(fake.logSubscribers, (now) => Array.join(now, " ") === Array.join(ids, " ")))
  )

/** The JSON bodies that reached ComfyUI at `path`. */
export const posted = (path: string) => Effect.flatMap(FakeComfy.Fake, (fake) => fake.posted(path))

const PostedId = Schema.Struct({ prompt_id: ComfySchema.PromptId })

/** The id of each prompt that reached ComfyUI. */
export const postedIds = Effect.flatMap(posted("/prompt"), (bodies) =>
  Effect.forEach(bodies, (body) =>
    Effect.map(Effect.orDie(Schema.decodeUnknownEffect(PostedId)(body)), (decoded) => decoded.prompt_id)
  )
)

/** What ComfyUI was asked to interrupt, and to take off its queue. */
export const cancelled = Effect.all({ interrupted: posted("/interrupt"), deleted: posted("/queue") })

export const nothingCancelled = { interrupted: [], deleted: [] }

/** Waits until ComfyUI has nothing queued or running. */
export const untilIdle = (comfy: ComfyClient.ComfyClient["Service"]) =>
  Stream.runDrain(
    Stream.takeUntil(
      comfy("QueueStatus"),
      ({ pending, running }) => Array.isReadonlyArrayEmpty(pending) && Array.isReadonlyArrayEmpty(running)
    )
  )
