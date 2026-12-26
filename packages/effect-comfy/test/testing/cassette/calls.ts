/** What the tests of cassettes share: calls as a cassette holds them, and clients that record and replay. */
import { Effect, Layer } from "effect"
import { ComfyClient } from "../../../src/index.ts"
import { Cassette, FakeComfy } from "../../../src/testing/index.ts"

/** An answer that came `at` milliseconds after the call. */
export const answered = (value: Cassette.Element["value"], at = 0) => Cassette.End.cases.Succeeded.make({ value, at })

/** The end of a stream, or of a call that discarded its answer. */
export const ended = (at = 0) => Cassette.End.cases.Succeeded.make({ at })

export const failed = (error: Cassette.Element["value"], at = 0) => Cassette.End.cases.Failed.make({ error, at })

export const stopped = Cassette.End.cases.Stopped.make({})

/** `ComfyRequestError` for a folder ComfyUI lacks, as a cassette holds it. */
export const noFolder = {
  _tag: "ComfyRequestError",
  reason: { _tag: "ErrorStatus", status: 404, message: 'ComfyUI has no model folder named "nope"' }
}

export const listModels = (folder: string, end: Cassette.End): Cassette.Call => ({
  procedure: "ListModels",
  payload: { folder },
  end
})

/** Something that calls the client. */
export type Program = Effect.Effect<unknown, Error, ComfyClient.ComfyClient>

/** Calls the client. */
export const call = <A, E, R>(ask: (comfy: ComfyClient.ComfyClient["Service"]) => Effect.Effect<A, E, R>) =>
  Effect.flatMap(ComfyClient.ComfyClient, (comfy) => ask(comfy))

/** `effect` with what `services` builds. */
export const within = <A, E, R, ROut, E2, RIn>(effect: Effect.Effect<A, E, R>, services: Layer.Layer<ROut, E2, RIn>) =>
  Effect.flatMap(Layer.build(services), (context) => Effect.provideContext(effect, context))

/** The calls recorded so far. */
export const recordedCalls = Effect.flatMap(Cassette.Recorder, (recorder) =>
  Effect.map(recorder.cassette, ({ calls }) => calls)
)

/** What `effect` gives over the fake ComfyUI, or another client, and the calls it made. */
export const recorded = <A, E, E2 = never>(
  effect: Effect.Effect<A, E, ComfyClient.ComfyClient>,
  client: Layer.Layer<ComfyClient.ComfyClient, E2> = FakeComfy.layerClient
) => within(Effect.zip(effect, recordedCalls), Cassette.layerRecord.pipe(Layer.provide(client)))

/** What `effect` gives over a replay of these calls. */
export const replayed = <A, E, R>(effect: Effect.Effect<A, E, R>, calls: ReadonlyArray<Cassette.Call>) =>
  within(effect, Cassette.layerReplay({ calls }))
