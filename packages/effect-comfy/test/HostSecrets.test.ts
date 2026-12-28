/**
 * What a client in ComfyUI's own process is told and a host keeps from its
 * callers: the text of ComfyUI's error pages, and the paths in Python's
 * tracebacks. `host/Secrets.test.ts` has a host of several ComfyUIs.
 */
import { assert, layer } from "@effect/vitest"
import { Effect, Option, Record, Schedule, Schema, Stream } from "effect"
import { HttpClientResponse } from "effect/http"
import { TestClock } from "effect/testing"
import { type ComfyClient, ComfyError, ComfyEvents, ComfySchema } from "../src/index.ts"
import { FakeComfy } from "../src/testing/index.ts"
import { FakeComfyNode } from "./FakeComfyNode.ts"
import { openHost } from "./hosts.ts"
import { answers, only, passes, type Route, type Routes, through } from "./network.ts"
import { workflow } from "./runs.ts"
import { nodeErrors, refusal, type Report, reported, traceback } from "./traced.ts"

type Comfy = ComfyClient.ComfyClient["Service"]

/** The client of a host's own program, and one of its callers, of a ComfyUI that answers as `routes` say. */
const bothOf = Effect.fnUntraced(function* (routes: Routes) {
  const { connection } = yield* through(routes)
  const host = yield* openHost({}, { connection })
  return { direct: host.own, hosted: yield* host.client() }
})

/** What a client's `Events` tell of the first message of a custom node. */
const heardBy = (comfy: Comfy) =>
  Effect.map(
    Stream.runHead(Stream.filter(comfy("Events", {}), (event) => ComfyEvents.ServerEvent.guards.Other(event))),
    (event) => Option.getOrThrow(event).data
  )

/** What a client learns of a picture that ComfyUI doesn't have. */
const learnedBy = (comfy: Comfy) =>
  Effect.map(Effect.flip(comfy("GetImage", FakeComfy.outputImage)), ({ body, status }) => ({ body, status }))

const Accepted = Schema.Struct({ prompt_id: Schema.String, number: Schema.Finite })

const readAccepted = HttpClientResponse.schemaBodyJson(Accepted)

/** ComfyUI queues the prompt, but leaves out the outputs that need node 3. */
const queuedInPart: Route = {
  isCut: false,
  answer: (request, passed) =>
    Effect.gen(function* () {
      const accepted = yield* Effect.orDie(Effect.flatMap(passed, (answer) => readAccepted(answer)))
      return HttpClientResponse.fromWeb(request, Response.json({ ...accepted, node_errors: nodeErrors }))
    })
}

const prompt = { workflow: workflow("KSampler") }

/** What a caller learns of the nodes that ComfyUI refuses. */
const calls = {
  "a prompt that is refused": {
    route: answers(refusal, 400),
    learn: (comfy: Comfy) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(comfy("QueuePrompt", prompt))
        assert.instanceOf(error, ComfyError.PromptValidationError)
        assert.isUndefined(error.details)
        return { extraInfo: error.extraInfo, nodeErrors: error.nodeErrors }
      })
  },
  "a prompt that is queued in part": {
    route: queuedInPart,
    learn: (comfy: Comfy) => Effect.map(comfy("QueuePrompt", prompt), (queued) => ({ nodeErrors: queued.nodeErrors }))
  },
  "a run that is queued in part": {
    route: queuedInPart,
    learn: (comfy: Comfy) =>
      Effect.map(
        Stream.runHead(Stream.filter(comfy("Run", prompt), (event) => ComfySchema.RunEvent.guards.Queued(event))),
        (queued) => ({ nodeErrors: Option.getOrThrow(queued).nodeErrors })
      )
  }
}

layer(FakeComfyNode, { buildPerTest: true })("A host keeps to itself", (test) => {
  test.effect.each(Record.keys(calls))("the tracebacks of %s", (call) =>
    Effect.gen(function* () {
      const { learn, route } = calls[call]
      const { direct, hosted } = yield* bothOf(only("/api/prompt", route))
      const has = (all: Report) => (call === "a prompt that is refused" ? all : { nodeErrors: all.nodeErrors })
      assert.deepStrictEqual(yield* learn(direct), has(reported({ traceback })))
      assert.deepStrictEqual(yield* learn(hosted), has(reported({})))
    }).pipe(Effect.scoped)
  )

  test.effect("the tracebacks in the messages of custom nodes", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const { direct, hosted } = yield* bothOf(passes)
      yield* fake
        .send("x.failed", { node: "3", traceback, causes: [{ kind: "lookup", traceback }] })
        .pipe(Effect.repeat(Schedule.spaced("20 millis")), TestClock.withLive, Effect.forkScoped)
      const kept = { node: "3", traceback, causes: [{ kind: "lookup", traceback }] }
      assert.deepStrictEqual(yield* heardBy(direct), kept)
      assert.deepStrictEqual(yield* heardBy(hosted), { node: "3", causes: [{ kind: "lookup" }] })
    }).pipe(Effect.scoped)
  )

  test.effect("the text with which ComfyUI says that it has no such file", () =>
    Effect.gen(function* () {
      const { direct, hosted } = yield* bothOf(only("/api/view", answers({ at: "/srv/comfyui/output" }, 404)))
      assert.deepStrictEqual(yield* learnedBy(direct), { body: '{"at":"/srv/comfyui/output"}', status: 404 })
      assert.deepStrictEqual(yield* learnedBy(hosted), { body: undefined, status: 404 })
    }).pipe(Effect.scoped)
  )
})
