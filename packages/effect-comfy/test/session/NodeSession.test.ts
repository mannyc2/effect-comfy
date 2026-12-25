import { assert, describe, it } from "@effect/vitest"
import {
  Array,
  Context,
  Effect,
  Exit,
  Fiber,
  Formatter,
  Layer,
  Option,
  Order,
  Predicate,
  Record,
  Schedule,
  Schema,
  Stream,
  String,
  Tracer
} from "effect"
import { HttpClientRequest, HttpClientResponse } from "effect/http"
import { ComfyError, ComfySchema } from "../../src/index.ts"
import { Graph } from "../../src/graph/index.ts"
import { NodeSession, SessionError, ValueInfo } from "../../src/session/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import type { ApiWorkflow } from "../../src/workflow/index.ts"
import * as Fake from "./FakeBridge.ts"

const { Add, Count, Decode, Describe, Fail, Loader, Odd, Paint, Sample, Save, SaveOn } = Fake

const opened = Effect.fnUntraced(function* (options?: NodeSession.Options) {
  const context = yield* Layer.build(Fake.layer)
  const session = yield* Effect.provideContext(NodeSession.make(options), context)
  return { context, fake: Context.get(context, Fake.FakeBridge), session }
})

// Answers ComfyUI gives once it has the request, in place of its own.
const answering = (path: string, body: unknown) =>
  Effect.succeed(HttpClientResponse.fromWeb(HttpClientRequest.get(path), Response.json(body)))

const reasonOf = (error: unknown) => (Schema.is(SessionError.ValueNotHeld)(error) ? error.reason : error)

const Json = Schema.Record(Schema.String, Schema.Unknown)

// Until something that happens in the background has.
const eventually = (done: () => boolean) =>
  Effect.suspend(() => (done() ? Effect.void : Effect.fail("not yet"))).pipe(
    Effect.retry({ times: 100, schedule: Schedule.spaced("10 millis") }),
    Effect.orDie
  )

// What the add-on answers when it speaks another protocol.
const refusal = (protocol: number) => ({ error: { type: "wrong_protocol", message: "", version: "9.9.9", protocol } })

const sentBy = (workflow: Readonly<Record<string, ApiWorkflow.ApiNode>>) =>
  Array.map(Record.values(workflow), (node) => [node.class_type, node.inputs])

describe("what run gives", () => {
  it.live("gives numbers and texts, and holds the rest", () =>
    Effect.gen(function* () {
      const { session } = yield* opened()
      const image = yield* session.run(Paint({ width: 64 }))
      const found = yield* session.run(Describe({ image }))
      assert.deepStrictEqual([found.width, found.scale, found.caption, found.is_wide], [
        512,
        0.5,
        "a hill",
        true
      ] as const)
      assert.isTrue(NodeSession.isHeld(found.image))
      const [width, , caption] = found
      assert.deepStrictEqual([width, caption], [512, "a hill"] as const)
      assert.hasAllKeys(found, ["width", "scale", "caption", "is_wide", "image"])
    })
  )

  it.live("gives one output, or several nodes as one step", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* opened()
      const loader = Loader({ name: "a.safetensors" })
      const latent = Sample({ model: loader.MODEL })
      const found = yield* session.run({ sum: Add({ a: 1, b: 2 }), clip: loader.CLIP, latent })
      assert.strictEqual(found.sum, 3)
      assert.isTrue(NodeSession.isHeld(found.clip) && NodeSession.isHeld(found.latent))
      assert.deepStrictEqual([fake.workflows.length, fake.runs("Loader"), fake.held()[0]?.length], [1, 1, 3])
    })
  )

  it.live("holds a number too when asked, and gives it later without running its node", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* opened()
      const held = yield* session.hold(Count({ label: "held" }))
      assert.isTrue(NodeSession.isHeld(held))
      assert.strictEqual(yield* session.run(held), 1)
      assert.strictEqual(yield* session.run(Add({ a: held, b: 10 })), 11)
      assert.strictEqual(fake.runs("held"), 1)
    })
  )

  it.live("keeps a value that is not the one number its class says", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* opened()
      const found = yield* Effect.forEach(["several", "nothing", "text", "large"], (gives) =>
        Effect.flip(session.run(Odd({ gives })))
      )
      assert.deepStrictEqual(
        Array.map(found, (error) => (Predicate.isTagged(error, "UnexpectedValue") ? error.found : error.name)),
        ["a list of 2 values", "nothing", "a text", `the integer ${2n ** 60n}, which a number would round`]
      )
      const odd = Odd({ gives: "large" })
      const promptId = yield* ComfySchema.randomPromptId
      const error = yield* Effect.flip(session.run(odd, { promptId }))
      assert.include(error.message, promptId)
      const held = yield* session.hold(odd, { promptId })
      assert.deepStrictEqual(yield* session.inspect(held), ValueInfo.ValueInfo.cases.Integer.make({ value: 2n ** 60n }))
      assert.strictEqual(fake.runs("Odd"), 5)
    })
  )

  it.live("reports what nodes saved, and holds nothing for it", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* opened()
      const image = yield* session.run(Paint({ width: 64 }))
      const saveOn = SaveOn({ image })
      const reports = yield* session.report({ now: saveOn, before: Save({ image }), nothing: Paint({ width: 8 }) })
      assert.deepStrictEqual(reports, {
        now: { images: [FakeComfy.outputImage] },
        before: { images: [FakeComfy.outputImage] },
        nothing: {}
      })
      assert.deepStrictEqual(ComfySchema.imagesOf(reports), [FakeComfy.outputImage, FakeComfy.outputImage])
      yield* eventually(() => fake.held()[0]?.length === 1)
      // Reading it would save the picture again.
      const error = yield* Effect.flip(session.run(Describe({ image: saveOn })))
      assert.strictEqual(reasonOf(error), "NotAsked")
      assert.deepStrictEqual([fake.runs("SaveOn"), fake.runs("Save")], [1, 1])
    })
  )

  it.live("still has what was held of a node that is then run for its report", () =>
    Effect.gen(function* () {
      const { session } = yield* opened()
      const saveOn = SaveOn({ image: Paint({ width: 64 }) })
      yield* session.run(saveOn)
      yield* session.report({ saveOn })
      assert.isTrue(NodeSession.isHeld(yield* session.run(SaveOn({ image: saveOn }))))
    })
  )

  it.live("says so when ComfyUI would not run a node that is to report", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* opened()
      const image = yield* session.run(Paint({ width: 64 }))
      const unread = Graph.unchecked("Paint", { width: 8 })
      const error = yield* Effect.flip(session.report({ saved: Save({ image }), unread }))
      assert.deepStrictEqual(error, new SessionError.NotAnOutputNode({ classType: "Paint" }))
      // Nothing was run, not even the node that would have been.
      assert.deepStrictEqual([fake.runs("Paint"), fake.runs("Save"), fake.workflows.length], [1, 0, 1])
      const saved = yield* session.report({ saved: Graph.unchecked("Save", { image }) })
      assert.deepStrictEqual(saved, { saved: { images: [FakeComfy.outputImage] } })
      assert.isTrue(NodeSession.isHeld(yield* session.run(unread.output(0))))
    })
  )

  it.live("takes a class that ComfyUI replaces for the one it runs", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* opened()
      const image = yield* session.run(Paint({ width: 8 }))
      const saved = yield* session.report({ saved: Graph.unchecked("OldSave", { image }) })
      assert.deepStrictEqual(saved, { saved: { images: [FakeComfy.outputImage] } })
      assert.strictEqual(fake.runs("Save"), 1)
      // ComfyUI would leave the new class out as well.
      const error = yield* Effect.flip(session.report({ image: Graph.unchecked("OldPaint", { width: 8 }) }))
      assert.deepStrictEqual(error, new SessionError.NotAnOutputNode({ classType: "OldPaint" }))
    })
  )

  it.live("refuses a node that is to report when its class is missing or its definition fails", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* opened()
      // ComfyUI refuses `Missing` by itself, but would leave `Broken` out.
      fake.network = (path, answer) =>
        path === "/api/object_info/Broken"
          ? Effect.succeed(
              HttpClientResponse.fromWeb(
                HttpClientRequest.get(path),
                new Response("Server got itself in trouble", { status: 500 })
              )
            )
          : answer
      for (const classType of ["Missing", "Broken"]) {
        const unread = Graph.unchecked(classType, { width: 8 })
        const error = yield* Effect.flip(session.report({ seen: Paint({ width: 8 }), unread }))
        assert.isTrue(Schema.is(ComfyError.PromptValidationError)(error) && ComfyError.isMissingNodeClass(error))
        assert.include(error.message, classType)
      }
      assert.deepStrictEqual(fake.workflows, [])
    })
  )

  it.live("does not call a class missing when ComfyUI did not answer the question", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* opened()
      const { network } = fake
      fake.network = (path, answer) =>
        path === "/api/object_info/Save"
          ? Effect.succeed(
              HttpClientResponse.fromWeb(HttpClientRequest.get(path), new Response("Busy", { status: 503 }))
            )
          : answer
      const image = yield* session.run(Paint({ width: 8 }))
      const report = session.report({ saved: Save({ image }) })
      const error = yield* Effect.flip(report)
      assert.isTrue(Schema.is(ComfyError.ComfyRequestError)(error) && error.status === 503)
      // It has the class, and saves the picture once it answers.
      fake.network = network
      assert.deepStrictEqual(yield* report, { saved: { images: [FakeComfy.outputImage] } })
    })
  )
})

describe("running a node once per call", () => {
  it.live("runs it again for each call, whatever ComfyUI's cache has", () =>
    Effect.gen(function* () {
      const { session } = yield* opened()
      const node = Count({ label: "again" })
      const found = yield* Effect.forEach([1, 2, 3], () => session.run(node))
      assert.deepStrictEqual(found, [1, 2, 3])
    })
  )

  it.live("runs equal nodes of one step each", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* opened()
      const model = yield* session.run(Loader({ name: "a.safetensors" }).MODEL)
      yield* session.run({ first: Sample({ model }), second: Sample({ model }) })
      const found = yield* session.run({ first: Count({ label: "equal" }), second: Count({ label: "equal" }) })
      assert.deepStrictEqual(Array.sort([found.first, found.second], Order.Number), [1, 2])
      assert.strictEqual(fake.runs("Sample"), 2)
    })
  )

  it.live("does not run a node again to read what it gave", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* opened()
      const count = Count({ label: "read" })
      yield* session.run(count)
      // The node itself, not what `run` gave for it.
      assert.strictEqual(yield* session.run(Add({ a: count, b: 1 })), 2)
      assert.strictEqual(fake.runs("read"), 1)
    })
  )

  it.live("does not run a node again for an output that was not asked for", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* opened()
      const loader = Loader({ name: "a.safetensors" })
      const clip = yield* session.run(loader.CLIP)
      const read = Effect.flip(session.run(Sample({ model: loader.MODEL })))
      const error = yield* read
      assert.strictEqual(reasonOf(error), "NotAsked")
      assert.include(error.message, "Ask for the node itself")
      yield* session.release(clip)
      assert.strictEqual(reasonOf(yield* read), "NotAsked")
      assert.strictEqual(fake.runs("Loader"), 1)
      // Asked for in the step, the node is run, and the output is there to read.
      yield* session.run({ model: loader.MODEL, latent: Sample({ model: loader.MODEL }) })
      yield* session.run(Sample({ model: loader.MODEL }))
      assert.strictEqual(fake.runs("Loader"), 2)
    })
  )

  it.live("runs a node nobody asked for with each step that reads it", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* opened()
      const part = Count({ label: "part" })
      const found = yield* Effect.forEach([1, 2], () => session.run(Add({ a: part, b: 0 })))
      assert.deepStrictEqual([found, fake.runs("part")], [[1, 2], 2])
    })
  )

  it.live("runs it once when ComfyUI's answer is lost", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* opened()
      let posts = 0
      fake.network = (path, answer) => {
        if (path !== "/api/prompt") {
          return answer
        }
        posts += 1
        return posts === 1 ? Effect.andThen(answer, Fake.lost(path)) : answer
      }
      assert.strictEqual(yield* session.run(Count({ label: "lost" })), 1)
      assert.deepStrictEqual([posts, fake.runs("lost")], [1, 1])
    })
  )

  it.live("runs it once when it has to be sent twice", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* opened()
      let posts = 0
      // ComfyUI is still checking the first prompt, so it is in neither the
      // queue nor the history as the client looks for it.
      let hidden = 0
      fake.network = (path, answer) => {
        if (path === "/api/prompt") {
          posts += 1
          return posts === 1 ? Effect.andThen(answer, Fake.lost(path)) : answer
        }
        if (posts === 1 && (path === "/api/queue" || String.startsWith(path, "/api/history"))) {
          hidden += 1
          return Effect.andThen(
            answer,
            answering(path, path === "/api/queue" ? { queue_running: [], queue_pending: [] } : {})
          )
        }
        return answer
      }
      assert.strictEqual(yield* session.run(Count({ label: "twice" })), 1)
      assert.deepStrictEqual([posts, hidden, fake.runs("twice")], [2, 2, 1])
    })
  )

  it.live("gives what a call ran when it is made again with its prompt id", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* opened()
      const promptId = yield* ComfySchema.randomPromptId
      const node = Count({ label: "gone" })
      // The connection goes as soon as ComfyUI has the prompt.
      let isGone = false
      fake.network = (path, answer) => {
        if (isGone) {
          return Fake.lost(path)
        }
        isGone = path === "/api/prompt"
        return answer
      }
      const error = yield* Effect.flip(session.run(node, { promptId }))
      assert.strictEqual(error.name, "ComfyRequestError")
      fake.network = (_, answer) => answer
      assert.strictEqual(yield* session.run(node, { promptId }), 1)
      assert.strictEqual(yield* session.run(node, { promptId }), 1)
      assert.strictEqual(fake.runs("gone"), 1)
    })
  )

  it.live("asks for the results again when that answer is lost", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* opened()
      let asked = 0
      fake.network = (path, answer) => {
        if (!String.endsWith(path, "/collect")) {
          return answer
        }
        asked += 1
        return asked === 1 ? Fake.lost(path) : answer
      }
      assert.strictEqual(yield* session.run(Count({ label: "collect" })), 1)
      assert.deepStrictEqual([asked, fake.runs("collect")], [2, 1])
    })
  )

  it.live("does not run a step again that was interrupted, or a prompt that is not its own", () =>
    Effect.gen(function* () {
      const { context, fake, session } = yield* opened()
      const promptId = yield* ComfySchema.randomPromptId
      const node = Count({ label: "interrupted" })
      fake.network = (path, answer) => (path === "/api/prompt" ? Effect.andThen(answer, Effect.never) : answer)
      const running = yield* Effect.forkChild(session.run(node, { promptId }))
      yield* eventually(() => fake.runs("interrupted") === 1)
      yield* Fiber.interrupt(running)
      yield* eventually(() => fake.held()[0]?.length === 0)
      fake.network = (path, answer) =>
        String.startsWith(path, "/api/history") ? Effect.andThen(answer, answering(path, {})) : answer
      const again = yield* Effect.flip(session.run(node, { promptId }))
      assert.strictEqual(again.name, "PromptIdUsed")
      assert.strictEqual(fake.runs("interrupted"), 1)

      fake.network = (_, answer) => answer
      const other = yield* ComfySchema.randomPromptId
      const second = yield* Effect.provideContext(NodeSession.make(), context)
      yield* second.run(node, { promptId: other })
      const taken = yield* Effect.flip(session.run(node, { promptId: other }))
      assert.strictEqual(taken.name, "PromptIdUsed")
      assert.strictEqual(fake.runs("interrupted"), 2)
    })
  )
})

describe("when a step fails", () => {
  it.live("leaves the earlier values and nothing of the step", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* opened()
      const first = yield* session.hold(Count({ label: "first" }))
      const error = yield* Effect.flip(
        session.run({ other: Count({ label: "other" }), failed: Fail({ after: first, message: "No such sampler" }) })
      )
      assert.deepStrictEqual([error.name, error.message], ["RunFailed", "No such sampler"])
      yield* eventually(() => fake.held()[0]?.length === 1)
      assert.strictEqual(yield* session.run(first), 1)
    })
  )

  it.live("cancels a step that ComfyUI queued without one of its nodes", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* opened()
      const nodeErrors = { "2": { errors: [], dependent_outputs: ["2"], class_type: "Save" } }
      fake.network = (path, answer) =>
        path === "/api/prompt"
          ? Effect.flatMap(answer, (queued) =>
              Effect.flatMap(Effect.orDie(HttpClientResponse.schemaBodyJson(Json)(queued)), (body) =>
                answering(path, { ...body, node_errors: nodeErrors })
              )
            )
          : answer
      const error = yield* Effect.flip(session.run(Count({ label: "half" })))
      assert.strictEqual(error.name, "PromptValidationError")
      yield* eventually(() => fake.held()[0]?.length === 0)
    })
  )

  it.live("says so when ComfyUI restarted", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* opened()
      const held = yield* session.hold(Count({ label: "restart" }))
      fake.restart()
      const errors = yield* Effect.all([
        Effect.flip(session.run(Add({ a: held, b: 1 }))),
        Effect.flip(session.run(Count({ label: "restart" }))),
        Effect.flip(session.inspect(held)),
        Effect.flip(session.release(held))
      ])
      assert.deepStrictEqual(
        Array.map(errors, (error) => error.name),
        ["SessionEnded", "SessionEnded", "SessionEnded", "SessionEnded"]
      )
      assert.strictEqual(fake.runs("restart"), 1)
    })
  )

  it.live("refuses a value it does not hold before it queues anything", () =>
    Effect.gen(function* () {
      const { context, fake, session } = yield* opened()
      const other = yield* Effect.provideContext(NodeSession.make(), context)
      const released = yield* session.hold(Count({ label: "released" }))
      yield* session.release(released)
      const nothing = yield* session.hold(Odd({ gives: "nothing" }))
      const theirs = yield* other.hold(Count({ label: "theirs" }))
      const built = Graph.buildWith((graph) => graph.add(Count, { label: "built" })).result
      const queued = fake.workflows.length
      const reasons = yield* Effect.forEach([released, nothing, theirs, built], (a) =>
        Effect.map(Effect.flip(session.run(Add({ a, b: 1 }))), (error) =>
          Predicate.isTagged(error, "ValueNotHeld") ? error.reason : error.name
        )
      )
      assert.deepStrictEqual(reasons, ["Released", "Released", "OtherSession", "OtherWorkflow"])
      assert.strictEqual(fake.workflows.length, queued)
      assert.strictEqual((yield* Effect.flip(session.release(theirs))).name, "ValueNotHeld")
      assert.strictEqual(yield* other.run(theirs), 1)
    })
  )
})

describe("opening a session", () => {
  const openingWith = Effect.fnUntraced(function* (
    status: number,
    body: unknown,
    network: Fake.Network = (_, answer) => answer
  ) {
    const context = yield* Layer.build(Fake.layer)
    const fake = Context.get(context, Fake.FakeBridge)
    fake.opening = Option.some({ status, body })
    fake.network = network
    return yield* Effect.flip(Effect.provideContext(NodeSession.make(), context))
  })

  it.live("says what to install when ComfyUI has no add-on", () =>
    Effect.gen(function* () {
      for (const status of [404, 405]) {
        const error = yield* openingWith(status, "Not found")
        assert.strictEqual(error.name, "BridgeMissing")
        assert.include(error.message, "effect-comfy-bridge")
      }
    })
  )

  it.live("says which side to update when they do not fit", () =>
    Effect.gen(function* () {
      const older = yield* openingWith(409, refusal(0))
      const newer = yield* openingWith(409, refusal(2))
      assert.deepStrictEqual([older.name, newer.name], ["BridgeMismatch", "BridgeMismatch"])
      assert.include(older.message, "custom_nodes")
      assert.include(newer.message, "Install a newer effect-comfy")
    })
  )

  it.live("does not take another failure for a missing add-on", () =>
    Effect.gen(function* () {
      const busy = yield* openingWith(503, { error: { type: "too_many_sessions", message: "Too many sessions" } })
      assert.include(busy.message, "Too many sessions")
      const gone = yield* openingWith(200, {}, (path) => Fake.lost(path))
      const elsewhere = yield* openingWith(404, "Not found", (path, answer) =>
        path === "/api/system_stats" ? Fake.lost(path) : answer
      )
      assert.deepStrictEqual(
        [busy.name, gone.name, elsewhere.name],
        ["ComfyRequestError", "ComfyRequestError", "ComfyRequestError"]
      )
    })
  )

  it.live("keeps the key out of every span", () =>
    Effect.gen(function* () {
      const seen: Array<unknown> = []
      const tracer = Tracer.make({
        span: (options) => {
          const span = new Tracer.NativeSpan(options)
          const attribute = span.attribute.bind(span)
          span.attribute = (key, value) => {
            seen.push([key, value])
            attribute(key, value)
          }
          return span
        }
      })
      yield* Effect.gen(function* () {
        const { session } = yield* opened()
        yield* session.run(Count({ label: "traced" }))
      }).pipe(Effect.withTracer(tracer))
      const text = Formatter.format(seen)
      assert.include(text, "/api/effect_comfy/steps/collect")
      assert.notInclude(text, "key-1")
    })
  )
})

describe("letting go", () => {
  it.live("lets go of everything when the program ends, fails or is interrupted", () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(Fake.layer)
      const fake = Context.get(context, Fake.FakeBridge)
      const holding = Effect.gen(function* () {
        const session = yield* NodeSession.make()
        yield* session.run(Paint({ width: 8 }))
        assert.strictEqual(fake.held()[0]?.length, 1)
      })
      const during = (then: Effect.Effect<void, string>) =>
        Effect.exit(Effect.provideContext(Effect.scoped(Effect.andThen(holding, then)), context))

      assert.isTrue(Exit.isSuccess(yield* during(Effect.void)))
      assert.deepStrictEqual(fake.held(), [])
      assert.isTrue(Exit.isFailure(yield* during(Effect.fail("over"))))
      assert.deepStrictEqual(fake.held(), [])
      const running = yield* Effect.forkChild(during(Effect.never))
      yield* eventually(() => fake.held().length === 1)
      yield* Fiber.interrupt(running)
      assert.deepStrictEqual(fake.held(), [])
    })
  )

  it.live("ends though ComfyUI does not answer", () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(Fake.layer)
      const fake = Context.get(context, Fake.FakeBridge)
      yield* Effect.gen(function* () {
        yield* NodeSession.make()
        fake.network = () => Effect.never
      }).pipe(Effect.scoped, Effect.provideContext(context), Effect.timeout("5 seconds"))
    })
  )

  it.live("releases one value, once or twice, and no other", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* opened()
      const [model, clip, vae] = yield* session.run(Loader({ name: "a.safetensors" }))
      yield* session.release(model, vae)
      yield* session.release(model)
      assert.strictEqual(fake.held()[0]?.length, 1)
      assert.isTrue(ValueInfo.ValueInfo.guards.Object(yield* session.inspect(clip)))
      assert.strictEqual((yield* Effect.flip(session.inspect(model))).name, "ValueNotHeld")
    })
  )

  it.live("tells ComfyUI that the program is still there", () =>
    Effect.gen(function* () {
      const { fake } = yield* opened({ lease: "90 millis" })
      assert.deepStrictEqual(fake.leases, [0.09])
      yield* eventually(() => fake.renewed >= 2)
    })
  )
})

describe("looking at values", () => {
  it.live("says what a value is, and whether it has NaN", () =>
    Effect.gen(function* () {
      const { session } = yield* opened()
      const model = yield* session.run(Loader({ name: "a.safetensors" }).MODEL)
      const good = yield* session.inspect(yield* session.run(Sample({ model, seed: 1 })))
      const bad = yield* session.inspect(yield* session.run(Sample({ model, seed: 13 })))
      assert.deepStrictEqual([ValueInfo.hasNaN(good), ValueInfo.hasNaN(bad)], [false, true])
      assert.deepStrictEqual(ValueInfo.tensors(good)[0]?.shape, [1, 4, 8, 8])
      const described = yield* session.inspect(model)
      assert.isTrue(
        ValueInfo.ValueInfo.guards.Object(described) &&
          ValueInfo.ValueInfo.guards.Network(described.entries["model"] ?? described)
      )
      const several = yield* session.inspect(yield* session.hold(Odd({ gives: "several" })))
      assert.isTrue(ValueInfo.ValueInfo.guards.Several(several) && several.items.length === 2)
    })
  )

  it.live("reads pictures and gives them back", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* opened()
      const image = yield* session.run(Paint({ width: 64 }))
      const [png] = yield* Stream.runCollect(session.pictures(image))
      const given = yield* session.give("IMAGE", png ?? new Uint8Array(), { name: "painted.png" })
      assert.strictEqual((yield* session.run(Describe({ image: given }))).width, 512)
      assert.strictEqual((yield* Effect.flip(session.give("MASK", new Uint8Array([1])))).name, "NotAPicture")
      assert.strictEqual(fake.runs("LoadImage"), 0)
    })
  )
})

describe("turning it into a workflow", () => {
  it.live("adds the nodes the held values came from", () =>
    Effect.gen(function* () {
      const { session } = yield* opened()
      const [model] = yield* session.run(Loader({ name: "a.safetensors" }))
      const seed = yield* session.run(Add({ a: 20, b: 22 }))
      const latent = yield* session.run(Sample({ model, seed }))
      const { workflow } = Graph.compile({ saved: Save({ image: Decode({ latent }) }) })
      assert.deepStrictEqual(sentBy(workflow), [
        ["Loader", { name: "a.safetensors" }],
        ["Sample", { model: ["1", 0], seed: 42 }],
        ["Decode", { latent: ["2", 0] }],
        ["Save", { image: ["3", 0] }]
      ])
    })
  )

  it.live("loads a picture that was given by its name", () =>
    Effect.gen(function* () {
      const { session } = yield* opened()
      const png = new Uint8Array([0x89])
      const image = yield* session.give("IMAGE", png, { name: "cat.png" })
      const mask = yield* session.give("MASK", png, { name: "cat-mask.png" })
      const { workflow } = Graph.compile({ saved: Save({ image }), masked: Graph.unchecked("UseMask", { mask }) })
      assert.deepStrictEqual(sentBy(workflow), [
        ["LoadImage", { image: "cat.png" }],
        ["Save", { image: ["1", 0] }],
        ["LoadImageMask", { image: "cat-mask.png", channel: "red" }],
        ["UseMask", { mask: ["3", 0] }]
      ])
    })
  )
})
