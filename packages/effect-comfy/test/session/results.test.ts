/** What `run`, `hold` and `report` give for the nodes they are asked for. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Predicate, Record } from "effect"
import { Graph } from "../../src/graph/index.ts"
import { ComfyError, ComfySchema } from "../../src/index.ts"
import { NodeSession, SessionError, ValueInfo } from "../../src/session/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import { answers, only, passes, proxyError } from "../network.ts"
import { heldCount, openSession } from "./FakeBridge.ts"
import { Add, Count, Describe, Loader, Odd, Paint, Sample, Save, saved, SaveOn } from "./nodes.ts"

/** What a program gets, with "held" for each reference. */
const shown = (value: unknown): unknown => (NodeSession.isHeld(value) ? "held" : value)

describe("run", () => {
  it.effect("gives numbers and texts as they are, and references to the rest, by name and in order", () =>
    Effect.gen(function* () {
      const { session } = yield* openSession()
      const found = yield* session.run(Describe({ image: Paint() }))
      assert.hasAllKeys(found, ["width", "scale", "caption", "is_wide", "image"])
      const [width, scale, caption, isWide, image] = found
      const byName = [found.width, found.scale, found.caption, found.is_wide, found.image]
      assert.deepStrictEqual(byName, [width, scale, caption, isWide, image])
      assert.deepStrictEqual(
        Array.map(byName, (value) => shown(value)),
        [512, 0.5, "a hill", true, "held"]
      )
    })
  )

  it.effect("gives the value itself for one output, and runs a record of nodes as one step", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const loader = Loader({ name: "a.safetensors" })
      const latent = Sample({ model: loader.MODEL })
      const found = yield* session.run({ sum: Add({ a: 1, b: 2 }), clip: loader.CLIP, latent })
      assert.deepStrictEqual(
        Record.map(found, (value) => shown(value)),
        { sum: 3, clip: "held", latent: "held" }
      )
      const state = yield* fake.state
      assert.deepStrictEqual(state.runs, { Add: 1, Loader: 1, Sample: 1 })
      assert.deepStrictEqual([state.workflows.length, heldCount(state)], [1, 3])
    })
  )

  it.effect.each<readonly [gives: string, found: string]>([
    ["several", "a list of 2 values"],
    ["nothing", "nothing"],
    ["text", "a text"],
    ["large", `the integer ${2n ** 60n}, which a number would round`]
  ])("fails for an INT that is %s, and says what it is", ([gives, found]) =>
    Effect.gen(function* () {
      const { session } = yield* openSession()
      const promptId = yield* ComfySchema.randomPromptId
      const error = yield* Effect.flip(session.run(Odd({ gives }), { promptId }))
      assert.deepStrictEqual(
        error,
        new SessionError.UnexpectedValue({ promptId, output: "odd", expected: "INT", found })
      )
      assert.include(error.message, promptId)
    })
  )
})

describe("hold", () => {
  it.effect("gives a reference to a number too, which is read later without running its node", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const held = yield* session.hold(Count())
      assert.isTrue(NodeSession.isHeld(held))
      assert.deepStrictEqual([yield* session.run(held), yield* session.run(Add({ a: held, b: 10 }))], [1, 11])
      assert.deepStrictEqual((yield* fake.state).runs, { Count: 1, Add: 1 })
    })
  )

  it.effect("gives what `run` could not, with the id of its step", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const promptId = yield* ComfySchema.randomPromptId
      const odd = Odd({ gives: "large" })
      yield* Effect.flip(session.run(odd, { promptId }))
      const held = yield* session.hold(odd, { promptId })
      assert.deepStrictEqual(yield* session.inspect(held), ValueInfo.ValueInfo.cases.Integer.make({ value: 2n ** 60n }))
      assert.deepStrictEqual((yield* fake.state).runs, { Odd: 1 })
    })
  )
})

describe("report", () => {
  it.effect("gives what each node saved, and holds nothing", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const image = yield* session.run(Paint())
      const saveOn = SaveOn({ image })
      const reports = yield* session.report({ now: saveOn, before: Save({ image }), nothing: Paint({ count: 2 }) })
      assert.deepStrictEqual(reports, { now: saved, before: saved, nothing: {} })
      assert.deepStrictEqual(ComfySchema.imagesOf(reports), [FakeComfy.outputImage, FakeComfy.outputImage])
      // Only the picture of the step before is left.
      yield* fake.until((state) => heldCount(state) === 1)
      // To read the node it reported would be to save the picture again.
      const error = yield* Effect.flip(session.run(Describe({ image: saveOn })))
      assert.deepStrictEqual(error, new SessionError.ValueNotHeld({ reason: "NotAsked" }))
      assert.deepStrictEqual((yield* fake.state).runs, { Paint: 2, SaveOn: 1, Save: 1 })
    })
  )

  it.effect("holds no more than one output of a node meanwhile", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      yield* session.report({ loader: Loader({ name: "a.safetensors" }) })
      const classes = Array.flatMap((yield* fake.state).workflows, (workflow) =>
        Array.map(Record.values(workflow), (node) => node.class_type)
      )
      assert.sameMembers(classes, ["Loader", "EffectComfyKeep", "EffectComfyStep"])
    })
  )

  it.effect("leaves what an earlier step holds of the node", () =>
    Effect.gen(function* () {
      const { session } = yield* openSession()
      const saveOn = SaveOn({ image: Paint() })
      yield* session.run(saveOn)
      yield* session.report({ saveOn })
      assert.isTrue(NodeSession.isHeld(yield* session.run(SaveOn({ image: saveOn }))))
    })
  )

  it.effect.each([
    ["after it", 1],
    ["at once with it", 2]
  ] as const)("leaves what a run with the same id gave, asked %s", ([_when, concurrency]) =>
    Effect.gen(function* () {
      const { session } = yield* openSession()
      const promptId = yield* ComfySchema.randomPromptId
      const saveOn = SaveOn({ image: Paint() })
      const [image, report] = yield* Effect.all(
        [session.run(saveOn, { promptId }), session.report({ saveOn }, { promptId })],
        { concurrency }
      )
      assert.deepStrictEqual(report, { saveOn: saved })
      // What a report releases is gone before another step ends.
      yield* session.run(Count())
      assert.isTrue(ValueInfo.ValueInfo.guards.Tensor(yield* session.inspect(image)))
    })
  )

  it.effect.each<readonly [what: string, classType: string]>([
    ["a class", "Save"],
    ["one that ComfyUI replaces", "OldSave"]
  ])("takes %s of which nothing is known here but its name", ([_what, classType]) =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const image = yield* session.run(Paint())
      const save = () => session.report({ saved: Graph.unchecked(classType, { image }) })
      assert.deepStrictEqual([yield* save(), yield* save()], [{ saved }, { saved }])
      assert.deepStrictEqual((yield* fake.state).runs, { Paint: 1, Save: 2 })
    })
  )

  it.effect.each<readonly [what: string, classType: string]>([
    ["a class", "Paint"],
    ["one that ComfyUI replaces", "OldPaint"]
  ])("refuses a node ComfyUI would leave out, as nothing reads it: %s", ([_what, classType]) =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const unread = Graph.unchecked(classType, { count: 1 })
      const error = yield* Effect.flip(session.report({ saved: Save({ image: Paint() }), unread }))
      assert.deepStrictEqual(error, new SessionError.NotAnOutputNode({ classType }))
      assert.include(error.message, classType)
      assert.deepStrictEqual((yield* fake.state).workflows, [])
      // Read, it runs.
      assert.isTrue(NodeSession.isHeld(yield* session.run(Graph.unchecked("Paint", { count: 1 }).output(0))))
    })
  )

  it.effect.each<readonly [what: string, classType: string]>([
    ["is not there", "Missing"],
    ["has a definition that fails", "Broken"]
  ])("refuses a node whose class %s, before anything runs", ([_what, classType]) =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      yield* fake.reach(only("/api/object_info/Broken", proxyError(500)))
      const error = yield* Effect.flip(session.report({ seen: Paint(), unread: Graph.unchecked(classType) }))
      assert.isTrue(Predicate.isTagged(error, "PromptValidationError") && ComfyError.isMissingNodeClass(error))
      assert.include(error.message, classType)
      assert.deepStrictEqual(
        Predicate.isTagged(error, "PromptValidationError") ? error.extraInfo : {},
        // The second node of the step.
        { nodeId: "2", classType }
      )
      assert.deepStrictEqual((yield* fake.state).workflows, [])
    })
  )

  it.effect("asks again for a class that was missing", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const report = session.report({ late: Graph.unchecked("Late") })
      assert.strictEqual((yield* Effect.flip(report)).name, "PromptValidationError")
      const definition = { name: "Late", output_node: true, input: {}, output: [] }
      yield* fake.reach(only("/api/object_info/Late", answers({ Late: definition })))
      assert.deepStrictEqual(yield* report, { late: {} })
    })
  )

  it.effect("calls no class missing when ComfyUI did not answer the question", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const report = session.report({ saved: Save({ image: Paint() }) })
      yield* fake.reach(only("/api/object_info/Save", proxyError(503)))
      const error = yield* Effect.flip(report)
      assert.isTrue(Predicate.isTagged(error, "ComfyRequestError") && error.status === 503)
      yield* fake.reach(passes)
      assert.deepStrictEqual(yield* report, { saved })
    })
  )

  it.effect("asks ComfyUI once whether a class runs unread", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const image = yield* session.run(Paint())
      const report = session.report({ first: Save({ image }), second: Save({ image }) })
      yield* report
      yield* fake.reach(only("/api/object_info", proxyError(503)))
      assert.deepStrictEqual(yield* report, { first: saved, second: saved })
    })
  )
})

describe("a node of several outputs", () => {
  it.effect("is asked for with all of them", () =>
    Effect.gen(function* () {
      const { session } = yield* openSession()
      const { CLIP, MODEL, VAE } = yield* session.hold(Loader({ name: "a.safetensors" }))
      assert.deepStrictEqual(
        Array.map([MODEL, CLIP, VAE], (value) => shown(value)),
        ["held", "held", "held"]
      )
    })
  )
})
