/** How the notes of ComfyUI's add-on get into a run's record, and that a run does well without them. */
import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Clock, Effect, Layer, Option, Record, Ref, Stream, String } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { ComfyConnection, ComfySchema } from "../../src/index.ts"
import { type RunInside, RunNotes, RunRecord, RunRecorder } from "../../src/records/index.ts"
import { gigabyte, looked, otherPrompt, ownPrompt } from "./notes.ts"
import { asTimePasses, endOf, Folder, pass, provideNew, recordOf, recordWhen } from "./recording.ts"

const { RunEvent } = ComfySchema
const promptId = ComfySchema.PromptId.make(ownPrompt)

const workflow = {
  "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "ink.safetensors" } },
  "9": { class_type: "SaveImage", inputs: { images: ["4", 0] } }
}

const run = [
  RunEvent.cases.Queued.make({ promptId, queueNumber: 7 }),
  RunEvent.cases.Started.make({ promptId }),
  RunEvent.cases.Executing.make({ promptId, nodeId: "4" }),
  RunEvent.cases.Succeeded.make({ promptId, outputs: {} })
]

const inside: RunInside.Inside = {
  addOn: "0.3.0",
  ms: 9_000,
  nodes: { "4": { at: 0, ms: 9_000, spent: { reads: 8_000 }, had: { why: "room", ago: 60_000, by: otherPrompt } } },
  loads: [],
  out: [],
  spans: [{ node: "4", what: "reads", at: 0, ms: 8_000 }],
  memory: { ram: { least: gigabyte, total: 32 * gigabyte, node: "4" } },
  off: []
}

type Look = RunNotes.RunNotes["Service"]["look"]

const recordedWith = (look: Look) =>
  Effect.provideService(recordOf(Stream.fromIterable(run), { workflow }), RunNotes.RunNotes, { look })

// Records a run that stays at its last event, as one does whose end nobody hears.
const following = (events: ReadonlyArray<ComfySchema.RunEvent>, look: Look) =>
  Stream.fromIterable(events).pipe(
    Stream.concat(Stream.never),
    RunRecorder.record({ workflow }),
    Stream.runDrain,
    Effect.provideService(RunNotes.RunNotes, { look })
  )

layer(Folder)("the record of a run", (it) => {
  it.effect("has what the add-on noted", () =>
    Effect.gen(function* () {
      const record = yield* recordedWith((prompt) =>
        Effect.succeed(prompt === ownPrompt ? Option.some(inside) : Option.none())
      )
      assert.deepStrictEqual(record.inside, inside)
      assert.strictEqual(endOf(record), "succeeded")
      assert.deepStrictEqual(yield* RunRecord.decode(yield* RunRecord.encode(record)), record)
    })
  )

  it.effect("has nothing of it without the add-on", () =>
    Effect.gen(function* () {
      const record = yield* recordedWith(() => Effect.succeedNone)
      assert.strictEqual(endOf(record), "succeeded")
      assert.isUndefined(record.inside)
    })
  )

  it.effect("asks for nothing while the prompt waits in the queue", () =>
    Effect.gen(function* () {
      const asked = yield* Ref.make(0)
      const waiting = following(Array.take(run, 1), () =>
        Effect.andThen(
          Ref.update(asked, (times) => times + 1),
          Effect.succeedNone
        )
      )
      yield* Effect.raceFirst(waiting, pass(25))
      // Only once, as whoever followed it stopped.
      assert.strictEqual(yield* Ref.get(asked), 1)
    })
  )

  it.effect("waits a second for an add-on that does not answer", () =>
    Effect.gen(function* () {
      const record = yield* asTimePasses(recordedWith(() => Effect.never))
      assert.strictEqual(endOf(record), "succeeded")
      assert.isUndefined(record.inside)
    })
  )

  it.effect("has them while the run goes on, in case its program is killed", () =>
    Effect.gen(function* () {
      const record = yield* Effect.raceFirst(
        Effect.andThen(
          following(Array.take(run, 3), () => Effect.succeedSome(inside)),
          Effect.never
        ),
        asTimePasses(recordWhen((each) => each.promptId === ownPrompt && each.inside !== undefined))
      )
      assert.deepStrictEqual([record.inside, record.outcome], [{ ...inside, unfinished: true }, undefined])
    })
  )

  it.effect("goes on without them when what tells them breaks", () =>
    Effect.gen(function* () {
      const record = yield* recordedWith(() => Effect.die("broken"))
      assert.deepStrictEqual([record.inside, endOf(record)], [undefined, "succeeded"])
      // Also before it gives an Effect at all.
      const thrown = yield* recordedWith(() => Option.getOrThrow(Option.none()))
      assert.deepStrictEqual([thrown.inside, endOf(thrown)], [undefined, "succeeded"])
    })
  )

  it.effect("does not wait for one that cannot be interrupted", () =>
    Effect.gen(function* () {
      const started = yield* Clock.currentTimeMillis
      const record = yield* asTimePasses(
        recordedWith(() => Effect.uninterruptible(Effect.delay(Effect.succeedNone, 60_000)))
      )
      assert.deepStrictEqual([record.inside, endOf(record)], [undefined, "succeeded"])
      assert.isBelow((yield* Clock.currentTimeMillis) - started, 10_000)
    })
  )

  it.effect("says that they are not of all of the run when nobody answered at its end", () =>
    Effect.gen(function* () {
      const asked = yield* Ref.make(0)
      const events = Stream.concat(
        Stream.fromIterable(Array.take(run, 3)),
        Stream.fromEffect(
          Effect.as(Effect.delay(Effect.void, 15_000), RunEvent.cases.Succeeded.make({ promptId, outputs: {} }))
        )
      )
      const look = () =>
        Effect.flatMap(
          Ref.updateAndGet(asked, (times) => times + 1),
          (times) => (times === 1 ? Effect.succeedSome(inside) : Effect.succeedNone)
        )
      const record = yield* asTimePasses(
        Effect.provideService(recordOf(events, { workflow }), RunNotes.RunNotes, { look })
      )
      assert.strictEqual(endOf(record), "succeeded")
      // After three seconds, ten more, and at the end.
      assert.deepStrictEqual([record.inside, yield* Ref.get(asked)], [{ ...inside, unfinished: true }, 3])
    })
  )

  it.effect("hides what a name could tell", () =>
    Effect.gen(function* () {
      const secret = "Zanzibar photo"
      const gone = { why: "room", ago: 1, by: secret, for: { kind: "model", model: secret } } as const
      const load = {
        node: secret,
        kind: "model",
        model: secret,
        device: secret,
        at: 0,
        ms: 1,
        size: 1,
        was: 0
      } as const
      const record = yield* recordedWith(() =>
        Effect.succeedSome({
          addOn: secret,
          ms: 9,
          nodes: { [secret]: { at: 0, ms: 9, had: gone } },
          loads: [{ ...load, held: 1, gone }],
          out: [{ node: secret, kind: "vae", model: secret, at: 0, freed: 1 }],
          spans: [{ node: secret, what: "moves", at: 0, ms: 1 }],
          memory: { gpu: { least: 1, total: 2, node: secret } },
          profile: {
            ...looked,
            node: secret,
            ops: [
              ["aten::mm", 1, 1],
              [secret, 1, 1]
            ],
            names: ["aten::mm", `aten::${secret}`, `/home/${secret}/node.py`]
          },
          off: [secret]
        })
      )
      assert.lengthOf(Record.keys(record.inside?.nodes ?? {}), 1)
      assert.notInclude(yield* RunRecord.encode(record), "Zanzibar")
    })
  )

  it.effect("keeps the names of operations in a close look", () =>
    Effect.gen(function* () {
      const record = yield* recordedWith(() => Effect.succeedSome({ ...inside, profile: looked }))
      assert.deepStrictEqual(record.inside?.profile, looked)
    })
  )
})

// ComfyUI at the other end, which answers each path with this.
const answering = (answer: (path: string) => Response) =>
  RunNotes.layer.pipe(
    Layer.provide(ComfyConnection.layer({ baseUrl: new URL("http://comfy.test") })),
    Layer.provide(NodeSocket.layerWebSocketConstructor),
    Layer.provide(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request, url) =>
          Effect.sync(() => HttpClientResponse.fromWeb(request, answer(`${request.method} ${url.pathname}`)))
        )
      )
    )
  )

const lookedUp = (answer: (path: string) => Response) =>
  provideNew(
    Effect.flatMap(RunNotes.RunNotes, ({ look }) => look(ownPrompt)),
    answering(answer)
  )

layer(Layer.empty)("asking the add-on", (it) => {
  it.effect("gives its notes", () =>
    Effect.gen(function* () {
      const found = yield* lookedUp((path) =>
        String.endsWith(path, "/effect_comfy/runs/look") && String.startsWith(path, "POST ")
          ? Response.json({ state: "ended", began: 1, own: 2, ...inside })
          : new Response(null, { status: 500 })
      )
      assert.deepStrictEqual(found, Option.some(inside))
    })
  )

  it.effect("gives none when it is not there, or knows nothing of the run", () =>
    Effect.gen(function* () {
      for (const answer of [
        () => new Response("405: Method Not Allowed", { status: 405 }),
        () => new Response("<html>Sign in</html>"),
        () => Response.json({ addOn: "0.3.0", state: "unknown", off: [] }),
        () => Response.json({ addOn: "0.3.0", state: "ended", nodes: 7 })
      ]) {
        assert.isTrue(Option.isNone(yield* lookedUp(answer)))
      }
    })
  )
})
