/** `comfy run --profile`: what it asks ComfyUI for, and what it says of the answer. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Exit, Layer, Option, Predicate, Schema } from "effect"
import { TestConsole } from "effect/testing"
import { type RunInside, RunNotes, RunProfile } from "effect-comfy/records"
import { FakeComfy } from "effect-comfy/testing"
import { comfyIn, Env, setUp } from "./recording.ts"

const inside = (profile?: RunProfile.Profile, off: ReadonlyArray<string> = []): RunInside.Inside => ({
  addOn: "0.4.0",
  ms: 2_000,
  nodes: { "3": { at: 0, ms: 2_000 } },
  loads: [],
  out: [],
  spans: [],
  profile,
  off
})

// ComfyUI's add-on, which noted this.
const noting = (profile?: RunProfile.Profile, off?: ReadonlyArray<string>) =>
  Layer.succeed(RunNotes.RunNotes, { look: () => Effect.succeedSome(inside(profile, off)) })

const looked: RunProfile.Looked = {
  node: "3",
  steps: 2,
  at: 700,
  ms: 690,
  computes: 680,
  moves: 0,
  waits: 10,
  arrives: 0,
  stalls: 0,
  ops: [["aten::mm", 420, 680]],
  names: [],
  each: [],
  more: 0
}

const Asked = Schema.Struct({
  extra_data: Schema.optional(Schema.Struct({ effect_comfy_profile: Schema.optional(Schema.Unknown) }))
})

// What each prompt asked the add-on for, the last one last.
const asked = Effect.gen(function* () {
  const { posted } = yield* FakeComfy.Fake
  const bodies = yield* Effect.forEach(yield* posted("/prompt"), (body) => Schema.decodeUnknownEffect(Asked)(body))
  return Array.map(bodies, ({ extra_data }) => extra_data?.effect_comfy_profile)
})

// The last line on standard error, where `comfy run` says what is no event.
const lastSaid = Effect.map(TestConsole.errorLines, (said) =>
  Option.getOrElse(Array.last(Array.filter(said, (line) => Predicate.isString(line))), () => "")
)

layer(Env, { buildPerTest: true })("comfy run --profile", (it) => {
  it.effect("asks for a close look, of a workflow of either format, and only then", () =>
    Effect.gen(function* () {
      const { directory, file } = yield* setUp
      const run = (...args: ReadonlyArray<string>) => comfyIn(directory, ["run", ...args], noting(looked))
      yield* run(file("api.json"))
      yield* run(file("api.json"), "--profile")
      yield* run(file("editor.json"))
      yield* run(file("editor.json"), "--profile")
      yield* run(file("editor.json"), "--no-embed", "--profile")
      const steps = RunProfile.asking.effect_comfy_profile
      assert.deepStrictEqual(yield* asked, [undefined, steps, undefined, steps, steps])
    }).pipe(Effect.scoped)
  )

  it.effect("says what limits a step, and where the rest is", () =>
    Effect.gen(function* () {
      const { directory, file } = yield* setUp
      yield* comfyIn(directory, ["run", file("api.json"), "--profile"], noting(looked))
      const said = yield* lastSaid
      assert.include(said, "The GPU computed 99% of the time")
      assert.include(said, "comfy trace show")
    }).pipe(Effect.scoped)
  )

  it.effect.each<readonly [name: string, notes: ReturnType<typeof noting> | undefined, said: string]>([
    ["the add-on could not look", noting({ missing: "gpu" }), "It needs an NVIDIA GPU."],
    ["the add-on failed at it in a run before", noting(undefined, ["profile"]), "until ComfyUI is restarted"],
    ["the add-on is older", noting(), "0.4.0 or newer"],
    ["there is no add-on", undefined, "0.4.0 or newer"]
  ])("runs all the same, and says why it saw nothing, when %s", ([, notes, said]) =>
    Effect.gen(function* () {
      const { directory, file } = yield* setUp
      yield* comfyIn(directory, ["run", file("api.json"), "--profile"], notes)
      assert.include(yield* lastSaid, said)
    }).pipe(Effect.scoped)
  )

  it.effect("is refused without a record, which is where it goes", () =>
    Effect.gen(function* () {
      const { directory, file } = yield* setUp
      const exit = yield* Effect.exit(comfyIn(directory, ["run", file("api.json"), "--profile", "--no-record"]))
      assert.isTrue(Exit.isFailure(exit))
      assert.deepStrictEqual(yield* asked, [])
    }).pipe(Effect.scoped)
  )
})
