/**
 * What a caller learns when ComfyUI's answer is not the one it asked for: there
 * is none, it breaks off, it refuses, or it holds something else. And answers
 * that look wrong but are ComfyUI's own, which must be read.
 */
import { assert, describe, it, layer } from "@effect/vitest"
import { Array, Effect, Layer, MutableRef, Option, Queue, Stream, String } from "effect"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyError, ComfyHandlers, ComfySchema } from "../src/index.ts"
import { FakeComfy } from "../src/testing/index.ts"
import { FakeComfyNode } from "./FakeComfyNode.ts"
import * as Network from "./network.ts"

const promptId = ComfySchema.PromptId.make("6f1c2f9e-6f5b-4d1c-9a55-0d6f0f7f4c11")

// What Python's `json.dumps` writes, which `Response.json` cannot.
const python = (text: string) => new Response(text, { headers: { "content-type": "application/json; charset=utf-8" } })

// How a call for the model folders ends when `answer` comes back.
const reasonOf = (answer: () => Response, route?: Network.Route) =>
  Effect.gen(function* () {
    const comfy = yield* Network.answering(answer, route)
    return (yield* Effect.flip(comfy("ListModelFolders"))).reason
  }).pipe(Effect.scoped)

const folders = () => Response.json(["checkpoints", "loras"])

const unreachable = new ComfyError.ComfyUnreachable({})
const refusal = (status: number, body?: string) =>
  new ComfyError.ErrorStatus({
    status,
    message: `ComfyUI answered with status ${status}`,
    ...(body === undefined ? {} : { body })
  })
const unreadable = (problem: string) =>
  new ComfyError.InvalidAnswer({ status: 200, message: `ComfyUI's answer could not be read: ${problem}` })

describe("An answer that is no good", () => {
  it.effect.each([
    ["never comes", unreachable, folders, Network.refused],
    ["is lost on its way", unreachable, folders, Network.lost],
    ["breaks off", unreachable, folders, Network.cutShort],
    ["refuses, and says why", refusal(503, "busy"), () => new Response("busy", { status: 503 }), Network.passes],
    ["refuses without a word", refusal(500), () => new Response(null, { status: 500 }), Network.passes],
    [
      "is a page to sign in on",
      unreadable("it is not JSON, and its content-type is text/html"),
      () => new Response("<html>Sign in to comfy.test", { headers: { "content-type": "text/html" } }),
      Network.passes
    ],
    ["is empty", unreadable("it is empty"), () => new Response(""), Network.passes]
  ] as const)("%s", ([, reason, answer, route]) =>
    Effect.gen(function* () {
      const failed = yield* reasonOf(answer, route)
      assert.deepStrictEqual(failed, reason)
      // A host passes the message on to callers who must not learn where ComfyUI is.
      assert.notInclude(failed.message, "comfy.test")
    })
  )

  it.effect("has another shape", () =>
    Effect.gen(function* () {
      const failed = yield* reasonOf(() => Response.json({ checkpoints: 2 }))
      assert.instanceOf(failed, ComfyError.InvalidAnswer)
    })
  )

  it.effect("keeps the first 4,096 characters of a long refusal, and no half of one", () =>
    Effect.gen(function* () {
      const long = String.repeat("x", 4095)
      const emoji = "\u{1F600}"
      assert.deepStrictEqual(
        yield* reasonOf(() => new Response(`${long}xyz`, { status: 500 })),
        refusal(500, `${long}x`)
      )
      assert.deepStrictEqual(
        yield* reasonOf(() => new Response(`${long}${emoji}`, { status: 500 })),
        refusal(500, `${long}\uFFFD`)
      )
    })
  )
})

describe("An answer only ComfyUI gives", () => {
  // `execution.py` hands a node's output to `json.dumps`, which writes a float
  // that is no number as a bare word.
  it.effect("holds a NaN or an infinity, which are read as null", () =>
    Effect.gen(function* () {
      const comfy = yield* Network.answering(() =>
        python(
          `{"${promptId}": {"prompt": [1, "${promptId}", {}, {}, []], "status": {"status_str": "success"}, "outputs": ` +
            '{"9": {"loss": [NaN, 0.5, Infinity, -Infinity], "text": ["NaN, \\"-Infinity\\" \\\\", "Infinity"]}}}}'
        )
      )
      const [entry] = yield* comfy("GetHistory", {})
      assert.deepStrictEqual(entry?.outputs, {
        "9": { loss: [null, 0.5, null, null], text: ['NaN, "-Infinity" \\', "Infinity"] }
      })
    }).pipe(Effect.scoped)
  )

  // `float(json_data["number"])` takes the `float("inf")` of a script whose prompt is to run last.
  it.effect("holds prompts with an infinite number, which are the first and the last of the queue", () =>
    Effect.gen(function* () {
      const [first, next] = ["00000000-0000-4000-8000-000000000003", "00000000-0000-4000-8000-000000000002"]
      const last = `[Infinity, "${promptId}", {}, {}, []]`
      const comfy = yield* Network.answering((request) =>
        python(
          String.includes(request.url, "/api/queue")
            ? `{"queue_running": [], "queue_pending": [${last}, [7.0, "${next}", {}, {}, []], [-Infinity, "${first}", {}, {}, []]]}`
            : `{"${promptId}": {"prompt": ${last}, "status": {"status_str": "success"}, "outputs": {}}}`
        )
      )
      const { pending } = yield* comfy("GetQueue")
      assert.deepStrictEqual(
        Array.map(pending, (entry) => entry.promptId),
        [first, next, promptId]
      )
      const [entry] = yield* comfy("GetHistory", {})
      assert.strictEqual(entry?.promptId, promptId)
    }).pipe(Effect.scoped)
  )

  it.effect("lists a job whose workflow has a number for its id", () =>
    Effect.gen(function* () {
      const comfy = yield* Network.answering(() =>
        Response.json({
          jobs: [
            { id: promptId, status: "completed", workflow_id: 7 },
            { id: promptId, status: "completed", workflow_id: "w1" }
          ],
          pagination: { offset: 0, limit: null, total: 2, has_more: false }
        })
      )
      const { jobs } = yield* comfy("ListJobs", {})
      assert.deepStrictEqual(
        Array.map(jobs, ({ workflowId }) => workflowId),
        [undefined, "w1"]
      )
    }).pipe(Effect.scoped)
  )

  // `"{}\n{}".format(exception, tips)`: without tips, the message ends in a line break.
  it.effect.each<readonly [how: string, sent: string, message: string]>([
    ["without the line break at its end", "mat1 and mat2\nmust match\n", "mat1 and mat2\nmust match"],
    ["by its type when it has no words", "\n", "RuntimeError"]
  ])("gives what a node raised %s", ([, sent, message]) =>
    Effect.gen(function* () {
      const raised = {
        prompt_id: promptId,
        node_id: "3",
        node_type: "KSampler",
        exception_type: "RuntimeError",
        exception_message: sent
      }
      const comfy = yield* Network.answering((request) =>
        String.includes(request.url, "/api/jobs")
          ? Response.json({
              jobs: [{ id: promptId, status: "failed", execution_error: raised }],
              pagination: { offset: 0, limit: null, total: 1, has_more: false }
            })
          : Response.json({
              [promptId]: {
                prompt: [1, promptId, {}, {}, []],
                outputs: {},
                status: { status_str: "error", messages: [["execution_error", raised]] }
              }
            })
      )
      const [entry] = yield* comfy("GetHistory", {})
      const { jobs } = yield* comfy("ListJobs", {})
      assert.deepInclude(entry, { _tag: "Failed", message })
      assert.strictEqual(jobs[0]?.executionError?.message, message)
    }).pipe(Effect.scoped)
  )
})

describe("A request", () => {
  it.effect("asks for a class by its name, whatever the name holds", () =>
    Effect.gen(function* () {
      const asked = MutableRef.make<ReadonlyArray<string>>([])
      const comfy = yield* Network.answering((request) => {
        const { hash, pathname, search } = new URL(request.url)
        MutableRef.update(asked, (urls) => [...urls, `${pathname}${search}${hash}`])
        return Response.json({})
      })
      // The first three would lead to another path, so they become a name no class has.
      for (const nodeClass of ["", ".", "..", "../..", "a?b#c", "%2e%2e"]) {
        yield* comfy("GetObjectInfo", { nodeClass })
      }
      assert.deepStrictEqual(
        MutableRef.get(asked),
        Array.map(
          ["%EF%BF%BD", "%EF%BF%BD", "%EF%BF%BD", "..%2F..", "a%3Fb%23c", "%252e%252e"],
          (name) => `/api/object_info/${name}`
        )
      )
    }).pipe(Effect.scoped)
  )

  // ComfyUI answers these with no body, but a proxy in front of it may send one,
  // which holds the connection until it is read.
  it.effect("reads an answer it needs only the status of to its end", () =>
    Effect.gen(function* () {
      const answers = MutableRef.make<ReadonlyArray<Response>>([])
      const comfy = yield* Network.answering(() => {
        const answer = new Response("done")
        MutableRef.update(answers, (all) => [...all, answer])
        return answer
      })
      yield* comfy("ClearQueue")
      yield* comfy("FreeMemory", {})
      assert.deepStrictEqual(
        Array.map(MutableRef.get(answers), ({ bodyUsed }) => bodyUsed),
        [true, true]
      )
    }).pipe(Effect.scoped)
  )
})

const Env = Layer.mergeAll(ComfyHandlers.layer, ComfyClient.layerFromConnection).pipe(Layer.provideMerge(FakeComfyNode))

const waits = {
  "3": { class_type: "Waits", inputs: { seed: 1 } },
  "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
}

layer(Env, { buildPerTest: true })("A prompt whose answers break off", (test) => {
  test.effect("runs on while its checks do", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const network = yield* Network.cuttable
      const run = yield* Stream.toQueue(network.comfy("Run", { workflow: waits }), { capacity: "unbounded" })
      yield* Queue.take(run)
      yield* network.reach({ http: Network.cutShort, sockets: true })
      yield* TestClock.adjust("12 seconds")
      assert.isAbove((yield* network.failed).length, 0)
      yield* network.reach(Network.up)
      yield* fake.release
      const events = yield* Queue.collect(run)
      assert.isTrue(Option.exists(Array.last(events), (event) => ComfySchema.RunEvent.guards.Succeeded(event)))
      assert.deepStrictEqual(yield* fake.posted("/interrupt"), [])
    }).pipe(Effect.scoped)
  )

  test.effect.each<readonly [what: string, route: Network.Route]>([
    ["breaks off", Network.cutShort],
    ["is lost", Network.lost],
    ["is a proxy's 502", Network.proxyError(502, { reaches: true })],
    ["is a proxy's 504", Network.proxyError(504, { reaches: true })],
    ["is Cloudflare's 524", Network.proxyError(524, { reaches: true })]
  ])("is queued once when the answer %s, though the caller gave it no id", ([, route]) =>
    Effect.gen(function* () {
      const network = yield* Network.cuttable
      yield* network.reach({ http: Network.only("/api/prompt", route), sockets: true })
      const queued = yield* network.comfy("QueuePrompt", { workflow: waits })
      const { pending, running } = yield* network.comfy("GetQueue")
      assert.deepStrictEqual(
        Array.map([...running, ...pending], (entry) => entry.promptId),
        [queued.promptId]
      )
      assert.lengthOf(yield* (yield* FakeComfy.Fake).posted("/prompt"), 1)
    }).pipe(Effect.scoped)
  )

  test.effect("is sent once more when the proxy never passed it on", () =>
    Effect.gen(function* () {
      const network = yield* Network.cuttable
      yield* network.reach({ http: Network.first("/api/prompt", Network.proxyError(502)), sockets: true })
      const queued = yield* Network.inTime(network.comfy("QueuePrompt", { workflow: waits }))
      const { pending, running } = yield* network.comfy("GetQueue")
      assert.deepStrictEqual(
        Array.map([...running, ...pending], (entry) => entry.promptId),
        [queued.promptId]
      )
    }).pipe(Effect.scoped)
  )
})
